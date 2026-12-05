import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertHeadMatches, runApplyLoop } from './apply.ts';
import { createFakeFileJudge } from './judge.ts';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function write(root: string, rel: string, data: unknown): void {
  const path = join(root, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
}

function promise(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'val2026-x',
    term: '2026-2030',
    title: 'X',
    description: 'Ett löfte.',
    source: { id: 'val2026' },
    parties: ['C'],
    roles: { C: 'government' },
    type: 'legislative',
    area: 'Arbetsmarknad',
    verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
    evidence: [],
    ...over,
  };
}

function evidence(over: Record<string, unknown> & { kind: string; dok_id: string }) {
  return {
    designation: `Doc ${over.dok_id}`,
    title: `Title ${over.dok_id}`,
    date: '2026-11-01',
    url: `https://data.riksdagen.se/dokument/${over.dok_id}.html`,
    relevance: 'full',
    note: null,
    ...over,
  };
}

/** One promise file promoted via an `outcome`-type-with-no-statistic promotion (a hard preflight
 * finding, so always flagged indefensible, without needing the (fake) judge to invent anything). */
function setupOneFlagged(): string {
  const root = mkdtempSync(join(tmpdir(), 'apply-'));
  tmpDirs.push(root);
  write(
    root,
    'src/data/2026-2030/promises/val2026-outcome.json',
    promise({ id: 'val2026-outcome', type: 'outcome' }),
  );
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'branch', 'base');

  write(
    root,
    'src/data/2026-2030/promises/val2026-outcome.json',
    promise({
      id: 'val2026-outcome',
      type: 'outcome',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har lagt fram en proposition om detta.',
        date: '2026-11-01',
      },
      evidence: [evidence({ kind: 'prop', dok_id: 'P1' })],
    }),
  );
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'head');
  mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
  writeFileSync(
    join(root, 'tools/out/riksdag-text/P1.xml'),
    '<dokumentstatus><dokument><doktyp>prop</doktyp></dokument></dokumentstatus>',
  );
  return root;
}

/** A repo with no promise files at all, just a plain commit on top of base — round 1 always
 * reviews zero promise files and finds zero PR-level findings, so `decideOutcome` merges
 * trivially (`nothing_to_do`). Used wherever a test needs a guaranteed clean/merge outcome without
 * depending on the (fake) judge's own behaviour. */
function setupClean(): string {
  const root = mkdtempSync(join(tmpdir(), 'apply-clean-'));
  tmpDirs.push(root);
  write(root, 'README.md', '# clean, no promise files touched');
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'branch', 'base');
  // An allow-empty commit on top of base, so `base...HEAD` is an EMPTY diff — no changed path at
  // all, not even one outside the promise/freshness/reasoning-pending allow-list (which would
  // otherwise itself be a PR-level finding and force an escalate).
  git(root, 'commit', '-q', '--allow-empty', '-m', 'head (no file changes)');
  return root;
}

function baseLoopOpts(root: string, prHeadSha: string) {
  return {
    root,
    baseRef: 'base',
    prHeadSha,
    judge: createFakeFileJudge(),
    judgeKind: 'fake',
    model: 'claude-haiku-5-5',
    rulesText: 'rules',
    maxCostUsd: 5,
    fetchText: async () => null,
    runFmt: false,
    log: () => {},
  };
}

describe('assertHeadMatches', () => {
  it('throws when HEAD does not match', () => {
    const root = setupOneFlagged();
    expect(() => assertHeadMatches(root, 'deadbeef')).toThrow(/--apply refused/);
  });

  it('passes when HEAD matches', () => {
    const root = setupOneFlagged();
    const sha = git(root, 'rev-parse', 'HEAD');
    expect(() => assertHeadMatches(root, sha)).not.toThrow();
  });
});

describe('runApplyLoop — detached HEAD handling', () => {
  it('refuses a non-shadow run started from a detached HEAD', async () => {
    const root = setupOneFlagged();
    const sha = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '-q', '--detach', sha);
    await expect(runApplyLoop({ ...baseLoopOpts(root, sha), shadow: false })).rejects.toThrow(
      /detached HEAD/,
    );
  });

  it('shadow mode works from a detached HEAD and restores the exact same detached commit afterwards', async () => {
    const root = setupClean();
    const sha = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '-q', '--detach', sha);
    const outcome = await runApplyLoop({ ...baseLoopOpts(root, sha), shadow: true });
    expect(outcome.action).toBe('nothing_to_do');
    expect(outcome.shadow).toBe(true);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(sha);
    // Still detached (not accidentally left on a branch): `git symbolic-ref` must fail.
    expect(() => git(root, 'symbolic-ref', '-q', 'HEAD')).toThrow();
    // No stray shadow branch left behind.
    expect(git(root, 'branch', '--list')).not.toMatch(/data-review-shadow/);
  });
});

describe('runApplyLoop — shadow cleanup never masks the real error or the branch', () => {
  it('propagates a revertFiles failure (byte-identity/staging-guard) and still cleans up the shadow branch', async () => {
    const root = setupOneFlagged();
    const sha = git(root, 'rev-parse', 'HEAD');
    const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
    // Force revertFiles to fail by making `--root` not have `base` where revertFiles expects it to
    // (mismatched baseRef): a bogus ref makes `git checkout <baseRef> -- <path>` itself throw with a
    // git error distinct from "path missing", propagating out of `revertFiles`.
    await expect(
      runApplyLoop({ ...baseLoopOpts(root, sha), baseRef: 'no-such-ref', shadow: true }),
    ).rejects.toThrow();
    expect(git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(sha);
    expect(git(root, 'branch', '--list')).not.toMatch(/data-review-shadow/);
  });
});

describe('runApplyLoop — partial pipeline run surfacing', () => {
  it('surfaces a note on a merge outcome without changing the action, when prBody says the run was partial', async () => {
    const root = setupClean();
    const sha = git(root, 'rev-parse', 'HEAD');

    const outcome = await runApplyLoop({
      ...baseLoopOpts(root, sha),
      shadow: false,
      prBody: 'This run committed what it DID finish instead of discarding it (see the PR).',
    });
    expect(outcome.action).toBe('nothing_to_do');
    expect(outcome.pipeline_run_partial).toBe(true);
    expect(outcome.reasons.join(' ')).toMatch(/partial/);
  });

  it('is false when no prBody is given', async () => {
    const root = setupClean();
    const sha = git(root, 'rev-parse', 'HEAD');
    const outcome = await runApplyLoop({ ...baseLoopOpts(root, sha), shadow: true });
    expect(outcome.pipeline_run_partial).toBe(false);
  });
});
