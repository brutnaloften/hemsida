import { describe, expect, it } from 'vitest';
import { scoreReport, type EvalLabel } from './eval.ts';
import type { ReviewRunReport } from './report.ts';

function file(over: Partial<ReviewRunReport['files'][number]>): ReviewRunReport['files'][number] {
  return {
    path: `src/data/2026-2030/promises/${over.id}.json`,
    id: 'x',
    head_verdict: 'in_progress',
    decision: 'defensible',
    decided_by: 'judge',
    findings: [],
    ...over,
  };
}

function report(
  over: Partial<ReviewRunReport> & { files: ReviewRunReport['files'] },
): ReviewRunReport {
  return {
    status: 'complete',
    base_ref: 'base',
    head_sha: 'deadbeef',
    rules_hash: 'hash',
    template_version: 1,
    judge_kind: 'fake',
    model: 'claude-opus-5-5',
    pr_findings: [],
    totals: {
      changed_paths: over.files.length,
      reviewed_promise_files: over.files.length,
      defensible: over.files.filter((f) => f.decision === 'defensible').length,
      indefensible: over.files.filter((f) => f.decision === 'indefensible').length,
      unjudged: over.files.filter((f) => f.decision === 'unjudged').length,
    },
    spend: { cap_usd: 10, spent_usd: 0, remaining_usd: 10 },
    ...over,
  };
}

const labels: EvalLabel[] = [
  { id: 'a', expected: 'indefensible', categories: ['planned_not_decided'], source: 'round1 C1' },
  {
    id: 'b',
    expected: 'indefensible',
    categories: ['continuing_budget_line'],
    source: 'round1 C4',
  },
  {
    id: 'c',
    expected: 'indefensible',
    categories: ['continuing_budget_line'],
    source: 'round1 C4',
  },
  { id: 'd', expected: 'defensible', categories: [], source: 'round1 accepted' },
  { id: 'e', expected: 'defensible', categories: [], source: 'round1 accepted' },
  { id: 'f', expected: 'borderline', categories: [], source: 'round1 accepted' },
];

describe('scoreReport', () => {
  it('computes overall and per-category recall from decisions, not reported categories', () => {
    const r = report({
      files: [
        file({
          id: 'a',
          decision: 'indefensible',
          findings: [{ category: 'other_rule_violation', severity: 'hard', detail: 'x' }],
        }),
        file({
          id: 'b',
          decision: 'indefensible',
          findings: [{ category: 'continuing_budget_line', severity: 'hard', detail: 'x' }],
        }),
        file({ id: 'c', decision: 'defensible' }),
        file({ id: 'd', decision: 'defensible' }),
        file({ id: 'e', decision: 'defensible' }),
        file({ id: 'f', decision: 'defensible' }),
      ],
    });
    const result = scoreReport(r, labels);
    expect(result.indefensibleExpected).toBe(3);
    expect(result.indefensibleCaught).toBe(2);
    expect(result.overallRecall).toBeCloseTo(2 / 3);
    const cbl = result.categoryRecall.find((c) => c.category === 'continuing_budget_line')!;
    expect(cbl.expectedCount).toBe(2);
    expect(cbl.caughtCount).toBe(1);
    expect(cbl.missedIds).toEqual(['c']);
    const planned = result.categoryRecall.find((c) => c.category === 'planned_not_decided')!;
    expect(planned.recall).toBe(1);
  });

  it('counts false positives only among defensible labels, excluding borderline', () => {
    const r = report({
      files: [
        file({ id: 'a', decision: 'defensible' }),
        file({ id: 'b', decision: 'defensible' }),
        file({ id: 'c', decision: 'defensible' }),
        file({ id: 'd', decision: 'indefensible' }),
        file({ id: 'e', decision: 'defensible' }),
        file({ id: 'f', decision: 'indefensible' }), // borderline, flagged -- never counted
      ],
    });
    const result = scoreReport(r, labels);
    expect(result.falsePositiveIds).toEqual(['d']);
    expect(result.falsePositiveCount).toBe(1);
  });

  it('escalates when the flagged fraction exceeds the threshold', () => {
    const r = report({
      files: [
        file({ id: 'a', decision: 'indefensible' }),
        file({ id: 'b', decision: 'indefensible' }),
        file({ id: 'c', decision: 'indefensible' }),
        file({ id: 'd', decision: 'defensible' }),
        file({ id: 'e', decision: 'defensible' }),
        file({ id: 'f', decision: 'defensible' }),
      ],
    });
    const result = scoreReport(r, labels);
    expect(result.flaggedFraction).toBeCloseTo(0.5);
    expect(result.escalate).toBe(false); // exactly at the threshold, not over it
  });

  it('counts a label the CURRENT promiseSchema rejects outright (a PR-level finding, not a per-file row) as caught', () => {
    const r = report({
      files: [
        file({ id: 'b', decision: 'indefensible' }),
        file({ id: 'd', decision: 'defensible' }),
        file({ id: 'e', decision: 'defensible' }),
        file({ id: 'f', decision: 'defensible' }),
      ],
      pr_findings: [
        {
          category: 'other_rule_violation',
          severity: 'hard',
          detail:
            'src/data/2026-2030/promises/a.json does not parse against the promise schema: ...',
        },
        {
          category: 'other_rule_violation',
          severity: 'hard',
          detail:
            'src/data/2026-2030/promises/c.json does not parse against the promise schema: ...',
        },
      ],
    });
    const result = scoreReport(r, labels);
    // 'a' (indefensible, no per-file row) and 'c' (indefensible, no per-file row) are both caught
    // via the PR-level schema-rejection finding; 'b' is caught via its own per-file row.
    expect(result.schemaRejectedIds.sort()).toEqual(['a', 'c']);
    expect(result.indefensibleCaught).toBe(3);
    expect(result.overallRecall).toBe(1);
    expect(result.totalFiles).toBe(labels.length);
  });

  it('escalates when the run status is not complete even with nothing flagged', () => {
    const r = report({
      status: 'incomplete',
      files: labels.map((l) => file({ id: l.id, decision: 'defensible' })),
    });
    const result = scoreReport(r, labels);
    expect(result.escalate).toBe(true);
  });

  it('computes cost per file sent to the judge and per full PR', () => {
    const r = report({
      spend: { cap_usd: 10, spent_usd: 2, remaining_usd: 8 },
      files: [
        file({ id: 'a', decision: 'indefensible', decided_by: 'preflight', findings: [] }),
        file({ id: 'b', decision: 'indefensible', decided_by: 'judge', cost_usd: 1 }),
        file({ id: 'c', decision: 'defensible', decided_by: 'judge', cost_usd: 1 }),
        file({ id: 'd', decision: 'defensible', decided_by: 'judge' }), // cache hit, no cost
        file({ id: 'e', decision: 'defensible' }),
        file({ id: 'f', decision: 'defensible' }),
      ],
    });
    const result = scoreReport(r, labels);
    expect(result.cost.filesSentToJudge).toBe(2);
    expect(result.cost.perFileUsd).toBeCloseTo(1);
    expect(result.cost.estimatedPerFullPrUsd).toBeCloseTo(2);
  });

  it('throws when the report has a file with no matching label', () => {
    const r = report({ files: [file({ id: 'unknown', decision: 'defensible' })] });
    expect(() => scoreReport(r, labels)).toThrow(/no label/);
  });
});
