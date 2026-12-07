/**
 * Integration tests for re-grounding wired into `runApplyLoop` (epic hemsida-rbfg, hemsida-rbfg.6):
 * `--retry-mode off|shadow|on`, the one-commit guarantee, verdict-history provenance, and the
 * shadow/budget-exhausted edge cases. Deliberately a SEPARATE file from `./apply.test.ts` (which
 * stays untouched — AC1's "byte-for-byte today's behaviour" is proven by that file's own,
 * unmodified tests still passing): this file only exercises `retryMode !== 'off'`.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runApplyLoop } from './apply.ts';
import { createReviewMemoryCache } from './cache.ts';
import type { FileJudge, FileJudgeResult } from './judge.ts';
import { createFakeRelabelJudge } from './retry-judge.ts';
import { createFakeReasoningJudge } from '../write-reasoning.ts';
import { loadVerdictHistory } from './history.ts';
import { outcomeSchema } from './outcome.ts';
import type { ReviewCache } from './cache.ts';
import type { Finding } from './types.ts';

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

const toolsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Seeds the scratch repo's `tools/link-configs/<term>-v1.json` with this repo's own real 2026-2030
 * config — `./retry-prompt.ts`'s `loadLinkInstructions` reads it from `--root`, which a scratch
 * repo (`setupRetryScenario` below) never has one of its own. */
function seedLinkConfig(root: string): void {
  mkdirSync(join(root, 'tools/link-configs'), { recursive: true });
  copyFileSync(
    join(toolsRoot, 'link-configs/ci-incremental-2026-2030-v1.json'),
    join(root, 'tools/link-configs/ci-incremental-2026-2030-v1.json'),
  );
}

const RETRY_PATH = 'src/data/2026-2030/promises/val2026-retry.json';
const OUTCOME_PATH = 'src/data/2026-2030/promises/val2026-outcome.json';

// `<p>SENTENCE</p>` round-trips verbatim through `extractTier1`'s plain-paragraph extraction (same
// fixture shape `./retry.test.ts` uses), so a quote copied from it always verifies against the
// candidate's own rendered document text.
const SENTENCE_PROP =
  'Regeringen foreslar i propositionen nya regler som paverkar bostadsbyggandet under de kommande aren.';
const SENTENCE_SOU =
  'Utredningen har lamnat ett forslag om nya regler for hur bostader ska byggas i hela landet.';

const RAW_TEXT: Record<string, string> = {
  P1: `<p>${SENTENCE_PROP}</p>`,
  S1: `<p>${SENTENCE_SOU}</p>`,
  D1: '<dokumentstatus><dokument><doktyp>dir</doktyp></dokument></dokumentstatus>',
  D2: '<dokumentstatus><dokument><doktyp>dir</doktyp></dokument></dokumentstatus>',
  D3: '<dokumentstatus><dokument><doktyp>dir</doktyp></dokument></dokumentstatus>',
};

async function fetchText(dokId: string): Promise<string | null> {
  return RAW_TEXT[dokId] ?? null;
}

/**
 * One retry-eligible flagged file (a "bad" prop P1 + a "good" sou S1, design R-3's
 * `evidence_mismatch` category), one non-retryable flagged file (`outcome_type_rule`, the
 * preflight check), and three clean/defensible files — 2 of 5 (40%) flagged, below the default 50%
 * escalation threshold, so `decideOutcome` returns `revert_and_continue` and the retry loop
 * genuinely runs.
 */
function setupRetryScenario(): string {
  const root = mkdtempSync(join(tmpdir(), 'apply-retry-'));
  tmpDirs.push(root);

  write(root, RETRY_PATH, promise({ id: 'val2026-retry' }));
  write(root, OUTCOME_PATH, promise({ id: 'val2026-outcome', type: 'outcome' }));
  for (const n of [1, 2, 3]) {
    write(
      root,
      `src/data/2026-2030/promises/val2026-clean-${n}.json`,
      promise({ id: `val2026-clean-${n}` }),
    );
  }
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'branch', 'base');

  write(
    root,
    RETRY_PATH,
    promise({
      id: 'val2026-retry',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har lagt fram en proposition och en utredning om detta.',
        date: '2026-11-01',
      },
      evidence: [
        evidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:12' }),
        evidence({ kind: 'sou', dok_id: 'S1', designation: 'SOU 2026:5' }),
      ],
    }),
  );
  write(
    root,
    OUTCOME_PATH,
    promise({
      id: 'val2026-outcome',
      type: 'outcome',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har lagt fram en proposition om detta.',
        date: '2026-11-01',
      },
      evidence: [evidence({ kind: 'prop', dok_id: 'P1b', designation: 'Prop. 2026/27:13' })],
    }),
  );
  for (const [n, dokId] of [
    [1, 'D1'],
    [2, 'D2'],
    [3, 'D3'],
  ] as const) {
    write(
      root,
      `src/data/2026-2030/promises/val2026-clean-${n}.json`,
      promise({
        id: `val2026-clean-${n}`,
        verdict: {
          value: 'in_progress',
          reasoning: 'Regeringen har tillsatt en utredning om detta.',
          date: '2026-11-01',
        },
        evidence: [evidence({ kind: 'dir', dok_id: dokId })],
      }),
    );
  }
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'head');
  seedLinkConfig(root);
  return root;
}

/** Re-reports preflight hard findings for every path EXCEPT `RETRY_PATH`, where it instead checks
 * whether the "bad" prop `P1` is still part of this review's own new-document set — present on the
 * pipeline's head (flagging it `evidence_mismatch`), absent on a re-grounded candidate that dropped
 * it (clean). This is a deliberately simple test double, not `createFakeFileJudge`: it needs to
 * tell head and a re-grounded candidate of the SAME promise apart by their evidence, which no
 * preflight check does on its own. */
function trackingJudge(calls: { path: string }[]): FileJudge {
  return {
    kind: 'fake',
    async judge(input): Promise<FileJudgeResult> {
      calls.push({ path: input.context.path });
      if (input.context.path === RETRY_PATH) {
        const hasBadProp = input.context.documents.some((d) => d.dok_id === 'P1');
        const findings: (Finding & { severity: 'hard' | 'minor' })[] = hasBadProp
          ? [
              {
                category: 'evidence_mismatch',
                severity: 'hard' as const,
                designation: 'Prop. 2026/27:12',
                detail: "Prop. 2026/27:12 does not actually support this promise's claim.",
              },
            ]
          : [];
        return {
          findings,
          confidence: 'high',
          decision: findings.length > 0 ? 'indefensible' : 'defensible',
          summary_en: findings.length > 0 ? 'bad prop flagged' : 'clean after re-grounding',
          tokens: 10,
        };
      }
      const findings = input.context.preflightFindings.filter(
        (f): f is Finding & { severity: 'hard' } => f.severity === 'hard',
      );
      return {
        findings,
        confidence: 'high',
        decision: findings.length > 0 ? 'indefensible' : 'defensible',
        summary_en: findings.length > 0 ? 'preflight hard finding' : 'clean',
        tokens: 10,
      };
    },
  };
}

function loopOpts(root: string, prHeadSha: string, calls: { path: string }[]) {
  return {
    root,
    baseRef: 'base',
    prHeadSha,
    judge: trackingJudge(calls),
    judgeKind: 'fake',
    model: 'claude-opus-5-5',
    rulesText: 'rules',
    maxCostUsd: 5,
    fetchText,
    cache: createReviewMemoryCache(),
    runFmt: false,
    shadow: false,
    push: false,
    log: () => {},
    relabelJudge: createFakeRelabelJudge(),
    relabelModel: 'claude-sonnet-5-5',
    reasoningJudge: createFakeReasoningJudge(),
    reasoningModel: 'claude-sonnet-5-5',
  };
}

describe('runApplyLoop — retryMode off (AC1 sanity)', () => {
  it('never touches the relabel/reasoning judges and reverts both flagged files', async () => {
    const root = setupRetryScenario();
    const sha = git(root, 'rev-parse', 'HEAD');
    const calls: { path: string }[] = [];
    const outcome = await runApplyLoop({ ...loopOpts(root, sha, calls), retryMode: 'off' });
    expect(outcome.action).toBe('merge');
    expect(outcome.retry_mode).toBe('off');
    expect(outcome.retried).toEqual([]);
    expect(outcome.retry_spend).toBeUndefined();
    expect(outcome.reverted.map((r) => r.id).sort()).toEqual(['val2026-outcome', 'val2026-retry']);
    expect(readFileSync(join(root, RETRY_PATH), 'utf8')).toBe(
      git(root, 'show', 'base:' + RETRY_PATH) + '\n',
    );
  });
});

describe('runApplyLoop — retryMode on (AC2)', () => {
  it('writes the re-grounded candidate and reverts the other flagged file in ONE commit', async () => {
    const root = setupRetryScenario();
    const sha = git(root, 'rev-parse', 'HEAD');
    const calls: { path: string }[] = [];
    const outcome = await runApplyLoop({
      ...loopOpts(root, sha, calls),
      retryMode: 'on',
      retryMaxCostUsd: 2,
    });

    expect(outcome.action).toBe('merge');
    expect(outcome.retry_mode).toBe('on');
    expect(outcome.retry_spend).toBeDefined();
    expect(outcome.retry_spend!.spent_usd).toBeGreaterThan(0);

    // Code review round 1, critical 1: `outcomeSchema` is a `z.strictObject`, and `retry_spend`
    // used to carry `remaining_usd`/`entries` straight from `Budget.summary()` — which `.parse`
    // rejects with `unrecognized_keys`. The CLI (`tools/review-data-pr.ts`) calls this SAME
    // `outcomeSchema.parse(outcome)` AFTER this loop has already committed and pushed, so a
    // regression here would (as it did) crash every real shadow/on run post-commit, not just
    // fail a unit test in isolation. Asserted on the real object this function returns, not a
    // hand-built fixture.
    expect(() => outcomeSchema.parse(outcome)).not.toThrow();

    // Exactly one new commit was made by the loop itself (the pipeline's own "head" commit, plus
    // this one commit — one round, no second revert-and-reloop round needed since round 2 is a
    // clean merge).
    const log = git(root, 'log', '--format=%H', 'base..HEAD').split('\n').filter(Boolean);
    expect(log).toHaveLength(2);
    const commitSha = log[0]!;
    expect(outcome.final_head_sha).toBe(commitSha);

    // The re-grounded candidate dropped P1 and kept S1; the outcome-type file was reverted to base.
    const retryRecord = JSON.parse(readFileSync(join(root, RETRY_PATH), 'utf8'));
    expect(retryRecord.evidence.map((e: { dok_id: string }) => e.dok_id)).toEqual(['S1']);
    const outcomeRecord = readFileSync(join(root, OUTCOME_PATH), 'utf8');
    expect(outcomeRecord).toBe(git(root, 'show', 'base:' + OUTCOME_PATH) + '\n');

    // Only one commit total — both the write and the revert are IN that same commit.
    const committedFiles = git(root, 'show', '--format=', '--name-only', commitSha)
      .split('\n')
      .filter(Boolean);
    expect(committedFiles).toContain(RETRY_PATH);
    expect(committedFiles).toContain(OUTCOME_PATH);
    expect(committedFiles).toContain('src/data/2026-2030/verdict-history.json');

    // Both the accepted retry and the plain revert show up in `reverted`? No: an accepted retry is
    // NOT a revert. Only the outcome-type file (and nothing else) is in `reverted`.
    expect(outcome.reverted.map((r) => r.id)).toEqual(['val2026-outcome']);

    // `retried` reports the accepted candidate, applied under `retryMode: 'on'`.
    expect(outcome.retried).toHaveLength(1);
    expect(outcome.retried[0]).toMatchObject({
      id: 'val2026-retry',
      outcome: 'accepted',
      attempts: 1,
      applied: true,
    });
    expect(outcome.retried[0]!.original_categories).toEqual(['evidence_mismatch']);
    expect(outcome.retried[0]!.dropped).toEqual(['Prop. 2026/27:12']);

    // Verdict history: one `reviewer_retry` entry (the accepted candidate) and one
    // `reviewer_revert` entry (the outcome-type file).
    const history = loadVerdictHistory(root, '2026-2030');
    const retryEntry = history.entries.find((e) => e.source === 'reviewer_retry');
    const revertEntry = history.entries.find((e) => e.source === 'reviewer_revert');
    expect(retryEntry).toBeDefined();
    expect(retryEntry!.id).toBe('val2026-retry');
    expect(retryEntry!.attempt).toBe(1);
    expect(retryEntry!.head_verdict).toBe('in_progress');
    expect(retryEntry!.original_findings).toHaveLength(1);
    expect(retryEntry!.rejected_pairs.map((p) => p.dok_id)).toEqual(['P1']);
    expect(revertEntry).toBeDefined();
    expect(revertEntry!.id).toBe('val2026-outcome');
    // The outcome-type file was never retry-eligible: it never entered the attempt loop.
    expect(revertEntry!.retry_attempts).toBeUndefined();

    // Round 2 reviews the re-grounded candidate as a cache hit: the retry path was judged by the
    // model TWICE (the original head, then the candidate during the retry's own blind review) —
    // never a third time for round 2's confirmation pass.
    expect(calls.filter((c) => c.path === RETRY_PATH)).toHaveLength(2);
  });

  it('is byte-for-byte a pure revert of both files under --retry-mode shadow (AC3)', async () => {
    const onRoot = setupRetryScenario();
    const onSha = git(onRoot, 'rev-parse', 'HEAD');
    const onOutcome = await runApplyLoop({
      ...loopOpts(onRoot, onSha, []),
      retryMode: 'shadow',
      retryMaxCostUsd: 2,
    });

    const offRoot = setupRetryScenario();
    const offSha = git(offRoot, 'rev-parse', 'HEAD');
    const offOutcome = await runApplyLoop({ ...loopOpts(offRoot, offSha, []), retryMode: 'off' });

    expect(onOutcome.action).toBe('merge');
    expect(onOutcome.retry_mode).toBe('shadow');
    expect(onOutcome.shadow).toBe(false); // this is `--shadow`'s own git-level option, unrelated
    expect(onOutcome.reverted.map((r) => r.id).sort()).toEqual(
      offOutcome.reverted.map((r) => r.id).sort(),
    );
    expect(readFileSync(join(onRoot, RETRY_PATH), 'utf8')).toBe(
      readFileSync(join(offRoot, RETRY_PATH), 'utf8'),
    );
    expect(readFileSync(join(onRoot, OUTCOME_PATH), 'utf8')).toBe(
      readFileSync(join(offRoot, OUTCOME_PATH), 'utf8'),
    );

    // The retry loop still ran and is reported, just never applied.
    expect(onOutcome.retried).toHaveLength(1);
    expect(onOutcome.retried[0]).toMatchObject({
      id: 'val2026-retry',
      outcome: 'accepted',
      applied: false,
    });
  });

  it('escalates with zero relabel/reasoning calls and no commit on a majority-flagged run (AC4)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'apply-retry-escalate-'));
    tmpDirs.push(root);
    write(root, RETRY_PATH, promise({ id: 'val2026-retry' }));
    write(root, OUTCOME_PATH, promise({ id: 'val2026-outcome', type: 'outcome' }));
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');
    write(
      root,
      RETRY_PATH,
      promise({
        id: 'val2026-retry',
        verdict: { value: 'in_progress', reasoning: 'x', date: '2026-11-01' },
        evidence: [
          evidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:12' }),
          evidence({ kind: 'sou', dok_id: 'S1', designation: 'SOU 2026:5' }),
        ],
      }),
    );
    write(
      root,
      OUTCOME_PATH,
      promise({
        id: 'val2026-outcome',
        type: 'outcome',
        verdict: { value: 'fulfilled', reasoning: 'x', date: '2026-11-01' },
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');
    const sha = git(root, 'rev-parse', 'HEAD');

    let relabelCalls = 0;
    let reasoningCalls = 0;
    const relabelJudge = createFakeRelabelJudge();
    const reasoningJudge = createFakeReasoningJudge();
    const countingRelabel = {
      kind: 'fake',
      relabel: (...args: Parameters<typeof relabelJudge.relabel>) => {
        relabelCalls++;
        return relabelJudge.relabel(...args);
      },
    };
    const countingReasoning = {
      kind: 'fake',
      write: (...args: Parameters<typeof reasoningJudge.write>) => {
        reasoningCalls++;
        return reasoningJudge.write(...args);
      },
    };

    const calls: { path: string }[] = [];
    const outcome = await runApplyLoop({
      ...loopOpts(root, sha, calls),
      relabelJudge: countingRelabel,
      reasoningJudge: countingReasoning,
      retryMode: 'on',
      retryMaxCostUsd: 2,
    });

    expect(outcome.action).toBe('escalate');
    expect(relabelCalls).toBe(0);
    expect(reasoningCalls).toBe(0);
    expect(outcome.retried).toEqual([]);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(sha); // no commit was made
  });

  it('reverts every eligible file for "retry budget exhausted" at a 0 retry budget, never escalating on that account (AC5)', async () => {
    const root = setupRetryScenario();
    const sha = git(root, 'rev-parse', 'HEAD');
    let relabelCalls = 0;
    const relabelJudge = createFakeRelabelJudge();
    const countingRelabel = {
      kind: 'fake',
      relabel: (...args: Parameters<typeof relabelJudge.relabel>) => {
        relabelCalls++;
        return relabelJudge.relabel(...args);
      },
    };
    const calls: { path: string }[] = [];
    const outcome = await runApplyLoop({
      ...loopOpts(root, sha, calls),
      relabelJudge: countingRelabel,
      retryMode: 'on',
      retryMaxCostUsd: 0,
    });

    expect(relabelCalls).toBe(0);
    expect(outcome.action).toBe('merge');
    expect(outcome.retry_spend).toEqual({ cap_usd: 0, spent_usd: 0 });
    // Same regression check as AC2: a negative/odd cap (critical 2) or an un-stripped
    // `Budget.summary()` (critical 1) would both fail this on the real returned outcome.
    expect(() => outcomeSchema.parse(outcome)).not.toThrow();
    expect(outcome.retried).toHaveLength(1);
    expect(outcome.retried[0]).toMatchObject({
      id: 'val2026-retry',
      outcome: 'reverted',
      attempts: 0,
      applied: false,
    });
    expect(outcome.reverted.map((r) => r.id).sort()).toEqual(['val2026-outcome', 'val2026-retry']);
    const retried = outcome.reverted.find((r) => r.id === 'val2026-retry')!;
    expect(retried.retry_attempts).toBe(0);
    expect(readFileSync(join(root, RETRY_PATH), 'utf8')).toBe(
      git(root, 'show', 'base:' + RETRY_PATH) + '\n',
    );
  });
});

/** A `ReviewCache` that never stores anything — every review in every round is a genuine, fresh
 * judge call, never a cache hit. Only used by the "round 1 only" test below, which deliberately
 * needs a round-2 re-review of the accepted candidate to be a REAL call (so it can flip the
 * verdict), not the cache hit `./apply.ts`'s design otherwise guarantees (see the AC2 test's own
 * "never a third time" comment). */
function noStoreCache(): ReviewCache {
  return { has: () => false, get: () => undefined, put: () => {} };
}

describe('runApplyLoop — retries never recur past round 1 (code review round 1/2, important 4)', () => {
  // Code review round 2 on PR #350: this earlier analysis was WRONG, and the reviewer proved it
  // with a real repro — see the "an advanced base ref" test below for the actual mechanism and a
  // real test of the `round === 1` guards. `everDefensibleIds`'s own non-determinism safety net
  // (exercised here) is still a real, separate thing worth testing, just not a substitute for that
  // one: this test's `decideOutcome` call ESCALATES before ever reaching either guarded call site
  // (`decision.action === 'escalate'` breaks the loop earlier in `./apply.ts`), so it would pass
  // identically whether or not the `round === 1` checks existed at all.
  it(
    'a round-2 flag on the accepted candidate (simulated review non-determinism) escalates with ' +
      'ZERO additional relabel calls, via decideOutcome — a SEPARATE safety net from the round-1 ' +
      'guards (see "an advanced base ref" below for a test of those)',
    async () => {
      const root = setupRetryScenario();
      const sha = git(root, 'rev-parse', 'HEAD');
      let relabelCalls = 0;
      const relabelJudge = createFakeRelabelJudge();
      const countingRelabel = {
        kind: 'fake',
        relabel: (...args: Parameters<typeof relabelJudge.relabel>) => {
          relabelCalls++;
          return relabelJudge.relabel(...args);
        },
      };

      const calls: { path: string }[] = [];
      let retryPathCalls = 0;
      const flakyJudge: FileJudge = {
        kind: 'fake',
        async judge(input): Promise<FileJudgeResult> {
          calls.push({ path: input.context.path });
          if (input.context.path !== RETRY_PATH) {
            const findings = input.context.preflightFindings.filter(
              (f): f is Finding & { severity: 'hard' } => f.severity === 'hard',
            );
            return {
              findings,
              confidence: 'high',
              decision: findings.length > 0 ? 'indefensible' : 'defensible',
              summary_en: findings.length > 0 ? 'preflight hard finding' : 'clean',
              tokens: 10,
            };
          }
          retryPathCalls++;
          const hasBadProp = input.context.documents.some((d) => d.dok_id === 'P1');
          if (hasBadProp) {
            // Round 1's own review of the pipeline's unmodified head.
            return {
              findings: [
                {
                  category: 'evidence_mismatch',
                  severity: 'hard',
                  designation: 'Prop. 2026/27:12',
                  detail: "Prop. 2026/27:12 does not actually support this promise's claim.",
                },
              ],
              confidence: 'high',
              decision: 'indefensible',
              summary_en: 'bad prop flagged',
              tokens: 10,
            };
          }
          if (retryPathCalls === 2) {
            // The retry's own blind review of the re-grounded candidate (P1 dropped, S1 kept):
            // defensible, so this attempt is accepted — same as the AC2 scenario.
            return {
              findings: [],
              confidence: 'high',
              decision: 'defensible',
              summary_en: 'clean after re-grounding',
              tokens: 10,
            };
          }
          // Round 2's own fresh review of that SAME accepted candidate (forced by `noStoreCache`,
          // never a real cache hit): simulates review non-determinism flipping the same file back
          // to indefensible, still a retryable category.
          return {
            findings: [
              {
                category: 'evidence_mismatch',
                severity: 'hard',
                designation: 'SOU 2026:5',
                detail: 'Flaky re-review: SOU 2026:5 no longer looks sufficient on its own.',
              },
            ],
            confidence: 'high',
            decision: 'indefensible',
            summary_en: 'flaky re-review flag',
            tokens: 10,
          };
        },
      };

      const outcome = await runApplyLoop({
        ...loopOpts(root, sha, calls),
        judge: flakyJudge,
        cache: noStoreCache(),
        relabelJudge: countingRelabel,
        retryMode: 'on',
        retryMaxCostUsd: 2,
      });

      expect(outcome.action).toBe('escalate');
      expect(outcome.reasons.join(' ')).toMatch(/non-deterministic review/);
      // Exactly one relabel call: round 1's single accepted attempt. `decideOutcome`'s hard
      // escalate (asserted above) is what prevents a second one here — NOT the `round === 1`
      // guards, which this scenario never reaches either way.
      expect(relabelCalls).toBe(1);
      // Round 1 made exactly one commit (the accepted candidate + the plain outcome-type revert);
      // escalate never commits anything of its own.
      const log = git(root, 'log', '--format=%H', 'base..HEAD').split('\n').filter(Boolean);
      expect(log).toHaveLength(2);
    },
  );

  /**
   * The REAL mechanism (code review round 2's own repro): `./run.ts`'s `diffPaths` diffs a
   * three-dot `baseRef...HEAD` against the MERGE BASE of the two refs, while
   * `revertFiles`/`applyReviewChanges` restore a flagged file to `baseRef` ITSELF (`git checkout
   * <baseRef> -- <path>`). Those are the same ref only when `baseRef` is pinned to the exact merge
   * base. The CI workflow (hemsida-rbfg.7) passes a MOVING branch tip (`origin/$BASE_REF`), so if
   * `main` advances a promise file after this PR branched, round 1 reverting that file restores it
   * to `main`'s NEWER content — which still differs from the merge base, so the file stays in
   * every later round's diff. Its id was never in `everDefensibleIds` (it was INDEFENSIBLE in
   * round 1, never accepted), so a fresh flag on it in round 2+ is a genuine, untracked
   * `revert_and_continue` — reaching the `round === 1`-guarded retry block were the guard not
   * there. Set up here: `base` branches off an ancestor commit, `HEAD` (the PR) branches off the
   * SAME ancestor with the bad prop, and `base` is then advanced on its own with UNRELATED new
   * content for the same file (simulating `main` moving under the PR) before the loop ever runs.
   */
  function setupAdvancedBaseScenario(): string {
    const root = mkdtempSync(join(tmpdir(), 'apply-retry-advanced-base-'));
    tmpDirs.push(root);

    write(root, RETRY_PATH, promise({ id: 'val2026-retry' }));
    for (const n of [1, 2, 3]) {
      write(
        root,
        `src/data/2026-2030/promises/val2026-clean-${n}.json`,
        promise({ id: `val2026-clean-${n}` }),
      );
    }
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'ancestor (the real merge base)');
    git(root, 'branch', 'base'); // `base` starts AT the merge base.

    // The PR's own head: a bad prop on `val2026-retry`, clean `dir` evidence on the rest — stays
    // on the repo's default branch, which is what this function returns (never detached: a
    // non-shadow `runApplyLoop` refuses to start from a detached HEAD).
    write(
      root,
      RETRY_PATH,
      promise({
        id: 'val2026-retry',
        verdict: {
          value: 'in_progress',
          reasoning: 'Regeringen har lagt fram en proposition om detta.',
          date: '2026-11-01',
        },
        evidence: [evidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:12' })],
      }),
    );
    for (const [n, dokId] of [
      [1, 'D1'],
      [2, 'D2'],
      [3, 'D3'],
    ] as const) {
      write(
        root,
        `src/data/2026-2030/promises/val2026-clean-${n}.json`,
        promise({
          id: `val2026-clean-${n}`,
          verdict: {
            value: 'in_progress',
            reasoning: 'Regeringen har tillsatt en utredning om detta.',
            date: '2026-11-01',
          },
          evidence: [evidence({ kind: 'dir', dok_id: dokId })],
        }),
      );
    }
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'PR head');
    const prBranch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');

    // Advance `base` past the merge base, independently of the PR — simulating CI's moving
    // `--base-ref` picking up a `main` commit that landed after this PR branched off. Only
    // `val2026-retry` changes, to content different from BOTH the ancestor and the PR head.
    git(root, 'checkout', '-q', 'base');
    write(
      root,
      RETRY_PATH,
      promise({
        id: 'val2026-retry',
        verdict: {
          value: 'in_progress',
          reasoning: 'En annan utredning, oberoende av den har PR-grenen.',
          date: '2026-10-01',
        },
        evidence: [evidence({ kind: 'dir', dok_id: 'D9' })],
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'main advances independently (simulates a moving --base-ref)');

    git(root, 'checkout', '-q', prBranch); // back to the PR head for the loop to actually run on.
    seedLinkConfig(root);
    return root;
  }

  it('an advanced base ref: round 2 detects the same flagged file is already byte-identical to baseRef and resolves without a no-op revert or escalation (hemsida-4ejk)', async () => {
    const root = setupAdvancedBaseScenario();
    const prHeadSha = git(root, 'rev-parse', 'HEAD');
    let relabelCalls = 0;
    const relabelJudge = createFakeRelabelJudge();
    const countingRelabel = {
      kind: 'fake',
      relabel: (...args: Parameters<typeof relabelJudge.relabel>) => {
        relabelCalls++;
        return relabelJudge.relabel(...args);
      },
    };

    // Flags `RETRY_PATH` unconditionally, REGARDLESS of its content — exactly what a genuinely
    // broken/undesirable promotion looks like to a reviewer that never changes its mind about it,
    // no matter what `main`'s own content or a re-grounded candidate's content happen to be. Every
    // other file is judged normally (preflight only, always clean here).
    const calls: { path: string }[] = [];
    const alwaysFlagJudge: FileJudge = {
      kind: 'fake',
      async judge(input): Promise<FileJudgeResult> {
        calls.push({ path: input.context.path });
        if (input.context.path !== RETRY_PATH) {
          const findings = input.context.preflightFindings.filter(
            (f): f is Finding & { severity: 'hard' } => f.severity === 'hard',
          );
          return {
            findings,
            confidence: 'high',
            decision: findings.length > 0 ? 'indefensible' : 'defensible',
            summary_en: findings.length > 0 ? 'preflight hard finding' : 'clean',
            tokens: 10,
          };
        }
        return {
          findings: [
            {
              category: 'evidence_mismatch',
              severity: 'hard',
              designation: 'val2026-retry',
              detail: 'Always flagged, for this test — simulates a genuinely bad promotion.',
            },
          ],
          confidence: 'high',
          decision: 'indefensible',
          summary_en: 'always flagged',
          tokens: 10,
        };
      },
    };

    const outcome = await runApplyLoop({
      root,
      baseRef: 'base',
      prHeadSha,
      judge: alwaysFlagJudge,
      judgeKind: 'fake',
      model: 'claude-opus-5-5',
      rulesText: 'rules',
      maxCostUsd: 5,
      fetchText,
      cache: createReviewMemoryCache(),
      runFmt: false,
      shadow: false,
      push: false,
      log: () => {},
      relabelJudge: countingRelabel,
      relabelModel: 'claude-sonnet-5-5',
      reasoningJudge: createFakeReasoningJudge(),
      reasoningModel: 'claude-sonnet-5-5',
      retryMode: 'on',
      retryMaxCostUsd: 2,
      maxRetries: 1,
    });

    // 1 of 4 files flagged in BOTH rounds (below the 50% escalation threshold), so `decideOutcome`
    // itself still returns `revert_and_continue` for round 2 — but by round 2 `val2026-retry` is
    // already byte-identical to `base`'s current content (round 1's own revert restored it there,
    // and `base` has not moved since), so the new hemsida-4ejk check drops it from round 2's revert
    // set before committing anything, finds nothing left to do, and resolves the loop as `merge`
    // instead of committing a no-op revert and looping on to round 3/escalation.
    expect(outcome.rounds).toHaveLength(2);
    expect(outcome.rounds.every((r) => r.policy_action === 'revert_and_continue')).toBe(true);
    expect(outcome.action).toBe('merge');
    expect(outcome.reasons.join(' ')).toMatch(
      /already byte-identical to base's current content.*val2026-retry/,
    );

    // The retry block ran exactly once (round 1's own single attempt, `maxRetries: 1`) — round 2
    // never reaches the retry integration at all (it is round-1-only), and the hemsida-4ejk check
    // resolves round 2 before any commit, so there is nothing for a regression to call `relabel`
    // again against.
    expect(relabelCalls).toBe(1);

    // Exactly one commit: round 1's own real revert (restoring `val2026-retry` to base's then-
    // current content). Round 2 makes NO commit — the hemsida-4ejk fix is precisely that it must
    // not commit another no-op revert for an already-resolved file.
    const newCommits = git(root, 'log', '--format=%H', `${prHeadSha}..HEAD`)
      .split('\n')
      .filter(Boolean);
    expect(newCommits).toHaveLength(1);

    // `val2026-retry` is restored to `base`'s CURRENT (advanced) content every round — never a
    // re-grounded candidate's content.
    expect(readFileSync(join(root, RETRY_PATH), 'utf8')).toBe(
      git(root, 'show', 'base:' + RETRY_PATH) + '\n',
    );
  });
});

describe('runApplyLoop — a retry-reverted file keeps its original reason (code review round 2, important 3)', () => {
  it(
    "the final reason preserves the first pass's own reason AND appends the retry-attempt " +
      'status, in the outcome, the history entry and the commit body alike',
    async () => {
      // Code review round 2: reverting `apply.ts`'s `${original.reason} (${retryStatusNote(r)})`
      // back to just `retryStatusNote(r)` (the round-1 bug) left every existing test passing — this
      // is the test that would have caught it. Two DIFFERENT findings, one per call, so the two
      // halves of the final reason are distinguishable rather than accidentally identical text.
      let retryPathCalls = 0;
      const judge: FileJudge = {
        kind: 'fake',
        async judge(input): Promise<FileJudgeResult> {
          if (input.context.path !== RETRY_PATH) {
            const findings = input.context.preflightFindings.filter(
              (f): f is Finding & { severity: 'hard' } => f.severity === 'hard',
            );
            return {
              findings,
              confidence: 'high',
              decision: findings.length > 0 ? 'indefensible' : 'defensible',
              summary_en: findings.length > 0 ? 'preflight hard finding' : 'clean',
              tokens: 10,
            };
          }
          retryPathCalls++;
          // Call 1: round 1's first-pass review of the pipeline's own head — this becomes
          // `RevertPlanItem.reason`, the "real, one-line reason" the file was flagged for in the
          // first place (design: "never a generic reason").
          const detail =
            retryPathCalls === 1
              ? "Prop. 2026/27:12 does not actually support this promise's claim."
              : // Call 2: the retry's own blind review of the re-grounded candidate — still bad, a
                // DIFFERENT reason than call 1's, so the final string's two halves are distinct.
                'SOU 2026:5 is still insufficient on its own after re-grounding.';
          return {
            findings: [
              {
                category: 'evidence_mismatch',
                severity: 'hard',
                designation: 'val2026-retry',
                detail,
              },
            ],
            confidence: 'high',
            decision: 'indefensible',
            summary_en: 'flagged',
            tokens: 10,
          };
        },
      };

      const root = setupRetryScenario();
      const sha = git(root, 'rev-parse', 'HEAD');
      const outcome = await runApplyLoop({
        ...loopOpts(root, sha, []),
        judge,
        retryMode: 'on',
        retryMaxCostUsd: 2,
        maxRetries: 1, // exactly one attempt, so it fails for a KNOWN reason (not budget-exhausted)
      });

      const reverted = outcome.reverted.find((r) => r.id === 'val2026-retry');
      expect(reverted).toBeDefined();
      expect(reverted!.retry_attempts).toBe(1);
      // Both halves present: the ORIGINAL first-pass reason, still verbatim and in front...
      expect(reverted!.reason).toMatch(
        /^Prop\. 2026\/27:12 does not actually support this promise's claim\./,
      );
      // ...AND the retry-attempt status appended after it, naming the attempt count and the
      // final (second) finding's own detail.
      expect(reverted!.reason).toContain('retried 1 time(s), still rejected:');
      expect(reverted!.reason).toContain(
        'SOU 2026:5 is still insufficient on its own after re-grounding.',
      );

      // Same two halves in the permanent `verdict-history.json` entry, not just the outcome JSON.
      const history = loadVerdictHistory(root, '2026-2030');
      const revertEntry = history.entries.find((e) => e.id === 'val2026-retry')!;
      expect(revertEntry.reason).toBe(reverted!.reason);

      // Same two halves in the commit body (`buildRevertCommitMessage`'s one-line-per-id bullet).
      const commitBody = git(root, 'log', '-1', '--format=%B');
      expect(commitBody).toContain(reverted!.reason);
    },
  );

  it('collapses a raw relabel judge error to a generic, stable phrase before it reaches history — never the raw message', async () => {
    // Code review round 1, important 3 (minor): a raw `err.message` (anything an SDK/network
    // failure happens to say) must never land verbatim in `verdict-history.json`. Forces
    // `./retry.ts`'s `relabel error: ${message}` path by making the relabel judge itself throw.
    const root = setupRetryScenario();
    const sha = git(root, 'rev-parse', 'HEAD');
    const calls: { path: string }[] = [];
    const throwingRelabel = {
      kind: 'fake',
      relabel: async () => {
        throw new Error(
          'ECONNRESET: a made-up transport failure, never meant to be read by a human',
        );
      },
    };

    const outcome = await runApplyLoop({
      ...loopOpts(root, sha, calls),
      relabelJudge: throwingRelabel,
      retryMode: 'on',
      retryMaxCostUsd: 2,
      maxRetries: 1,
    });

    const reverted = outcome.reverted.find((r) => r.id === 'val2026-retry');
    expect(reverted).toBeDefined();
    expect(reverted!.reason).not.toContain('ECONNRESET');
    expect(reverted!.reason).not.toContain('made-up transport failure');
    expect(reverted!.reason).toContain('re-grounding attempt failed (internal error)');

    const history = loadVerdictHistory(root, '2026-2030');
    const revertEntry = history.entries.find((e) => e.id === 'val2026-retry')!;
    expect(revertEntry.reason).not.toContain('ECONNRESET');
  });
});
