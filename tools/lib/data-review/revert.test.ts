import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyReviewChanges,
  buildRevertCommitMessage,
  buildReviewChangesCommitMessage,
  cachedBetDecidedStatus,
  fixUpReasoningPending,
  isByteIdenticalToRef,
  rejectedPairsFromDiff,
  revertFiles,
  type AcceptedRetryForCommit,
} from './revert.ts';
import { loadVerdictHistory, verdictHistoryFileSchema } from './history.ts';
import type { RevertPlanItem } from './policy.ts';
import { evidenceBasis, promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';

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

function initRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'revert-'));
  tmpDirs.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  return root;
}

/** A second bare repo to serve as `origin`, so `revertFiles`'s push path can be exercised for real. */
function addOriginRemote(root: string): string {
  const bare = mkdtempSync(join(tmpdir(), 'revert-origin-'));
  tmpDirs.push(bare);
  git(bare, 'init', '-q', '--bare');
  git(root, 'remote', 'add', 'origin', bare);
  return bare;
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

function item(over: Partial<RevertPlanItem> & { id: string; path: string }): RevertPlanItem {
  return { categories: ['unit_error'], reason: 'test reason', ...over };
}

describe('isByteIdenticalToRef (hemsida-4ejk)', () => {
  it('is true when the working tree content exactly matches the ref', () => {
    const root = initRepo();
    write(root, 'a.json', promise({ id: 'a' }));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');
    expect(isByteIdenticalToRef(root, 'base', 'a.json')).toBe(true);
  });

  it('is false when the working tree content differs from the ref', () => {
    const root = initRepo();
    write(root, 'a.json', promise({ id: 'a' }));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');
    write(root, 'a.json', promise({ id: 'a', title: 'changed' }));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head diverges');
    expect(isByteIdenticalToRef(root, 'base', 'a.json')).toBe(false);
  });

  it('is true again once a diverged path is restored to the ref (the exact revert-then-recheck sequence `./apply.ts` relies on)', () => {
    const root = initRepo();
    write(root, 'a.json', promise({ id: 'a' }));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');
    write(root, 'a.json', promise({ id: 'a', title: 'changed' }));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head diverges');
    expect(isByteIdenticalToRef(root, 'base', 'a.json')).toBe(false);

    git(root, 'checkout', 'base', '--', 'a.json');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'restore to base');
    expect(isByteIdenticalToRef(root, 'base', 'a.json')).toBe(true);
  });
});

describe('buildRevertCommitMessage', () => {
  it('names the count, singular for one item, and lists every id with categories and a real reason', () => {
    const msg = buildRevertCommitMessage([
      item({
        id: 'a',
        path: 'p/a.json',
        categories: ['unit_error'],
        reason: 'figure 1000x too small',
      }),
    ]);
    expect(msg).toMatch(
      /^revert\(data\): drop 1 indefensible promotion from the riksdag-incremental run/,
    );
    expect(msg).toContain('- a [unit_error]: figure 1000x too small');
    expect(msg).not.toMatch(/per review/i);
  });

  it('pluralizes for more than one item', () => {
    const msg = buildRevertCommitMessage([
      item({ id: 'a', path: 'p/a.json' }),
      item({ id: 'b', path: 'p/b.json' }),
    ]);
    expect(msg).toMatch(/drop 2 indefensible promotions/);
    expect(msg).toContain('- a [unit_error]: test reason');
    expect(msg).toContain('- b [unit_error]: test reason');
  });
});

describe('fixUpReasoningPending', () => {
  it('drops a reverted id that is not pending on base, keeps one that already was', () => {
    const root = initRepo();
    write(root, 'src/data/2026-2030/reasoning-pending.json', ['already-pending']);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    write(root, 'src/data/2026-2030/reasoning-pending.json', ['already-pending', 'newly-reverted']);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');

    const changed = fixUpReasoningPending(root, 'base', '2026-2030', [
      'already-pending',
      'newly-reverted',
    ]);
    expect(changed).toBe(true);
    const content = JSON.parse(
      readFileSync(join(root, 'src/data/2026-2030/reasoning-pending.json'), 'utf8'),
    );
    expect(content).toEqual(['already-pending']);
  });

  it('is a no-op when no reverted id would actually change the file', () => {
    const root = initRepo();
    write(root, 'src/data/2026-2030/reasoning-pending.json', ['already-pending']);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    const changed = fixUpReasoningPending(root, 'base', '2026-2030', ['already-pending']);
    expect(changed).toBe(false);
  });

  it('is a no-op when the file does not exist on disk', () => {
    const root = initRepo();
    write(root, 'README.md', '# x');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    expect(fixUpReasoningPending(root, 'base', '2026-2030', ['x'])).toBe(false);
  });
});

describe('revertFiles', () => {
  function setup(): string {
    const root = initRepo();
    write(
      root,
      'src/data/2026-2030/promises/val2026-a.json',
      promise({
        id: 'val2026-a',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
      }),
    );
    write(
      root,
      'src/data/2026-2030/promises/val2026-b.json',
      promise({
        id: 'val2026-b',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    write(
      root,
      'src/data/2026-2030/promises/val2026-a.json',
      promise({
        id: 'val2026-a',
        verdict: { value: 'in_progress', reasoning: 'Something.', date: '2026-11-01' },
      }),
    );
    write(
      root,
      'src/data/2026-2030/promises/val2026-b.json',
      promise({
        id: 'val2026-b',
        verdict: { value: 'in_progress', reasoning: 'Something else.', date: '2026-11-01' },
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');
    return root;
  }

  it('restores the flagged file byte-identical to base and leaves the un-flagged file untouched (AC2)', () => {
    const root = setup();
    const result = revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [
        item({
          id: 'val2026-a',
          path: 'src/data/2026-2030/promises/val2026-a.json',
          reason: 'not a real decision',
        }),
      ],
    });
    expect(git(root, 'diff', 'base', '--', 'src/data/2026-2030/promises/val2026-a.json')).toBe('');
    expect(
      JSON.parse(readFileSync(join(root, 'src/data/2026-2030/promises/val2026-b.json'), 'utf8'))
        .verdict.value,
    ).toBe('in_progress'); // untouched: b was never in the revert plan
    expect(result.committedPaths.sort()).toEqual(
      [
        'src/data/2026-2030/promises/val2026-a.json',
        'src/data/2026-2030/verdict-history.json',
      ].sort(),
    );
    expect(result.pushed).toBe(false);
    expect(git(root, 'log', '-1', '--format=%s')).toMatch(/^revert\(data\):/);
  });

  it('deletes a path with no content at baseRef instead of leaving a stray file', () => {
    const root = setup();
    write(root, 'src/data/2026-2030/promises/val2026-new.json', promise({ id: 'val2026-new' }));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'add new file not on base');

    revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [
        item({
          id: 'val2026-new',
          path: 'src/data/2026-2030/promises/val2026-new.json',
          reason: 'this pipeline only ever edits existing promise files',
        }),
      ],
    });
    expect(existsSync(join(root, 'src/data/2026-2030/promises/val2026-new.json'))).toBe(false);
  });

  it('never stages a path outside the revert items plus reasoning-pending.json (AC2)', () => {
    const root = setup();
    write(root, 'tools/out/stray.json', '{}');
    revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [item({ id: 'val2026-a', path: 'src/data/2026-2030/promises/val2026-a.json' })],
    });
    expect(git(root, 'log', '-1', '--name-only', '--format=')).not.toMatch(/stray/);
    // untracked, unstaged stray file is still sitting there — this function must never touch it.
    expect(existsSync(join(root, 'tools/out/stray.json'))).toBe(true);
  });

  it('fixes up reasoning-pending.json for a reverted id that only became pending on head', () => {
    const root = initRepo();
    write(
      root,
      'src/data/2026-2030/promises/val2026-a.json',
      promise({
        id: 'val2026-a',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
      }),
    );
    write(root, 'src/data/2026-2030/reasoning-pending.json', []);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    write(
      root,
      'src/data/2026-2030/promises/val2026-a.json',
      promise({
        id: 'val2026-a',
        verdict: { value: 'in_progress', reasoning: '', date: '2026-11-01' },
      }),
    );
    write(root, 'src/data/2026-2030/reasoning-pending.json', ['val2026-a']);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');

    const result = revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [item({ id: 'val2026-a', path: 'src/data/2026-2030/promises/val2026-a.json' })],
    });
    expect(result.committedPaths.sort()).toEqual(
      [
        'src/data/2026-2030/promises/val2026-a.json',
        'src/data/2026-2030/reasoning-pending.json',
        'src/data/2026-2030/verdict-history.json',
      ].sort(),
    );
    expect(
      JSON.parse(readFileSync(join(root, 'src/data/2026-2030/reasoning-pending.json'), 'utf8')),
    ).toEqual([]);
  });

  it('throws on an empty items list', () => {
    const root = setup();
    expect(() =>
      revertFiles({ root, baseRef: 'base', term: '2026-2030', push: false, items: [] }),
    ).toThrow(/non-empty/);
  });

  it('pushes to the remote by default, and skips with push: false', () => {
    const root = setup();
    addOriginRemote(root);
    const result = revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      runFmt: false,
      items: [item({ id: 'val2026-a', path: 'src/data/2026-2030/promises/val2026-a.json' })],
    });
    expect(result.pushed).toBe(true);
    // The bare origin now has the revert commit.
    const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
    const remoteSha = git(root, 'ls-remote', 'origin', `refs/heads/${branch}`).split(/\s+/)[0];
    expect(remoteSha).toBe(result.commitSha);
  });

  it('never writes a bead ID into the commit message (AGENTS.md: bead IDs go in PR bodies only)', () => {
    const root = setup();
    const result = revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [item({ id: 'val2026-a', path: 'src/data/2026-2030/promises/val2026-a.json' })],
    });
    expect(result.message).not.toMatch(/hemsida-[a-z0-9]+/i);
    expect(git(root, 'log', '-1', '--format=%B')).not.toMatch(/hemsida-[a-z0-9]+/i);
  });

  it('collapses a newline inside a finding reason so the commit body stays one bullet per id', () => {
    const root = setup();
    const result = revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [
        item({
          id: 'val2026-a',
          path: 'src/data/2026-2030/promises/val2026-a.json',
          reason: 'line one\nline two',
        }),
      ],
    });
    expect(result.message).toContain('- val2026-a [unit_error]: line one line two');
    expect(result.message.split('\n').filter((l) => l.startsWith('- val2026-a'))).toHaveLength(1);
  });

  it('refuses to run with anything already staged before it starts', () => {
    const root = setup();
    write(root, 'src/data/2026-2030/promises/val2026-b.json', { already: 'staged' });
    git(root, 'add', 'src/data/2026-2030/promises/val2026-b.json');
    expect(() =>
      revertFiles({
        root,
        baseRef: 'base',
        term: '2026-2030',
        push: false,
        runFmt: false,
        items: [item({ id: 'val2026-a', path: 'src/data/2026-2030/promises/val2026-a.json' })],
      }),
    ).toThrow(/already-staged/);
  });

  // hemsida-bss6.9 AC1: reverting a flagged file appends a Zod-validated verdict-history entry.
  it('appends a verdict-history entry recording what was rejected (AC1)', () => {
    const root = initRepo();
    write(
      root,
      'src/data/2026-2030/promises/val2026-a.json',
      promise({
        id: 'val2026-a',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
        evidence: [],
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    write(
      root,
      'src/data/2026-2030/promises/val2026-a.json',
      promise({
        id: 'val2026-a',
        verdict: { value: 'in_progress', reasoning: 'Something.', date: '2026-11-01' },
        evidence: [
          {
            kind: 'prop',
            dok_id: 'B1',
            designation: 'Prop. 2026/27:7',
            title: 'En proposition',
            date: '2026-10-01',
            url: 'https://data.riksdagen.se/dokument/B1.html',
            relevance: 'full',
          },
        ],
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');

    const result = revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      today: '2026-12-05',
      prNumber: 999,
      decidedByDokId: new Map([['B1', false]]),
      items: [
        item({
          id: 'val2026-a',
          path: 'src/data/2026-2030/promises/val2026-a.json',
          categories: ['planned_not_decided'],
          reason: 'B1 is still planerat, not a real decision',
        }),
      ],
    });
    expect(result.committedPaths).toContain('src/data/2026-2030/verdict-history.json');

    const history = verdictHistoryFileSchema.parse(
      JSON.parse(readFileSync(join(root, 'src/data/2026-2030/verdict-history.json'), 'utf8')),
    );
    expect(history.entries).toHaveLength(1);
    const entry = history.entries[0]!;
    expect(entry).toMatchObject({
      id: 'val2026-a',
      date: '2026-12-05',
      source: 'reviewer_revert',
      from_verdict: 'in_progress',
      to_verdict: 'unassessed',
      reason: 'B1 is still planerat, not a real decision',
      categories: ['planned_not_decided'],
      pr_number: 999,
      active: true,
    });
    expect(entry.rejected_pairs).toEqual([
      { dok_id: 'B1', designation: 'Prop. 2026/27:7', decided_at_rejection: false },
    ]);
  });

  // hemsida-bss6.9 review round 1 (Critical): the real production caller (`./apply.ts`) never
  // passes `decidedByDokId` -- without a self-sufficient default every entry's
  // `decided_at_rejection` would be `undefined` forever, so the bead's own canonical example (a
  // planerat bet later becomes decided) could never actually unblock. `revertFiles` must compute it
  // itself from the SAME cached XML the review step already fetched, with no override given.
  it('computes decided_at_rejection from the cached bet XML on disk when decidedByDokId is not given', () => {
    const root = initRepo();
    write(
      root,
      'src/data/2026-2030/promises/val2026-a.json',
      promise({
        id: 'val2026-a',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
        evidence: [],
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    write(
      root,
      'src/data/2026-2030/promises/val2026-a.json',
      promise({
        id: 'val2026-a',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
        evidence: [
          {
            kind: 'bet',
            dok_id: 'B1',
            designation: 'Bet. 1',
            title: 'Ett betänkande',
            date: '2026-10-01',
            url: 'https://data.riksdagen.se/dokument/B1.html',
            relevance: 'full',
          },
        ],
      }),
    );
    write(
      root,
      'tools/out/riksdag-text/B1.xml',
      '<dokument><doktyp>bet</doktyp></dokument>', // no rdbeslut: still only planerat
    );
    git(root, 'add', 'src/data/2026-2030/promises/val2026-a.json');
    git(root, 'commit', '-q', '-m', 'head'); // tools/out/ is untracked on purpose, same as production

    const result = revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [item({ id: 'val2026-a', path: 'src/data/2026-2030/promises/val2026-a.json' })],
    });
    expect(result.committedPaths).toContain('src/data/2026-2030/verdict-history.json');
    const history = verdictHistoryFileSchema.parse(
      JSON.parse(readFileSync(join(root, 'src/data/2026-2030/verdict-history.json'), 'utf8')),
    );
    expect(history.entries[0]!.rejected_pairs).toEqual([
      { dok_id: 'B1', designation: 'Bet. 1', decided_at_rejection: false },
    ]);
  });

  it('appends a history entry with an empty rejected_pairs list when no new evidence was added', () => {
    const root = setup();
    const result = revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [item({ id: 'val2026-a', path: 'src/data/2026-2030/promises/val2026-a.json' })],
    });
    expect(result.committedPaths).toContain('src/data/2026-2030/verdict-history.json');
    const history = verdictHistoryFileSchema.parse(
      JSON.parse(readFileSync(join(root, 'src/data/2026-2030/verdict-history.json'), 'utf8')),
    );
    expect(history.entries).toHaveLength(1);
    expect(history.entries[0]!.rejected_pairs).toEqual([]);
  });

  it('appends to, never overwrites, a pre-existing verdict-history.json', () => {
    const root = setup();
    write(root, 'src/data/2026-2030/verdict-history.json', {
      entries: [
        {
          id: 'val2026-earlier',
          date: '2026-11-01',
          source: 'reviewer_revert',
          rejected_pairs: [],
          reason: 'earlier revert',
          categories: ['unit_error'],
          active: true,
        },
      ],
    });
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'pre-existing history');

    revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [item({ id: 'val2026-a', path: 'src/data/2026-2030/promises/val2026-a.json' })],
    });
    const history = verdictHistoryFileSchema.parse(
      JSON.parse(readFileSync(join(root, 'src/data/2026-2030/verdict-history.json'), 'utf8')),
    );
    expect(history.entries.map((e) => e.id)).toEqual(['val2026-earlier', 'val2026-a']);
  });
});

describe('cachedBetDecidedStatus', () => {
  it('returns undefined (unknown) for anything but a bet, regardless of cache', () => {
    const root = initRepo();
    write(root, 'tools/out/riksdag-text/P1.xml', '<dokument><doktyp>prop</doktyp></dokument>');
    expect(cachedBetDecidedStatus(root, 'prop', 'P1')).toBeUndefined();
  });

  it('returns undefined (unknown), never false, when the cached XML is missing', () => {
    const root = initRepo();
    expect(cachedBetDecidedStatus(root, 'bet', 'MISSING')).toBeUndefined();
  });

  it('returns false for a bet whose cached XML has no rdbeslut (still planerat)', () => {
    const root = initRepo();
    write(root, 'tools/out/riksdag-text/B1.xml', '<dokument><doktyp>bet</doktyp></dokument>');
    expect(cachedBetDecidedStatus(root, 'bet', 'B1')).toBe(false);
  });

  it('returns true for a bet whose cached XML records a real decision', () => {
    const root = initRepo();
    write(
      root,
      'tools/out/riksdag-text/B1.xml',
      '<dokument><doktyp>bet</doktyp><uppgift><kod>rdbeslut</kod><text>x</text></uppgift></dokument>',
    );
    expect(cachedBetDecidedStatus(root, 'bet', 'B1')).toBe(true);
  });
});

describe('rejectedPairsFromDiff', () => {
  const basePromise = (over: Partial<PromiseRecord>): PromiseRecord =>
    promise({ evidence: [], ...over }) as PromiseRecord;

  it('returns the new riksdag evidence entries on head not present on base', () => {
    const head = basePromise({
      evidence: [
        {
          kind: 'bet',
          dok_id: 'B1',
          designation: 'Bet. 1',
          title: 'T',
          date: '2026-10-01',
          url: 'https://data.riksdagen.se/dokument/B1.html',
          relevance: 'full',
          note: null,
        },
      ],
    });
    expect(rejectedPairsFromDiff(undefined, head, () => undefined)).toEqual([
      { dok_id: 'B1', designation: 'Bet. 1', decided_at_rejection: undefined },
    ]);
  });

  it('excludes an entry already present on base', () => {
    const shared = {
      kind: 'bet' as const,
      dok_id: 'B1',
      designation: 'Bet. 1',
      title: 'T',
      date: '2026-10-01',
      url: 'https://data.riksdagen.se/dokument/B1.html',
      relevance: 'full' as const,
      note: null,
    };
    const base = basePromise({ evidence: [shared] });
    const head = basePromise({ evidence: [shared] });
    expect(rejectedPairsFromDiff(base, head, () => undefined)).toEqual([]);
  });

  it('returns an empty list when head is undefined (no on-disk content to diff)', () => {
    expect(rejectedPairsFromDiff(undefined, undefined, () => undefined)).toEqual([]);
  });
});

// ---- applyReviewChanges (epic hemsida-rbfg, design R-4/R-6, hemsida-rbfg.6) --------------------

function riksdagEvidence(e: {
  kind: string;
  dok_id: string;
  designation: string;
  relevance?: 'full' | 'partial' | 'contradicts';
}): Evidence {
  return {
    kind: e.kind,
    dok_id: e.dok_id,
    designation: e.designation,
    title: `Titel för ${e.dok_id}`,
    date: '2026-10-01',
    url: `https://data.riksdagen.se/dokument/${e.dok_id}.html`,
    relevance: e.relevance ?? 'full',
    note: null,
  } as Evidence;
}

describe('buildReviewChangesCommitMessage', () => {
  it('falls back to buildRevertCommitMessage byte-for-byte when nothing was re-grounded (AC1/AC3)', () => {
    const reverts = [item({ id: 'a', path: 'p/a.json', reason: 'bad' })];
    expect(buildReviewChangesCommitMessage(reverts, [])).toBe(buildRevertCommitMessage(reverts));
  });

  it('names both counts and lists dropped designations when something was re-grounded', () => {
    const head = promiseSchema.parse(
      promise({
        id: 'val2026-retry',
        evidence: [riksdagEvidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 1' })],
      }),
    ) as PromiseRecord;
    const candidate: AcceptedRetryForCommit = {
      id: 'val2026-retry',
      path: 'src/data/2026-2030/promises/val2026-retry.json',
      attempt: 2,
      record: head,
      head,
      dropped: [{ dok_id: 'P1', designation: 'Prop. 1', reason: 'quote not found' }],
      originalFindings: [{ category: 'evidence_mismatch', severity: 'hard', detail: 'bad prop' }],
    };
    const msg = buildReviewChangesCommitMessage(
      [item({ id: 'b', path: 'p/b.json', reason: 'also bad' })],
      [candidate],
    );
    expect(msg).toMatch(/^fix\(data\): re-ground 1 and revert 1 promotion from/);
    expect(msg).toContain(
      '- val2026-retry re-grounded (attempt 2) [evidence_mismatch]: dropped Prop. 1',
    );
    expect(msg).toContain('- b [unit_error]: also bad');
    expect(msg).not.toMatch(/hemsida-/i);
  });

  it('reports "dropped nothing" when a candidate kept every document', () => {
    const head = promiseSchema.parse(promise({ id: 'val2026-retry' })) as PromiseRecord;
    const candidate: AcceptedRetryForCommit = {
      id: 'val2026-retry',
      path: 'src/data/2026-2030/promises/val2026-retry.json',
      attempt: 1,
      record: head,
      head,
      dropped: [],
      originalFindings: [{ category: 'unit_error', severity: 'hard', detail: 'x' }],
    };
    const msg = buildReviewChangesCommitMessage([], [candidate]);
    expect(msg).toContain('dropped nothing');
  });
});

describe('applyReviewChanges', () => {
  function setup(): string {
    const root = initRepo();
    write(
      root,
      'src/data/2026-2030/promises/val2026-retry.json',
      promise({
        id: 'val2026-retry',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
      }),
    );
    write(
      root,
      'src/data/2026-2030/promises/val2026-revert.json',
      promise({
        id: 'val2026-revert',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    write(
      root,
      'src/data/2026-2030/promises/val2026-retry.json',
      promise({
        id: 'val2026-retry',
        verdict: { value: 'fulfilled', reasoning: 'Head reasoning.', date: '2026-11-01' },
        evidence: [riksdagEvidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 1' })],
      }),
    );
    write(
      root,
      'src/data/2026-2030/promises/val2026-revert.json',
      promise({
        id: 'val2026-revert',
        verdict: { value: 'in_progress', reasoning: 'Something.', date: '2026-11-01' },
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');
    return root;
  }

  it('writes the accepted candidate and reverts the other file in exactly ONE commit', () => {
    const root = setup();
    const headBefore = JSON.parse(
      readFileSync(join(root, 'src/data/2026-2030/promises/val2026-retry.json'), 'utf8'),
    ) as PromiseRecord;
    const candidateRecord = promiseSchema.parse(
      promise({
        id: 'val2026-retry',
        verdict: { value: 'unassessed', reasoning: 'Omprövad motivering.', date: '2026-12-05' },
        evidence: [],
      }),
    ) as PromiseRecord;

    const commitCountBefore = git(root, 'rev-list', '--count', 'HEAD').trim();
    const result = applyReviewChanges({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      reverts: [
        item({
          id: 'val2026-revert',
          path: 'src/data/2026-2030/promises/val2026-revert.json',
          reason: 'not a real decision',
        }),
      ],
      regrounded: [
        {
          id: 'val2026-retry',
          path: 'src/data/2026-2030/promises/val2026-retry.json',
          attempt: 1,
          record: candidateRecord,
          head: headBefore,
          dropped: [{ dok_id: 'P1', designation: 'Prop. 1', reason: 'quote not found' }],
          originalFindings: [
            { category: 'evidence_mismatch', severity: 'hard', detail: 'bad prop' },
          ],
        },
      ],
    });

    const commitCountAfter = git(root, 'rev-list', '--count', 'HEAD').trim();
    expect(Number(commitCountAfter) - Number(commitCountBefore)).toBe(1);

    // The retry candidate was written (not reverted to base).
    const retryOnDisk = JSON.parse(
      readFileSync(join(root, 'src/data/2026-2030/promises/val2026-retry.json'), 'utf8'),
    );
    expect(retryOnDisk.verdict.value).toBe('unassessed');
    expect(retryOnDisk.verdict.reasoning).toBe('Omprövad motivering.');

    // The other file was reverted byte-identical to base.
    expect(git(root, 'diff', 'base', '--', 'src/data/2026-2030/promises/val2026-revert.json')).toBe(
      '',
    );

    expect(result.committedPaths.sort()).toEqual(
      [
        'src/data/2026-2030/promises/val2026-retry.json',
        'src/data/2026-2030/promises/val2026-revert.json',
        'src/data/2026-2030/verdict-history.json',
      ].sort(),
    );
    expect(result.message).toMatch(/^fix\(data\): re-ground 1 and revert 1 promotion from/);

    const history = loadVerdictHistory(root, '2026-2030');
    expect(history.entries).toHaveLength(2);
    const retryEntry = history.entries.find((e) => e.id === 'val2026-retry')!;
    expect(retryEntry.source).toBe('reviewer_retry');
    expect(retryEntry.head_verdict).toBe('fulfilled');
    expect(retryEntry.rejected_pairs).toEqual([
      { dok_id: 'P1', designation: 'Prop. 1', decided_at_rejection: undefined },
    ]);
    const revertEntry = history.entries.find((e) => e.id === 'val2026-revert')!;
    expect(revertEntry.source).toBe('reviewer_revert');
  });

  // Code review round 1, important 5: `fixUpReasoningPending` itself is unit-tested (see
  // `describe('fixUpReasoningPending — regroundedIds ...')` below), but its own CALL SITE inside
  // `applyReviewChanges` (passing `opts.regrounded.map((r) => r.id)`, not `[]`) was not — the
  // reviewer confirmed by swapping that argument for `[]` and finding every test still passed.
  // This drives `applyReviewChanges` end to end with a REAL `reasoning-pending.json` holding both
  // the regrounded and the reverted id, so a regression at the call site (not just the helper)
  // would be caught.
  it('drops the regrounded id from reasoning-pending.json unconditionally, in the same commit (AC2)', () => {
    const root = setup();
    // Neither id is pending on `base` (no such file there at all — `stringArrayAt` reads `[]`),
    // so the plain-revert rule (`!baseIds.has(id)`) would drop BOTH ids whether or not the
    // regrounded id is actually passed through — that part alone would not catch the reviewer's
    // repro (swapping `opts.regrounded.map((r) => r.id)` for `[]`). What DOES catch it:
    // `val2026-retry` is never in `reverts` at all (it is in `regrounded`), so ONLY the
    // (unconditional) regrounded-id rule can drop it; with the bug it would stay pending.
    write(root, 'src/data/2026-2030/reasoning-pending.json', ['val2026-retry', 'val2026-revert']);

    const headBefore = JSON.parse(
      readFileSync(join(root, 'src/data/2026-2030/promises/val2026-retry.json'), 'utf8'),
    ) as PromiseRecord;
    const candidateRecord = promiseSchema.parse(
      promise({
        id: 'val2026-retry',
        verdict: { value: 'unassessed', reasoning: 'Omprövad motivering.', date: '2026-12-05' },
        evidence: [],
      }),
    ) as PromiseRecord;

    const result = applyReviewChanges({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      reverts: [
        item({
          id: 'val2026-revert',
          path: 'src/data/2026-2030/promises/val2026-revert.json',
          reason: 'not a real decision',
        }),
      ],
      regrounded: [
        {
          id: 'val2026-retry',
          path: 'src/data/2026-2030/promises/val2026-retry.json',
          attempt: 1,
          record: candidateRecord,
          head: headBefore,
          dropped: [],
          originalFindings: [{ category: 'unit_error', severity: 'hard', detail: 'x' }],
        },
      ],
    });

    expect(result.committedPaths).toContain('src/data/2026-2030/reasoning-pending.json');
    const pending = JSON.parse(
      readFileSync(join(root, 'src/data/2026-2030/reasoning-pending.json'), 'utf8'),
    );
    // Both ids are dropped: `val2026-revert` via the plain-revert rule (absent from `base`,
    // `revertFiles`' own existing behaviour), `val2026-retry` via the regrounded-id rule — the
    // one `applyReviewChanges` must actually pass `opts.regrounded`'s ids into for this to hold.
    expect(pending).toEqual([]);
  });

  it('works with an empty revert list (every retry-eligible file accepted)', () => {
    const root = setup();
    const headBefore = JSON.parse(
      readFileSync(join(root, 'src/data/2026-2030/promises/val2026-retry.json'), 'utf8'),
    ) as PromiseRecord;
    const candidateRecord = promiseSchema.parse(
      promise({
        id: 'val2026-retry',
        verdict: { value: 'unassessed', reasoning: 'x', date: '2026-12-05' },
      }),
    ) as PromiseRecord;
    // Also restore `val2026-revert` to base first so the working tree stays clean for this
    // deliberately revert-free call (this test only exercises `regrounded`, not `reverts`).
    git(root, 'checkout', 'base', '--', 'src/data/2026-2030/promises/val2026-revert.json');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'restore revert file to base for this test');

    const result = applyReviewChanges({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      reverts: [],
      regrounded: [
        {
          id: 'val2026-retry',
          path: 'src/data/2026-2030/promises/val2026-retry.json',
          attempt: 1,
          record: candidateRecord,
          head: headBefore,
          dropped: [],
          originalFindings: [{ category: 'unit_error', severity: 'hard', detail: 'x' }],
        },
      ],
    });
    expect(result.committedPaths).toContain('src/data/2026-2030/promises/val2026-retry.json');
    expect(result.message).toMatch(/^fix\(data\): re-ground 1 and revert 0 promotions from/);
  });

  it('throws with nothing to revert or re-ground', () => {
    const root = setup();
    expect(() =>
      applyReviewChanges({
        root,
        baseRef: 'base',
        term: '2026-2030',
        push: false,
        runFmt: false,
        reverts: [],
        regrounded: [],
      }),
    ).toThrow(/nothing to revert or re-ground/);
  });
});

describe('fixUpReasoningPending — regroundedIds (design: "drop the id, its reasoning is fresh model text")', () => {
  it('drops a re-grounded id unconditionally, even when it was already pending on base', () => {
    const root = initRepo();
    write(root, 'src/data/2026-2030/reasoning-pending.json', ['val2026-retry']);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    const changed = fixUpReasoningPending(root, 'base', '2026-2030', [], ['val2026-retry']);
    expect(changed).toBe(true);
    const pending = JSON.parse(
      readFileSync(join(root, 'src/data/2026-2030/reasoning-pending.json'), 'utf8'),
    );
    expect(pending).toEqual([]);
  });

  it('leaves the file untouched when neither reverted nor regrounded ids match (AC1 byte-for-byte)', () => {
    const root = initRepo();
    write(root, 'src/data/2026-2030/reasoning-pending.json', ['other-id']);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    expect(fixUpReasoningPending(root, 'base', '2026-2030', ['val2026-retry'], [])).toBe(false);
  });
});

describe('revertFiles: Klart / Återstår lists go with the file (hemsida-jpgr)', () => {
  it('a reverted promotion keeps none of the lists the pipeline wrote for it', () => {
    const root = initRepo();
    const rel = 'src/data/2026-2030/promises/val2026-a.json';
    write(root, rel, promise({ id: 'val2026-a' }));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    const promoted = promise({
      id: 'val2026-a',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har lagt fram ett förslag.',
        date: '2026-11-01',
      },
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2026/27:42',
          title: 'En proposition',
          date: '2026-11-01',
          url: 'https://data.riksdagen.se/dokument/P1.html',
          relevance: 'full',
          note: null,
        },
      ],
    });
    const progress = {
      basis: evidenceBasis(promiseSchema.parse(promoted)),
      date: '2026-12-26',
      by: 'ai',
      model: 'claude-sonnet-5-5',
      done: [
        { text: 'Regeringen har lagt fram ett förslag om saken i en proposition.', cites: ['P1'] },
      ],
      remaining: [
        { text: 'Riksdagen har inte beslutat om förslaget i propositionen.', cites: ['P1'] },
      ],
      against: [],
    };
    write(root, rel, { ...promoted, progress });
    expect(
      promiseSchema.parse(JSON.parse(readFileSync(join(root, rel), 'utf8'))).progress,
    ).toBeDefined();
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');

    revertFiles({
      root,
      baseRef: 'base',
      term: '2026-2030',
      push: false,
      runFmt: false,
      items: [item({ id: 'val2026-a', path: rel, categories: ['progress_line'] })],
    });
    const after = JSON.parse(readFileSync(join(root, rel), 'utf8')) as { progress?: unknown };
    expect(after.progress).toBeUndefined();
  });
});
