import { describe, expect, it } from 'vitest';
import {
  assertStagingGuard,
  buildPrBody,
  buildPrTitle,
  disallowedStagingPaths,
  DEFAULT_MAX_COST_USD,
  interruptedOutcome,
  jobSummaryLines,
  promiseIdsWithNewPropPairs,
  resolveMaxCostUsd,
  shouldOpenPr,
  type StepReport,
  windowStart,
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

describe('shouldOpenPr', () => {
  // Regression test: an earlier revision of this pipeline opened a PR only when a promise changed,
  // dropping PR #311's "or the watermark advanced" half of the gate — which would leave the scored
  // window growing forever on any run that found nothing to judge.
  it('opens a PR when a promise changed, regardless of the watermark', () => {
    expect(shouldOpenPr({ promiseChanged: true, watermarkAdvanced: false })).toBe(true);
    expect(shouldOpenPr({ promiseChanged: true, watermarkAdvanced: true })).toBe(true);
  });

  it('opens a PR when the watermark advanced, even with zero promise changes', () => {
    expect(shouldOpenPr({ promiseChanged: false, watermarkAdvanced: true })).toBe(true);
  });

  it('opens no PR when neither happened (a fetchedAt-only bump is never worth one)', () => {
    expect(shouldOpenPr({ promiseChanged: false, watermarkAdvanced: false })).toBe(false);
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
    expect(body).toContain('code-reviewer');
    expect(body).toContain('never merges itself');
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
});
