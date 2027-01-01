import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertHeadMatches, runApplyLoop, sanitizeRetryStatus } from './apply.ts';
import { parseDecision } from '../decisions.ts';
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

/** Two promise files: one clean promotion (defensible) and one outcome-type promotion with no
 * statistic evidence (always indefensible via a hard preflight finding) — exactly 1 of 2 flagged
 * (50%, below the default escalation threshold), so `decideOutcome` returns `revert_and_continue`
 * and `revertFiles` genuinely runs (unlike `setupOneFlagged`'s single file, which is 100% flagged
 * and escalates on the empty-after-revert rule before ever reaching `revertFiles`). */
function setupOneFlaggedOfTwo(): string {
  const root = mkdtempSync(join(tmpdir(), 'apply-2-'));
  tmpDirs.push(root);
  write(root, 'src/data/2026-2030/promises/val2026-clean.json', promise({ id: 'val2026-clean' }));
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
    'src/data/2026-2030/promises/val2026-clean.json',
    promise({
      id: 'val2026-clean',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har tillsatt en utredning om detta.',
        date: '2026-11-01',
      },
      evidence: [evidence({ kind: 'dir', dok_id: 'D1' })],
    }),
  );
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
    join(root, 'tools/out/riksdag-text/D1.xml'),
    '<dokumentstatus><dokument><doktyp>dir</doktyp></dokument></dokumentstatus>',
  );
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

/** Installs a `pre-commit` hook that always fails, forcing `revertFiles`'s `git commit` to throw
 * AFTER its `git add` already staged the revert — the scenario code review round 2 asked to be
 * genuinely exercised (round 1's test only failed inside `runReview`, before anything was ever
 * staged). `gitAt` sets `HUSKY=0`, which skips husky's OWN hooks, but core git hooks like
 * `pre-commit` under `.git/hooks/` still run normally — this is deliberate, not a bypass. */
function installFailingPreCommitHook(root: string): void {
  const hookPath = join(root, '.git', 'hooks', 'pre-commit');
  writeFileSync(hookPath, '#!/bin/sh\nexit 1\n');
  chmodSync(hookPath, 0o755);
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

describe('runApplyLoop — a PR with no promise file', () => {
  const xml = readFileSync(new URL('../fixtures/decisions/hb01mju5.xml', import.meta.url), 'utf8');
  const decision = JSON.stringify(parseDecision(xml));
  const motion = JSON.stringify({
    id: '2023-24-2761',
    term: '2022-2026',
    dok_id: 'HB022761',
    rm: '2023/24',
    number: '2761',
    kind: 'committee',
    title: 'Motion',
    committee: 'MJU',
    filed: '2023-11-01',
    by: 'A (S)',
    signers: [{ name: 'A', party: 'S' }],
    answers: null,
    yrkanden: [],
  });
  const run = async (path: string, content: string) => {
    const root = setupClean();
    write(root, path, content);
    git(root, 'add', path);
    git(root, 'commit', '-q', '-m', 'facts file');
    const sha = git(root, 'rev-parse', 'HEAD');
    return runApplyLoop({ ...baseLoopOpts(root, sha), shadow: true });
  };

  it('merges a record of decisions checked for a missing link', async () => {
    const path = 'src/data/2022-2026/decisions-checked-unlinked.json';
    expect((await run(path, '[]\n')).action).toBe('merge');
  });

  describe.each([
    ['decision', 'src/data/2022-2026/decisions/2023-24-mju5.json', decision],
    ['motion', 'src/data/2022-2026/motions/2023-24-2761.json', motion],
  ])('%s files', (_, path, valid) => {
    it('merges valid ones without judging anything', async () => {
      expect((await run(path, valid)).action).toBe('merge');
    });

    it('escalates a broken one', async () => {
      expect((await run(path, '{}')).action).toBe('escalate');
    });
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

describe('runApplyLoop — refuses to start with a dirty working tree (blocking, code review round 2)', () => {
  it('refuses when a tracked file has an unstaged edit', async () => {
    const root = setupOneFlagged();
    const sha = git(root, 'rev-parse', 'HEAD');
    writeFileSync(
      join(root, 'src/data/2026-2030/promises/val2026-outcome.json'),
      readFileSync(join(root, 'src/data/2026-2030/promises/val2026-outcome.json'), 'utf8') + ' ',
    );
    await expect(runApplyLoop({ ...baseLoopOpts(root, sha), shadow: false })).rejects.toThrow(
      /uncommitted change/,
    );
    // Refused before even checking out a shadow branch or touching anything else.
    expect(git(root, 'status', '--porcelain', '--untracked-files=no')).not.toBe('');
  });

  it('refuses when a tracked file has a staged (but uncommitted) edit, even under --shadow', async () => {
    const root = setupOneFlagged();
    const sha = git(root, 'rev-parse', 'HEAD');
    write(root, 'src/data/2026-2030/promises/val2026-outcome.json', promise({}));
    git(root, 'add', 'src/data/2026-2030/promises/val2026-outcome.json');
    await expect(runApplyLoop({ ...baseLoopOpts(root, sha), shadow: true })).rejects.toThrow(
      /uncommitted change/,
    );
    expect(git(root, 'diff', '--cached', '--name-only')).not.toBe('');
    expect(git(root, 'branch', '--list')).not.toMatch(/data-review-shadow/);
  });
});

describe('runApplyLoop — a failure after staging genuinely recovers cleanly', () => {
  it('shadow, started from a branch: a pre-commit-hook-forced commit failure still leaves a clean tree, the original branch, and no stray shadow branch', async () => {
    const root = setupOneFlaggedOfTwo();
    const sha = git(root, 'rev-parse', 'HEAD');
    const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
    installFailingPreCommitHook(root);

    await expect(runApplyLoop({ ...baseLoopOpts(root, sha), shadow: true })).rejects.toThrow();

    expect(git(root, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    expect(git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(sha);
    expect(git(root, 'branch', '--list')).not.toMatch(/data-review-shadow/);
  });

  it('shadow, started detached: same failure still restores the exact detached commit with a clean tree and no stray branch', async () => {
    const root = setupOneFlaggedOfTwo();
    const sha = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '-q', '--detach', sha);
    installFailingPreCommitHook(root);

    await expect(runApplyLoop({ ...baseLoopOpts(root, sha), shadow: true })).rejects.toThrow();

    expect(git(root, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(sha);
    expect(() => git(root, 'symbolic-ref', '-q', 'HEAD')).toThrow(); // still detached
    expect(git(root, 'branch', '--list')).not.toMatch(/data-review-shadow/);
  });

  it('non-shadow: the same failure leaves the real branch clean too (not just shadow mode)', async () => {
    const root = setupOneFlaggedOfTwo();
    const sha = git(root, 'rev-parse', 'HEAD');
    const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
    installFailingPreCommitHook(root);

    await expect(runApplyLoop({ ...baseLoopOpts(root, sha), shadow: false })).rejects.toThrow();

    expect(git(root, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    expect(git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(sha);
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

describe('sanitizeRetryStatus', () => {
  it('collapses an unexpected candidate build error, matched by its exact prefix only', () => {
    expect(sanitizeRetryStatus('candidate build failed: unexpected error: ECONNRESET')).toBe(
      're-grounding attempt failed (internal error)',
    );
    const quoting = 'blind review rejected: the text says "unexpected error: x"';
    expect(sanitizeRetryStatus(quoting)).toBe(quoting);
  });
});
