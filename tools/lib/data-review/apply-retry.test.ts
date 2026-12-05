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

describe('runApplyLoop — retries never recur past round 1 (code review round 1, important 4)', () => {
  it(
    'a round-2 flag on the accepted candidate (simulated review non-determinism) escalates with ' +
      'ZERO additional relabel calls — the attempt loop never runs again outside round 1',
    async () => {
      // Code review round 1 (PR #350): the reviewer removed the `round === 1` guards at
      // `./apply.ts`'s two call sites and found every existing test still passed — because no
      // existing test ever drove `runApplyLoop` to a SECOND round whose OWN `decideOutcome` call
      // returned `revert_and_continue` with retry-eligible content. Investigating that gap here:
      // it cannot actually happen while `everDefensibleIds` tracks every accepted candidate's id
      // (`./apply.ts` line ~400) and `decideOutcome`'s "regressed" rule hard-escalates any later
      // flag on a tracked id (design R-4's own "escalates via the existing non-determinism rule")
      // — every round-1-flagged file is fully resolved in round 1's own commit (accepted-and-
      // tracked, or reverted byte-identical to base and so dropped from every later round's diff),
      // so nothing can reach round 2 as a FRESH, untracked `revert_and_continue` flag. That makes
      // the `round === 1` guards pure defense-in-depth today, not reachable dead code the way the
      // reviewer's own repro (just deleting the check) might suggest — this test proves the actual
      // safety net instead: forcing a non-cached round-2 re-review that flips an ACCEPTED file back
      // to indefensible (simulating real model non-determinism, not a contrived race) still
      // escalates immediately, with zero extra relabel calls, before ever reaching either guarded
      // call site. A regression in `everDefensibleIds`'s own bookkeeping — the mechanism that
      // actually keeps the guards unreachable — would show up here as a second relabel call.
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
      // Exactly one relabel call: round 1's single accepted attempt. If the `round === 1` guards
      // were removed, round 2's own `revert_and_continue`-shaped flag on `val2026-retry` would
      // reach the retry block again and call `relabel` a second time — this assertion is the one
      // that catches that mutation; `decideOutcome`'s hard escalate (asserted above) is what
      // actually prevents it architecturally, the guards are the documented belt-and-suspenders.
      expect(relabelCalls).toBe(1);
      // Round 1 made exactly one commit (the accepted candidate + the plain outcome-type revert);
      // escalate never commits anything of its own.
      const log = git(root, 'log', '--format=%H', 'base..HEAD').split('\n').filter(Boolean);
      expect(log).toHaveLength(2);
    },
  );
});
