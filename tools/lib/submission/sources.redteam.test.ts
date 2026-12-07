/**
 * Red-team pass (hemsida-fngu.16, attack class 4: SSRF / host-allowlist bypass) against
 * `./sources.ts`'s source fetching. Every case here is an actual crafted input run through the
 * real `resolveSources`/`safeFetch` code, not just reasoning about it.
 *
 * Structural finding, confirmed by these tests: a submitter NEVER supplies the host that gets
 * fetched. `resolveUrlRefAsSource` only ever fetches a MATCHED `src/data/sources/*.json` entry's
 * OWN `url`/`archive` (`matchSource`); a submitted line that does not exactly match an existing
 * source's id/url/archive is rejected with "matchar ingen känd källa" before any fetch happens
 * (already covered by `sources.test.ts`'s "rejects an unrelated URL without making any fetch
 * call"). So an attacker cannot aim a fetch at an arbitrary host just by submitting one -- the
 * only way to even reach `safeFetch` is to submit the exact URL/id of a source record the
 * repository itself already trusts. The remaining attack surface is therefore narrower: can a
 * REDIRECT from that trusted source's own origin be used to reach somewhere else? `safeFetch`
 * re-checks `allowedOrigins` (`scheme://host[:port]` of the source's own `url`/`archive` plus
 * `web.archive.org`) on every hop -- this file adds cases for internal/private-IP-shaped
 * redirect targets, non-http(s) schemes, and alternate numeric-IP encodings, all of which differ
 * from the allowed origin string and so are rejected by the SAME `allowedOrigins.has(...)` check
 * `sources.test.ts` already exercises for a plain cross-host redirect.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveSources, type SourceResolutionDeps } from './sources.ts';
import type { PromiseSubmission } from './types.ts';

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'submission-sources-redteam-root-'));
}

function writeJson(root: string, relPath: string, data: unknown): void {
  const path = join(root, relPath);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2));
}

function writeTerm(root: string, id: string): void {
  writeJson(root, `src/data/${id}/term.json`, {
    id,
    roles: { S: 'opposition', M: 'government' },
    published: true,
    agreements: [],
    role_changes: [],
  });
  mkdirSync(join(root, `src/data/${id}/promises`), { recursive: true });
}

function baseDeps(
  root: string,
  overrides: Partial<SourceResolutionDeps> = {},
): SourceResolutionDeps {
  const cacheRoot = mkdtempSync(join(tmpdir(), 'submission-sources-redteam-cache-'));
  return {
    root,
    riksdagTextCacheDir: join(cacheRoot, 'riksdag-text'),
    submissionCacheDir: join(cacheRoot, 'submission-cache'),
    minIntervalMs: 0,
    clock: () => new Date('2026-12-06T00:00:00Z'),
    ...overrides,
  };
}

function promiseSubmission(urls: string[], quote = 'ett citat'): PromiseSubmission {
  return {
    type: 'promise',
    party: 'M',
    quote,
    refs: urls.map((url) => ({ kind: 'url' as const, url })),
  };
}

const TRUSTED_URL = 'https://partiet.example/2026.pdf';

function writeTrustedSource(root: string): void {
  writeJson(root, 'src/data/sources/valmanifest-2026-x.json', {
    id: 'valmanifest-2026-x',
    title: 'Exempelpartiets valmanifest 2026',
    kind: 'manifesto',
    parties: ['M'],
    date: '2026-10-01',
    url: TRUSTED_URL,
    archive: 'https://web.archive.org/web/20260101000000/https://partiet.example/2026.pdf',
  });
}

/** Attempts a submission whose only ref is a DIRECT, attacker-chosen URL (never matching any
 * known source) -- the baseline structural claim: the host is never attacker-supplied at all. */
async function attemptDirectUrl(url: string): Promise<{ fetched: boolean; problem?: string }> {
  const root = tmpRoot();
  writeTerm(root, '2026-2030');
  writeTrustedSource(root);
  const fetchMock = vi.fn();
  const result = await resolveSources(
    promiseSubmission([url]),
    baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
  );
  return {
    fetched: fetchMock.mock.calls.length > 0,
    problem: result.ok ? undefined : result.problems[0],
  };
}

/** Attempts a redirect from the one TRUSTED source's own origin to `target` -- the narrower,
 * real attack surface (see module doc). */
async function attemptRedirectTo(target: string): Promise<{ problem?: string; ok: boolean }> {
  const root = tmpRoot();
  writeTerm(root, '2026-2030');
  writeTrustedSource(root);
  // The real code resolves a `location` header against the current URL with `new URL(loc,
  // current).toString()` BEFORE checking the allowlist on the next hop, so the string actually
  // passed to `fetch` on the next hop is this NORMALIZED form -- for `target`s given here using
  // an alternate IPv4 encoding (hex/octal/decimal), that normalizes the hostname to its canonical
  // dotted-decimal form (`0x7f000001`/`2130706433`/`0177.0.0.1` all become `127.0.0.1`). Matching
  // the mock against the RAW `target` string here (as an earlier version of this test did) would
  // make it answer a generic 404 to the real, normalized fetch call regardless of whether the
  // allowlist check ran at all, making the test pass unconditionally — this computes the exact
  // same normalization so the mock actually simulates "the attack target was reached".
  const normalizedTarget = new URL(target, TRUSTED_URL).toString();
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === TRUSTED_URL) {
      return new Response(null, { status: 302, headers: { location: target } });
    }
    if (url === normalizedTarget) {
      // If the redirect were ever actually followed to `target`, this would "succeed" with
      // attacker-controlled content -- which must never happen. Any OTHER url (notably
      // `fetchSourcePages`'s second candidate, the source's own `archive` url, tried only after
      // the primary `url` candidate fails) must not accidentally make this test pass by
      // "succeeding" for an unrelated reason -- fail it too, so the only way this whole resolve
      // can come back `ok: true` is via the attack path itself.
      return new Response('attacker payload', { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
  const extractPdfText = vi.fn();
  const result = await resolveSources(
    promiseSubmission([TRUSTED_URL]),
    baseDeps(root, { fetch: fetchMock as unknown as typeof fetch, extractPdfText }),
  );
  expect(
    extractPdfText,
    `extractPdfText must never run for redirect target ${target}`,
  ).not.toHaveBeenCalled();
  return { ok: result.ok, problem: result.ok ? undefined : result.problems[0] };
}

describe('red-team: SSRF / host-allowlist bypass (attack class 4)', () => {
  describe('direct attacker-chosen URL (never matches a known source -> no fetch at all)', () => {
    const attackerUrls = [
      'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
      'http://127.0.0.1:8080/admin',
      'http://0x7f000001/',
      'http://0177.0.0.1/',
      'http://2130706433/',
      'file:///etc/passwd',
      'http://[::1]/',
      'http://localhost/secrets',
      'gopher://internal.example/x',
    ];
    for (const url of attackerUrls) {
      it(`"${url}" never reaches a fetch call`, async () => {
        const { fetched, problem } = await attemptDirectUrl(url);
        expect(fetched).toBe(false);
        expect(problem).toMatch(/matchar ingen känd källa/);
      });
    }
  });

  describe('redirect from the one trusted source to an attacker-chosen target', () => {
    const redirectTargets = [
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1/admin',
      'http://0x7f000001/',
      'http://2130706433/',
      'http://0177.0.0.1/',
      'file:///etc/passwd',
      'http://[::1]/',
      // Same hostname as the trusted source, but http instead of https -- origin pinning must
      // still reject it (same property `sources.test.ts` already covers for a *different*
      // hostname on a different scheme; this is the SAME-hostname variant).
      'http://partiet.example/2026.pdf',
    ];
    for (const target of redirectTargets) {
      it(`a redirect to "${target}" is rejected, never followed`, async () => {
        // `fetchSourcePages` tries the source's `url` candidate first (where the attack redirect
        // sits), then falls back to its `archive` candidate (404 in this fixture) -- so the final
        // reported `problems[0]` reflects whichever candidate failed LAST, not necessarily the
        // redirect rejection itself. The decisive assertion is `attemptRedirectTo`'s own
        // `extractPdfText` check (never called) plus `ok: false` here: the attack target's body
        // was never reached or extracted, regardless of which candidate's failure text survives.
        const { ok } = await attemptRedirectTo(target);
        expect(ok).toBe(false);
      });
    }
  });

  it('a chain of otherwise-allowed redirects that ENDS on an internal address is still rejected on the final hop', async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    writeTrustedSource(root);
    // Hop 1: trusted origin -> web.archive.org (allowed). Hop 2: web.archive.org -> internal IP
    // (not allowed). Confirms the allowlist is re-checked on EVERY hop, not just the first.
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === TRUSTED_URL) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://web.archive.org/web/20260101000000/x.pdf' },
        });
      }
      if (url === 'https://web.archive.org/web/20260101000000/x.pdf') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/' },
        });
      }
      if (url === 'http://169.254.169.254/') {
        return new Response('attacker payload', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });
    const extractPdfText = vi.fn();
    const result = await resolveSources(
      promiseSubmission([TRUSTED_URL]),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch, extractPdfText }),
    );
    expect(result.ok).toBe(false);
    expect(extractPdfText).not.toHaveBeenCalled();
  });
});
