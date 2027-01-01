import { describe, expect, it } from 'vitest';
import {
  aggregateStatus,
  analysisStepIds,
  ANALYSIS_STEP,
  assertStagingGuard,
  isTermRunning,
  PROGRESS_STEP,
  resolveAnalysisMaxCostUsd,
  buildPrBody,
  buildPrTitle,
  disallowedStagingPaths,
  DEFAULT_MAX_COST_USD,
  githubOutputLines,
  interruptedOutcome,
  jobSummaryLines,
  lastEndedTerm,
  MOTIONS_STEP,
  subprocessTimeoutMs,
  DECISIONS_STEP,
  newlyIssuedLaws,
  advanceConsideredLaws,
  consideredLawsPath,
  parsePrNumberFromGhPrCreateOutput,
  promiseIdsWithNewPropPairs,
  resolveMaxCostUsd,
  resolveRetryMode,
  shouldHoldBackWatermark,
  shouldOpenPr,
  decisionTextReserveUsd,
  HEADLINES_STEP,
  type StepReport,
  windowStart,
  openPrSkipReport,
} from './riksdag-incremental.ts';

describe('staging guard', () => {
  it('accepts promise files and freshness.json', () => {
    const paths = [
      'src/data/2022-2026/promises/tido-example.json',
      'src/data/2026-2030/promises/other.json',
      'src/data/freshness.json',
    ];
    expect(disallowedStagingPaths(paths)).toEqual([]);
    expect(() => assertStagingGuard(paths)).not.toThrow();
  });

  // hemsida-hmf2: the write-reasoning straggler tracking file (review round 2) is a per-term file
  // this pipeline must also be allowed to commit.
  it('accepts a term reasoning-pending.json', () => {
    const paths = ['src/data/2022-2026/reasoning-pending.json'];
    expect(disallowedStagingPaths(paths)).toEqual([]);
    expect(() => assertStagingGuard(paths)).not.toThrow();
  });

  it('accepts a term reverse-check record', () => {
    expect(disallowedStagingPaths(['src/data/2026-2030/decisions-checked-unlinked.json'])).toEqual(
      [],
    );
  });

  // hemsida-bss6.9: admits exactly this one new path.
  it('accepts a term verdict-history.json', () => {
    const paths = ['src/data/2026-2030/verdict-history.json'];
    expect(disallowedStagingPaths(paths)).toEqual([]);
    expect(() => assertStagingGuard(paths)).not.toThrow();
  });

  // hemsida-5n3 (code review round 1 rework): the dedicated completeness marker this pipeline's
  // own hold-back-aware advance writes (tools/lib/reasoning-completeness.ts) must be stageable too,
  // or a genuine advance would trip this allow-list and abort the whole run.
  it('accepts a term reasoning-completeness.json', () => {
    const paths = ['src/data/2026-2030/reasoning-completeness.json'];
    expect(disallowedStagingPaths(paths)).toEqual([]);
    expect(() => assertStagingGuard(paths)).not.toThrow();
  });

  it('rejects a verdict-history.json path missing the term directory', () => {
    const paths = ['src/data/verdict-history.json'];
    expect(disallowedStagingPaths(paths)).toEqual(paths);
  });

  it('rejects any riksdag-candidates/ path', () => {
    const paths = ['src/data/2022-2026/riksdag-candidates/tido-example.json'];
    expect(disallowedStagingPaths(paths)).toEqual(paths);
    expect(() => assertStagingGuard(paths)).toThrow(/staging guard/);
  });

  it('rejects any tools/out/ path', () => {
    const paths = ['tools/out/runs/some-run/manifest.json'];
    expect(disallowedStagingPaths(paths)).toEqual(paths);
    expect(() => assertStagingGuard(paths)).toThrow(/staging guard/);
  });

  it('rejects link/score run output directories generally', () => {
    const paths = [
      'tools/out/link-runs/some-run/results.json',
      'tools/out/sfs-judge-runs/some-run/results.json',
      'tools/out/score-configs-generated/some-run.json',
    ];
    expect(disallowedStagingPaths(paths)).toEqual(paths);
  });

  it('rejects a mixed set even when some paths are allowed, naming the bad ones', () => {
    const paths = [
      'src/data/2022-2026/promises/tido-example.json',
      'src/data/2022-2026/riksdag-candidates/tido-example.json',
    ];
    expect(disallowedStagingPaths(paths)).toEqual([
      'src/data/2022-2026/riksdag-candidates/tido-example.json',
    ]);
    expect(() => assertStagingGuard(paths)).toThrow(/riksdag-candidates/);
  });

  it('rejects a promise file for a term that is not a bare segment (path traversal shape)', () => {
    expect(disallowedStagingPaths(['src/data/../secrets/promises/x.json'])).toEqual([
      'src/data/../secrets/promises/x.json',
    ]);
  });
});

describe('resolveMaxCostUsd', () => {
  it('prefers the dispatch input over everything else', () => {
    expect(resolveMaxCostUsd({ dispatchInput: '5', repoVar: '12' })).toBe(5);
  });

  it('falls back to the repo variable when no dispatch input was given', () => {
    expect(resolveMaxCostUsd({ dispatchInput: '', repoVar: '12' })).toBe(12);
    expect(resolveMaxCostUsd({ repoVar: '12' })).toBe(12);
  });

  it('falls back to 20 when neither is given', () => {
    expect(resolveMaxCostUsd({})).toBe(DEFAULT_MAX_COST_USD);
    expect(resolveMaxCostUsd({ dispatchInput: '', repoVar: '' })).toBe(20);
  });

  it('rejects a non-numeric dispatch input cleanly, without silently falling through', () => {
    expect(() => resolveMaxCostUsd({ dispatchInput: 'abc', repoVar: '12' })).toThrow(
      /inputs\.max_cost_usd.*not a positive number/,
    );
  });

  it('rejects a zero or negative value from any source', () => {
    expect(() => resolveMaxCostUsd({ dispatchInput: '0' })).toThrow(/not a positive number/);
    expect(() => resolveMaxCostUsd({ repoVar: '-5' })).toThrow(/vars\.JUDGE_MAX_COST_USD/);
  });

  // hemsida-bss6.6: the review workflow's own, separate cap (epic D-6) resolves through the same
  // function, with its own repo variable name reported in errors.
  describe('for the review workflow (REVIEW_MAX_COST_USD)', () => {
    it('prefers the dispatch input over the repo variable and the fallback', () => {
      expect(
        resolveMaxCostUsd({
          dispatchInput: '5',
          repoVar: '12',
          repoVarName: 'vars.REVIEW_MAX_COST_USD',
        }),
      ).toBe(5);
    });

    it('falls back to the repo variable when no dispatch input was given', () => {
      expect(resolveMaxCostUsd({ repoVar: '12', repoVarName: 'vars.REVIEW_MAX_COST_USD' })).toBe(
        12,
      );
    });

    it('falls back to the given fallback when neither is set', () => {
      expect(resolveMaxCostUsd({ repoVarName: 'vars.REVIEW_MAX_COST_USD', fallback: 10 })).toBe(10);
    });

    it('reports vars.REVIEW_MAX_COST_USD, not vars.JUDGE_MAX_COST_USD, in its error', () => {
      expect(() =>
        resolveMaxCostUsd({ repoVar: '-5', repoVarName: 'vars.REVIEW_MAX_COST_USD' }),
      ).toThrow(/vars\.REVIEW_MAX_COST_USD/);
    });
  });
});

describe('githubOutputLines (hemsida-bss6.6)', () => {
  it('writes one name=value line per entry, newline terminated', () => {
    expect(githubOutputLines({ pr_number: '123', head_sha: 'abc123' })).toBe(
      'pr_number=123\nhead_sha=abc123\n',
    );
  });

  it('is exactly one key=value line for a single entry', () => {
    expect(githubOutputLines({ foo: 'bar' })).toBe('foo=bar\n');
  });
});

describe('parsePrNumberFromGhPrCreateOutput (hemsida-bss6.6)', () => {
  it('parses the PR number out of a real gh pr create URL', () => {
    expect(
      parsePrNumberFromGhPrCreateOutput('https://github.com/brutnaloften/hemsida/pull/338'),
    ).toBe('338');
  });

  it('tolerates trailing whitespace/newlines', () => {
    expect(
      parsePrNumberFromGhPrCreateOutput('https://github.com/brutnaloften/hemsida/pull/42\n'),
    ).toBe('42');
  });

  it('returns undefined for output with no /pull/<n> shape', () => {
    expect(parsePrNumberFromGhPrCreateOutput('some unrelated output')).toBeUndefined();
    expect(parsePrNumberFromGhPrCreateOutput('')).toBeUndefined();
  });
});

describe('promiseIdsWithNewPropPairs', () => {
  const doktypOf = (dokId: string): string | undefined =>
    ({ 'prop-1': 'prop', 'bet-1': 'bet', 'prop-2': 'prop' })[dokId];

  it('keeps only proposed pairs against prop documents', () => {
    const results = [
      { promise_id: 'a', document_id: 'prop-1', proposed: true },
      { promise_id: 'a', document_id: 'bet-1', proposed: true },
      { promise_id: 'b', document_id: 'prop-2', proposed: false },
      { promise_id: 'c', document_id: 'prop-2', proposed: true },
    ];
    expect(promiseIdsWithNewPropPairs(results, doktypOf)).toEqual(['a', 'c']);
  });

  it('dedupes and sorts', () => {
    const results = [
      { promise_id: 'z', document_id: 'prop-1', proposed: true },
      { promise_id: 'z', document_id: 'prop-2', proposed: true },
      { promise_id: 'a', document_id: 'prop-1', proposed: true },
    ];
    expect(promiseIdsWithNewPropPairs(results, doktypOf)).toEqual(['a', 'z']);
  });

  it('returns [] with no proposed prop pairs', () => {
    expect(promiseIdsWithNewPropPairs([], doktypOf)).toEqual([]);
  });
});

describe('newlyIssuedLaws (hemsida-8acj)', () => {
  it('returns the store keys the ledger has not seen, sorted', () => {
    expect(newlyIssuedLaws(['sfs-3', 'sfs-1', 'sfs-2'], ['sfs-1'])).toEqual(['sfs-2', 'sfs-3']);
  });

  it('counts every law as new when the term has no ledger yet', () => {
    expect(newlyIssuedLaws(['sfs-2', 'sfs-1'], undefined)).toEqual(['sfs-1', 'sfs-2']);
  });
});

describe('advanceConsideredLaws (hemsida-8acj)', () => {
  it('adds the store keys to the ledger, deduplicated and sorted', () => {
    expect(advanceConsideredLaws(['sfs-1', 'sfs-9'], ['sfs-2', 'sfs-1'])).toEqual([
      'sfs-1',
      'sfs-2',
      'sfs-9',
    ]);
    expect(advanceConsideredLaws(undefined, ['sfs-1'])).toEqual(['sfs-1']);
  });

  it('keeps the ledger file on the staging allow-list', () => {
    expect(disallowedStagingPaths([consideredLawsPath('2026-2030')])).toEqual([]);
  });
});

describe('shouldOpenPr', () => {
  // Regression test: an earlier revision of this pipeline opened a PR only when a promise changed,
  // dropping PR #311's "or the watermark advanced" half of the gate — which would leave the scored
  // window growing forever on any run that found nothing to judge.
  it('opens a PR when a promise changed, regardless of the watermark', () => {
    expect(
      shouldOpenPr({
        promiseChanged: true,
        decisionsChanged: false,
        decisionTextsChanged: false,
        motionsChanged: false,
        checkedChanged: false,
        watermarkAdvanced: false,
      }),
    ).toBe(true);
    expect(
      shouldOpenPr({
        promiseChanged: true,
        decisionsChanged: false,
        decisionTextsChanged: false,
        motionsChanged: false,
        checkedChanged: false,
        watermarkAdvanced: true,
      }),
    ).toBe(true);
  });

  it('opens a PR when the watermark advanced, even with zero promise changes', () => {
    expect(
      shouldOpenPr({
        promiseChanged: false,
        decisionsChanged: false,
        decisionTextsChanged: false,
        motionsChanged: false,
        checkedChanged: false,
        watermarkAdvanced: true,
      }),
    ).toBe(true);
  });

  it('opens a PR when only decision files changed', () => {
    expect(
      shouldOpenPr({
        promiseChanged: false,
        decisionsChanged: true,
        decisionTextsChanged: false,
        motionsChanged: false,
        checkedChanged: false,
        watermarkAdvanced: false,
      }),
    ).toBe(true);
  });

  it('opens a PR when only the reverse-check record changed', () => {
    expect(
      shouldOpenPr({
        promiseChanged: false,
        decisionsChanged: false,
        decisionTextsChanged: false,
        motionsChanged: false,
        checkedChanged: true,
        watermarkAdvanced: false,
      }),
    ).toBe(true);
  });

  it('opens no PR when neither happened (a fetchedAt-only bump is never worth one)', () => {
    expect(
      shouldOpenPr({
        promiseChanged: false,
        decisionsChanged: false,
        decisionTextsChanged: false,
        motionsChanged: false,
        checkedChanged: false,
        watermarkAdvanced: false,
      }),
    ).toBe(false);
  });
});

describe('windowStart', () => {
  it('subtracts the ingest lookback (14 days) from the previous watermark', () => {
    expect(windowStart('2026-12-01')).toBe('2026-11-17');
  });
});

describe('buildPrTitle / buildPrBody', () => {
  it('titles the PR with the window', () => {
    expect(buildPrTitle({ windowStart: '2026-11-17', windowEnd: '2026-12-01' })).toBe(
      'feat(data): Riksdag incremental run 2026-11-17..2026-12-01',
    );
  });

  it('lists transitions, spend per step and total vs cap, and the review note', () => {
    const body = buildPrBody({
      bead: 'hemsida-4np.21.8',
      term: '2022-2026',
      windowStart: '2026-11-17',
      windowEnd: '2026-12-01',
      previousWatermark: '2026-12-01',
      documentsIngested: 7,
      linkPairsJudged: 3,
      sfsPairsJudged: 1,
      transitions: [{ id: 'tido-example', from: 'unassessed', to: 'in_progress' }],
      spend: [
        { step: 'link-pairs', cost_usd: 1.2345 },
        { step: 'judge-sfs', cost_usd: 0.5 },
      ],
      capUsd: 20,
      changedPaths: ['src/data/2022-2026/promises/tido-example.json', 'src/data/freshness.json'],
    });
    expect(body).toContain('hemsida-4np.21.8');
    expect(body).toContain('tido-example`: unassessed → in_progress');
    expect(body).toContain('link-pairs judged (promise/document): 3');
    expect(body).toContain('judge-sfs judged (promise/law): 1');
    expect(body).toContain('link-pairs: $1.2345');
    expect(body).toContain('Total: $1.7345 of a $20.00 cap');
    expect(body).toContain('riksdag-review');
    expect(body).toContain('is reviewed and, when clean, merged');
    expect(body).not.toContain('never merges itself');
  });

  it('says plainly when no promise changed', () => {
    const body = buildPrBody({
      bead: 'hemsida-4np.21.8',
      term: '2022-2026',
      windowStart: '2026-11-17',
      windowEnd: '2026-12-01',
      previousWatermark: '2026-12-01',
      documentsIngested: 0,
      linkPairsJudged: 0,
      sfsPairsJudged: 0,
      transitions: [],
      spend: [],
      capUsd: 20,
      changedPaths: ['src/data/freshness.json'],
    });
    expect(body).toContain('none (evidence-only changes; no verdict moved)');
  });
});

// Recovery (hemsida-4np.21.9): an interrupted run's job summary and its exit outcome.
describe('jobSummaryLines', () => {
  const report = (overrides: Partial<StepReport> = {}): StepReport => ({
    step: 'link-pairs',
    run_name: '2022-2026-2026-11-17-123',
    status: 'budget_exceeded',
    sent: 2,
    cached: 1,
    skipped: 0,
    total: 5,
    remaining: 3,
    cost_usd: 1.2345,
    ...overrides,
  });

  it('renders one table row per step, with its counts and cost', () => {
    const lines = jobSummaryLines([report()], 'budget_exceeded').join('\n');
    expect(lines).toContain('link-pairs');
    expect(lines).toContain('2022-2026-2026-11-17-123');
    expect(lines).toContain('budget_exceeded');
    // sent | cached | skipped | remaining | cost, in that order.
    expect(lines).toMatch(/\| 2 \| 1 \| 0 \| 3 \| \$1\.2345 \|/);
  });

  it('shows a dash for a step whose summary never filled remaining', () => {
    const lines = jobSummaryLines([report({ remaining: undefined })], 'failed').join('\n');
    expect(lines).toMatch(/\| 2 \| 1 \| 0 \| - \| \$1\.2345 \|/);
  });

  it('lists every attempted step, in order, not just the one that interrupted the run', () => {
    const lines = jobSummaryLines(
      [
        report({ step: 'link-pairs', status: 'complete', remaining: 0 }),
        report({ step: 'judge-sfs', status: 'budget_exceeded' }),
      ],
      'budget_exceeded',
    ).join('\n');
    const linkIdx = lines.indexOf('link-pairs');
    const sfsIdx = lines.indexOf('judge-sfs');
    expect(linkIdx).toBeGreaterThan(-1);
    expect(sfsIdx).toBeGreaterThan(linkIdx);
  });

  it('says plainly that nothing was committed and the next run recovers from the cache', () => {
    const lines = jobSummaryLines([report()], 'budget_exceeded').join('\n');
    expect(lines).toMatch(/No commit and no PR/);
    expect(lines).toMatch(/next run recovers from the cache/);
  });
});

describe('interruptedOutcome', () => {
  it('exits 0 with a warning annotation for budget_exceeded, not a red CI failure', () => {
    const outcome = interruptedOutcome('link-pairs', 'run-1', 'budget_exceeded');
    expect(outcome.exitCode).toBe(0);
    expect(outcome.annotation).toMatch(/^::warning::/);
    expect(outcome.annotation).toContain('link-pairs');
    expect(outcome.annotation).toContain('run-1');
    expect(outcome.annotation).toMatch(/JUDGE_MAX_COST_USD/);
  });

  it('exits 1 with an error annotation for incomplete (a transient-error run), a real CI failure', () => {
    const outcome = interruptedOutcome('judge-sfs', 'run-2', 'incomplete');
    expect(outcome.exitCode).toBe(1);
    expect(outcome.annotation).toMatch(/^::error::/);
    expect(outcome.annotation).toContain('judge-sfs');
    expect(outcome.annotation).toContain('incomplete');
  });

  it('exits 1 with an error annotation for failed', () => {
    const outcome = interruptedOutcome('write-reasoning', 'run-3', 'failed');
    expect(outcome.exitCode).toBe(1);
    expect(outcome.annotation).toMatch(/^::error::/);
  });

  // hemsida-hmf2: a run that committed partial progress despite a budget_exceeded/incomplete step
  // (never `failed` — that still fully aborts) reports a warning, not an error, and always exits 0 —
  // real, already safe-to-publish work being committed is never itself a CI failure.
  describe('committed: true (hemsida-hmf2)', () => {
    it('is still a warning (exit 0) for budget_exceeded, with wording that says it committed', () => {
      const outcome = interruptedOutcome('link-pairs', 'run-1', 'budget_exceeded', {
        committed: true,
      });
      expect(outcome.exitCode).toBe(0);
      expect(outcome.annotation).toMatch(/^::warning::/);
      expect(outcome.annotation).toContain('committed what this run DID finish');
      expect(outcome.annotation).not.toMatch(/no commit, no PR/);
    });

    it('only claims the watermark was held back for a step inside the scored window', () => {
      expect(
        interruptedOutcome('judge-sfs', 'r', 'incomplete', { committed: true }).annotation,
      ).toContain('held the freshness watermark back');
      for (const step of ['write-reasoning', 'write-progress', 'rewrite-analysis']) {
        const { annotation } = interruptedOutcome(step, 'r', 'incomplete', { committed: true });
        expect(annotation).toContain('does not hold the freshness watermark back');
        expect(annotation).not.toMatch(/never advanced|held the freshness watermark back/);
      }
      expect(
        interruptedOutcome('rewrite-analysis', 'r', 'budget_exceeded', { committed: true })
          .annotation,
      ).toContain('vars.ANALYSIS_MAX_COST_USD');
      expect(
        interruptedOutcome('write-reasoning', 'r', 'incomplete', { committed: true }).annotation,
      ).toContain('reasoning-pending.json');
    });

    it("turns incomplete into a warning (exit 0) instead of the uncommitted case's error (exit 1)", () => {
      const outcome = interruptedOutcome('judge-sfs', 'run-2', 'incomplete', { committed: true });
      expect(outcome.exitCode).toBe(0);
      expect(outcome.annotation).toMatch(/^::warning::/);
      expect(outcome.annotation).toContain('committed what this run DID finish');
    });
  });
});

describe('aggregateStatus', () => {
  const report = (overrides: Partial<StepReport> = {}): StepReport => ({
    step: 'link-pairs',
    run_name: 'run-1',
    status: 'budget_exceeded',
    sent: 1,
    cached: 0,
    skipped: 0,
    cost_usd: 0.01,
    ...overrides,
  });

  it('is budget_exceeded when every non-complete step was budget_exceeded', () => {
    expect(aggregateStatus([report(), report({ step: 'judge-sfs' })])).toBe('budget_exceeded');
  });

  it('is incomplete when any step was incomplete, even if others were only budget_exceeded', () => {
    expect(
      aggregateStatus([report(), report({ step: 'write-reasoning', status: 'incomplete' })]),
    ).toBe('incomplete');
  });
});

describe('jobSummaryLines(..., { committed: true }) (hemsida-hmf2)', () => {
  const report = (overrides: Partial<StepReport> = {}): StepReport => ({
    step: 'judge-sfs',
    run_name: 'run-1',
    status: 'budget_exceeded',
    sent: 0,
    cached: 0,
    skipped: 1,
    total: 1,
    remaining: 1,
    cost_usd: 0,
    ...overrides,
  });

  it('says the run committed what it finished, not that nothing was committed', () => {
    const lines = jobSummaryLines([report()], 'budget_exceeded', { committed: true }).join('\n');
    expect(lines).toMatch(/committed what it DID finish/);
    expect(lines).not.toMatch(/No commit and no PR/);
  });

  it('defaults to committed: false (the old wording), so existing callers are unaffected', () => {
    const lines = jobSummaryLines([report()], 'budget_exceeded').join('\n');
    expect(lines).toMatch(/No commit and no PR/);
  });

  it('says the watermark advanced when only steps outside the scored window are partial', () => {
    const lines = jobSummaryLines(
      [report({ status: 'complete' }), report({ step: 'write-progress', status: 'incomplete' })],
      'incomplete',
      { committed: true },
    ).join('\n');
    expect(lines).toMatch(/watermark advanced as usual/);
    expect(lines).not.toMatch(/held back/);
  });

  it('says the watermark was held back when a scored-window step is partial', () => {
    const lines = jobSummaryLines([report()], 'budget_exceeded', { committed: true }).join('\n');
    expect(lines).toMatch(/watermark was held back/);
  });
});

describe('buildPrBody with partialSteps (hemsida-hmf2)', () => {
  const baseInput = {
    bead: 'hemsida-hmf2',
    term: '2022-2026',
    windowStart: '2026-11-17',
    windowEnd: '2026-12-01',
    previousWatermark: '2026-12-01',
    documentsIngested: 1,
    linkPairsJudged: 1,
    sfsPairsJudged: 0,
    transitions: [{ id: 'tido-example', from: 'unassessed', to: 'in_progress' }],
    spend: [{ step: 'link-pairs', cost_usd: 0.01 }],
    capUsd: 20,
    changedPaths: ['src/data/2022-2026/promises/tido-example.json'],
  };

  it('adds no extra section when every step completed (the default [])', () => {
    const body = buildPrBody(baseInput);
    expect(body).not.toMatch(/budget_exceeded|incomplete/);
  });

  it('names the step(s) that did not fully complete and says the run recovers from the cache', () => {
    const partialSteps: StepReport[] = [
      {
        step: 'judge-sfs',
        run_name: 'run-1-sfs',
        status: 'budget_exceeded',
        sent: 0,
        cached: 0,
        skipped: 1,
        total: 1,
        remaining: 1,
        cost_usd: 0,
      },
    ];
    const body = buildPrBody({ ...baseInput, partialSteps });
    expect(body).toContain('judge-sfs');
    expect(body).toMatch(/budget_exceeded/);
    expect(body).toMatch(/committed what it DID finish/);
    expect(body).toContain('riksdag-review'); // the usual review note still follows it
  });
});

// hemsida-hmf2 (review round 2, Critical A): only link-pairs/judge-sfs ending anything but
// `complete` may hold the freshness watermark back — a write-reasoning step alone must never, since
// its placeholder is already safe to publish and has nothing to do with the scored window (and the
// reasoning-pending.json straggler mechanism keeps retrying it regardless of the watermark).
describe('shouldHoldBackWatermark', () => {
  const report = (overrides: Partial<StepReport> = {}): StepReport => ({
    step: 'link-pairs',
    run_name: 'run-1',
    status: 'complete',
    sent: 1,
    cached: 0,
    skipped: 0,
    cost_usd: 0.01,
    ...overrides,
  });

  it('is false when every step completed', () => {
    expect(
      shouldHoldBackWatermark([
        report({ step: 'link-pairs' }),
        report({ step: 'judge-sfs' }),
        report({ step: 'write-reasoning' }),
      ]),
    ).toBe(false);
  });

  it('is true when link-pairs did not complete', () => {
    expect(
      shouldHoldBackWatermark([report({ step: 'link-pairs', status: 'budget_exceeded' })]),
    ).toBe(true);
  });

  it('is true when judge-sfs did not complete', () => {
    expect(shouldHoldBackWatermark([report({ step: 'judge-sfs', status: 'incomplete' })])).toBe(
      true,
    );
  });

  it('is FALSE when only write-reasoning did not complete, even though link-pairs/judge-sfs did', () => {
    expect(
      shouldHoldBackWatermark([
        report({ step: 'link-pairs', status: 'complete' }),
        report({ step: 'judge-sfs', status: 'complete' }),
        report({ step: 'write-reasoning', status: 'incomplete' }),
      ]),
    ).toBe(false);
  });

  it('is true when BOTH a link-pairs/judge-sfs step and write-reasoning did not complete', () => {
    expect(
      shouldHoldBackWatermark([
        report({ step: 'judge-sfs', status: 'budget_exceeded' }),
        report({ step: 'write-reasoning', status: 'incomplete' }),
      ]),
    ).toBe(true);
  });

  it('is false for an empty report list', () => {
    expect(shouldHoldBackWatermark([])).toBe(false);
  });
  it('is false when only the write-analysis steps did not complete (hemsida-jpgr)', () => {
    expect(
      shouldHoldBackWatermark([
        report({ step: 'link-pairs' }),
        report({ step: PROGRESS_STEP, status: 'incomplete' }),
        report({ step: ANALYSIS_STEP, status: 'budget_exceeded' }),
      ]),
    ).toBe(false);
  });
});

describe('analysisStepIds (hemsida-jpgr)', () => {
  it('unions touched and reasoning ids, drops promises still on placeholder reasoning, sorts', () => {
    expect(analysisStepIds(['b', 'a'], ['a', 'c', 'd'], ['d'])).toEqual(['a', 'b', 'c']);
  });

  it('is empty when nothing was touched', () => {
    expect(analysisStepIds([], [], ['x'])).toEqual([]);
  });
});

describe('isTermRunning (hemsida-jpgr)', () => {
  it('runs until 1 September of the last year', () => {
    expect(isTermRunning('2026-2030', '2026-12-26')).toBe(true);
    expect(isTermRunning('2022-2026', '2026-08-31')).toBe(true);
    expect(isTermRunning('2022-2026', '2026-09-01')).toBe(false);
    expect(isTermRunning('2022-2026', '2026-12-26')).toBe(false);
  });

  it('rejects a malformed term', () => {
    expect(() => isTermRunning('2026', '2026-12-26')).toThrow(/not a term id/);
  });
});

describe('resolveAnalysisMaxCostUsd (hemsida-jpgr)', () => {
  it('prefers the dispatch input, then the repo variable, then the fallback', () => {
    expect(resolveAnalysisMaxCostUsd({ dispatchInput: '0.5', repoVar: '3' })).toBe(0.5);
    expect(resolveAnalysisMaxCostUsd({ dispatchInput: ' ', repoVar: '3' })).toBe(3);
    expect(resolveAnalysisMaxCostUsd({})).toBe(1);
  });

  it('allows 0, which turns the rewrite off', () => {
    expect(resolveAnalysisMaxCostUsd({ repoVar: '0' })).toBe(0);
  });

  it('rejects a negative or non-numeric value', () => {
    expect(() => resolveAnalysisMaxCostUsd({ repoVar: '-1' })).toThrow(/ANALYSIS_MAX_COST_USD/);
    expect(() => resolveAnalysisMaxCostUsd({ dispatchInput: 'x' })).toThrow(/analysis_max_cost/);
  });
});

describe('resolveRetryMode', () => {
  it('maps unset to shadow and passes the three modes through', () => {
    expect(resolveRetryMode(undefined)).toEqual({ mode: 'shadow' });
    expect(resolveRetryMode('')).toEqual({ mode: 'shadow' });
    for (const mode of ['off', 'shadow', 'on'] as const) {
      expect(resolveRetryMode(mode)).toEqual({ mode });
    }
  });

  it('defaults an unknown value to off, with a warning', () => {
    const r = resolveRetryMode('ON');
    expect(r.mode).toBe('off');
    expect(r.warning).toContain('"ON"');
  });
});

describe('decision files', () => {
  it('may be staged, and nothing else under a decisions directory', () => {
    expect(disallowedStagingPaths(['src/data/2022-2026/decisions/2023-24-ufou1.json'])).toEqual([]);
    const bad = [
      'src/data/2022-2026/decisions/notes.json',
      'src/data/2022-2026/decisions/x/2023-24-mju5.json',
      'src/data/2022-2026/motion-texts/2023-24-1.json',
    ];
    expect(disallowedStagingPaths(bad)).toEqual(bad);
  });

  it('finds the term that ended last', () => {
    expect(lastEndedTerm('2026-08-31')).toBe('2018-2022');
    expect(lastEndedTerm('2026-09-01')).toBe('2022-2026');
    expect(lastEndedTerm('2030-03-01')).toBe('2022-2026');
    expect(lastEndedTerm('2030-09-01')).toBe('2026-2030');
  });

  it('a failed step does not hold the watermark back', () => {
    const report: StepReport = {
      step: DECISIONS_STEP,
      run_name: 'r',
      status: 'incomplete',
      sent: 0,
      cached: 0,
      skipped: 1,
      cost_usd: 0,
    };
    expect(shouldHoldBackWatermark([report])).toBe(false);
    expect(
      interruptedOutcome(DECISIONS_STEP, 'r', 'incomplete', { committed: true }).annotation,
    ).toContain('builds the decision files again');
  });
});

describe('motion files', () => {
  it('may be staged, and nothing else under a motions directory', () => {
    expect(disallowedStagingPaths(['src/data/2022-2026/motions/2023-24-2761.json'])).toEqual([]);
    const bad = [
      'src/data/2022-2026/motions/list.json',
      'src/data/2022-2026/motions/x/2023-24-1.json',
    ];
    expect(disallowedStagingPaths(bad)).toEqual(bad);
  });

  it('opens a PR when only motion files changed', () => {
    expect(
      shouldOpenPr({
        promiseChanged: false,
        decisionsChanged: false,
        decisionTextsChanged: false,
        motionsChanged: true,
        checkedChanged: false,
        watermarkAdvanced: false,
      }),
    ).toBe(true);
  });

  it('a failed step does not hold the watermark back', () => {
    const report: StepReport = {
      step: MOTIONS_STEP,
      run_name: 'r',
      status: 'incomplete',
      sent: 0,
      cached: 0,
      skipped: 1,
      cost_usd: 0,
    };
    expect(shouldHoldBackWatermark([report])).toBe(false);
    expect(
      interruptedOutcome(MOTIONS_STEP, 'r', 'incomplete', { committed: true }).annotation,
    ).toContain('takes the motions that are missing');
  });
});

describe('subprocessTimeoutMs', () => {
  it('gives the smallest limit as a whole number of at least 1', () => {
    expect(subprocessTimeoutMs(720_000, 101_234.56)).toBe(101_234);
    expect(subprocessTimeoutMs(720_000, 4_500_000)).toBe(720_000);
    expect(subprocessTimeoutMs(720_000, -5.5)).toBe(1);
  });
});

describe('decision texts (hemsida-5l60.12)', () => {
  it('may be staged, and nothing else under a decision-texts directory', () => {
    expect(disallowedStagingPaths(['src/data/2022-2026/decision-texts/2023-24-mju5.json'])).toEqual(
      [],
    );
    const bad = ['src/data/2022-2026/decision-texts/2023-24-mju5.json.1.tmp'];
    expect(disallowedStagingPaths(bad)).toEqual(bad);
  });

  it('opens a PR on its own, and never holds the watermark back', () => {
    expect(
      shouldOpenPr({
        promiseChanged: false,
        decisionsChanged: false,
        decisionTextsChanged: true,
        motionsChanged: false,
        checkedChanged: false,
        watermarkAdvanced: false,
      }),
    ).toBe(true);
    const report: StepReport = {
      step: HEADLINES_STEP,
      run_name: 'r',
      status: 'budget_exceeded',
      sent: 0,
      cached: 0,
      skipped: 1,
      cost_usd: 0,
    };
    expect(shouldHoldBackWatermark([report])).toBe(false);
    expect(
      interruptedOutcome(HEADLINES_STEP, 'r', 'budget_exceeded', { committed: true }).annotation,
    ).toContain('ANALYSIS_MAX_COST_USD');
  });

  it('keeps part of the analysis cap for itself, never more than half', () => {
    expect(decisionTextReserveUsd(1)).toBe(0.25);
    expect(decisionTextReserveUsd(0.2)).toBe(0.1);
    expect(decisionTextReserveUsd(0)).toBe(0);
  });
});

describe('openPrSkipReport', () => {
  const now = new Date('2027-01-04T05:17:00Z');

  it('names each blocking PR and its age in whole days', () => {
    const { annotation, summary } = openPrSkipReport(
      [
        { number: 7, createdAt: '2026-12-28T05:00:00Z' },
        { number: 9, createdAt: '2027-01-03T04:00:00Z' },
      ],
      now,
    );
    expect(annotation).toMatch(/^::warning::riksdag-incremental: /);
    expect(annotation).toContain('#7 (open for 7 days), #9 (open for 1 day).');
    expect(annotation).not.toContain('\n');
    expect(summary.join('\n')).toContain('#7 (open for 7 days)');
  });

  it('leaves out an age it cannot read', () => {
    expect(openPrSkipReport([{ number: 7, createdAt: '' }], now).annotation).toMatch(/: #7\.$/);
  });
});
