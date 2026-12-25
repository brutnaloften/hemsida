import { beforeEach, describe, expect, it } from 'vitest';
import { quotaSubject } from './crypto.ts';
import {
  createGitHubApi,
  lastPage,
  MAX_COMMENT_PAGES,
  resetTokenCache,
  signAppJwt,
} from './github.ts';
import { SITEVERIFY_URL, createTurnstileVerifier } from './turnstile.ts';

function b64urlJson(part: string): unknown {
  return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
}

async function keyPair() {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const der = new Uint8Array(
    (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer,
  );
  let bin = '';
  for (const b of der) bin += String.fromCharCode(b);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(bin).replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;
  return { pem, publicKey: pair.publicKey };
}

describe('GitHub App auth', () => {
  beforeEach(() => resetTokenCache());

  it('signs a verifiable RS256 JWT with backdated iat and short exp', async () => {
    const { pem, publicKey } = await keyPair();
    const jwt = await signAppJwt('12345', pem, 1_000_000);
    const [h, p, s] = jwt.split('.');
    expect(b64urlJson(h!)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(b64urlJson(p!)).toEqual({ iat: 999_940, exp: 1_000_540, iss: '12345' });
    const sig = Uint8Array.from(atob(s!.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
      c.charCodeAt(0),
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      sig,
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(ok).toBe(true);
  });

  it('refuses a PKCS#1 key with a pointer to the conversion', async () => {
    await expect(
      signAppJwt('1', '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----', 0),
    ).rejects.toThrow(/PKCS#8/);
  });

  it('narrows the installation token to issues on this one repository and caches it', async () => {
    const { pem } = await keyPair();
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let now = Date.parse('2026-12-25T12:00:00Z');
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/access_tokens')) {
        return Response.json(
          { token: 'ghs_fake', expires_at: new Date(now + 3_600_000).toISOString() },
          { status: 201 },
        );
      }
      return Response.json({ number: 5 }, { status: url.endsWith('/issues') ? 201 : 200 });
    }) as typeof fetch;
    const api = createGitHubApi(
      { appId: '1', privateKeyPem: pem, installationId: '99', repo: 'brutnaloften/hemsida' },
      fakeFetch,
      () => now,
    );
    await api.createIssue({ title: 't', body: 'b', labels: ['user-submission'] });
    await api.getIssue(5);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/app/installations/99/access_tokens',
      'https://api.github.com/repos/brutnaloften/hemsida/issues',
      'https://api.github.com/repos/brutnaloften/hemsida/issues/5',
    ]);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      repositories: ['hemsida'],
      permissions: { issues: 'write' },
    });
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe(
      'Bearer ghs_fake',
    );
    now += 56 * 60_000;
    await api.getIssue(5);
    expect(calls.filter((c) => c.url.endsWith('/access_tokens'))).toHaveLength(2);
  });
});

describe('Turnstile siteverify', () => {
  function fake(result: unknown, status = 200) {
    const seen: Array<{ url: string; body: string }> = [];
    const f = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: String(init.body) });
      return Response.json(result, { status });
    }) as typeof fetch;
    return { seen, f };
  }
  const expectation = { hostname: 'brutnaloften.se', action: 'submit' };

  it('accepts only success with our hostname and action', async () => {
    const ok = fake({ success: true, hostname: 'brutnaloften.se', action: 'submit' });
    expect(await createTurnstileVerifier('sec', expectation, ok.f)('tok', '203.0.113.7')).toBe(
      true,
    );
    expect(ok.seen[0]!.url).toBe(SITEVERIFY_URL);
    expect(new URLSearchParams(ok.seen[0]!.body).get('remoteip')).toBe('203.0.113.7');

    for (const bad of [
      { success: false, hostname: 'brutnaloften.se', action: 'submit' },
      { success: true, hostname: 'evil.example', action: 'submit' },
      { success: true, hostname: 'brutnaloften.se', action: 'login' },
      { success: 'true', hostname: 'brutnaloften.se', action: 'submit' },
    ]) {
      expect(await createTurnstileVerifier('sec', expectation, fake(bad).f)('tok', null)).toBe(
        false,
      );
    }
    expect(await createTurnstileVerifier('sec', expectation, fake({}, 500).f)('tok', null)).toBe(
      false,
    );
  });

  it('does not call siteverify for an empty or oversized token', async () => {
    const f = fake({ success: true, hostname: 'brutnaloften.se', action: 'submit' });
    const verify = createTurnstileVerifier('sec', expectation, f.f);
    expect(await verify('', null)).toBe(false);
    expect(await verify('x'.repeat(2049), null)).toBe(false);
    expect(f.seen).toEqual([]);
  });
});

describe('comment paging', () => {
  beforeEach(() => resetTokenCache());

  async function api(totalPages: number) {
    const { pem } = await keyPair();
    const pages: number[] = [];
    const fakeFetch = (async (url: string) => {
      if (url.endsWith('/access_tokens')) {
        return Response.json({ token: 't', expires_at: '2099-01-01T00:00:00Z' }, { status: 201 });
      }
      const page = Number(new URL(url).searchParams.get('page'));
      pages.push(page);
      const base = 'https://api.github.com/repositories/1/issues/5/comments?per_page=100';
      const link =
        totalPages > 1
          ? `<${base}&page=${page + 1}>; rel="next", <${base}&page=${totalPages}>; rel="last"`
          : '';
      const batch = Array.from({ length: page < totalPages ? 100 : 1 }, (_, i) => ({
        user: { login: 'x', type: 'User' },
        body: `p${page}-${i}`,
        created_at: '2026-12-25T00:00:00Z',
      }));
      return Response.json(batch, { headers: link ? { Link: link } : {} });
    }) as typeof fetch;
    const gh = createGitHubApi(
      { appId: '1', privateKeyPem: pem, installationId: '9', repo: 'o/r' },
      fakeFetch,
    );
    return { gh, pages };
  }

  it('reads every page while there are few', async () => {
    const { gh, pages } = await api(3);
    const { comments, complete } = await gh.listComments(5);
    expect(complete).toBe(true);
    expect(pages).toEqual([1, 2, 3]);
    expect(comments.at(-1)!.body).toBe('p3-0');
  });

  it('reads the newest pages when spam pushes past the cap, and says so', async () => {
    const { gh, pages } = await api(25);
    const { comments, complete } = await gh.listComments(5);
    expect(complete).toBe(false);
    expect(pages).toEqual([1, ...Array.from({ length: MAX_COMMENT_PAGES }, (_, i) => 16 + i)]);
    expect(comments[0]!.body).toBe('p16-0');
    expect(comments.at(-1)!.body).toBe('p25-0');
  });

  it('parses the Link header', () => {
    expect(lastPage(null)).toBe(1);
    expect(
      lastPage(
        '<https://x/y?per_page=100&page=2>; rel="next", <https://x/y?per_page=100&page=7>; rel="last"',
      ),
    ).toBe(7);
  });
});

describe('quotaSubject', () => {
  it('keeps IPv4 and keys IPv6 on its /64', () => {
    expect(quotaSubject('203.0.113.7')).toBe('203.0.113.7');
    expect(quotaSubject('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(quotaSubject('2001:0db8:0001:0002:ffff:1:2:3')).toBe('2001:db8:1:2::/64');
    expect(quotaSubject('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(quotaSubject('::ffff:198.51.100.4')).toBe('198.51.100.4');
    expect(quotaSubject('::1')).toBe('0:0:0:0::/64');
    expect(quotaSubject('not-an-ip')).toBe('not-an-ip');
  });
});
