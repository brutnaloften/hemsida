import { describe, expect, it } from 'vitest';
import {
  decideOutcome,
  DEFAULT_ESCALATE_FRACTION,
  isPartialPipelineRunPrBody,
  planRetries,
  RETRYABLE_CATEGORIES,
  type PlanRetriesOptions,
} from './policy.ts';
import type { FileReviewResult, ReviewRunReport } from './report.ts';
import type { Finding, FindingCategory } from './types.ts';

function finding(over: Partial<Finding> & { category: Finding['category'] }): Finding {
  return { severity: 'hard', detail: `${over.category} detail`, ...over };
}

function fileResult(over: Partial<FileReviewResult> & { id: string }): FileReviewResult {
  return {
    path: `src/data/2026-2030/promises/${over.id}.json`,
    base_verdict: 'unassessed',
    head_verdict: 'in_progress',
    decision: 'defensible',
    decided_by: 'judge',
    findings: [],
    ...over,
  };
}

function report(over: Partial<ReviewRunReport> & { files: FileReviewResult[] }): ReviewRunReport {
  const reviewed = over.files.length;
  const indefensible = over.files.filter((f) => f.decision === 'indefensible').length;
  const unjudged = over.files.filter((f) => f.decision === 'unjudged').length;
  return {
    status: 'complete',
    base_ref: 'base',
    head_sha: 'headsha',
    rules_hash: 'hash',
    template_version: 1,
    judge_kind: 'fake',
    model: 'test-model',
    pr_findings: [],
    totals: {
      changed_paths: reviewed,
      reviewed_promise_files: reviewed,
      defensible: reviewed - indefensible - unjudged,
      indefensible,
      unjudged,
    },
    spend: { spent_usd: 0 },
    ...over,
  };
}

describe('decideOutcome', () => {
  it('merges when nothing is flagged and there are no PR-level findings', () => {
    const r = report({ files: [fileResult({ id: 'a' }), fileResult({ id: 'b' })] });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('merge');
    expect(result.revert).toEqual([]);
  });

  it('escalates when review status is not complete (status != complete)', () => {
    const r = report({ status: 'incomplete', files: [fileResult({ id: 'a' })] });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/not 'complete'/);
  });

  it('escalates when status is budget_exceeded, even with nothing flagged', () => {
    const r = report({
      status: 'budget_exceeded',
      files: [fileResult({ id: 'a', decision: 'unjudged', decided_by: 'unjudged' })],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('escalate');
  });

  it('threshold boundary: exactly 0.5 flagged does not escalate on the fraction rule', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
        fileResult({ id: 'b' }),
      ],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('revert_and_continue');
  });

  it('threshold boundary: strictly above 0.5 flagged escalates', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
        fileResult({
          id: 'b',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
        fileResult({ id: 'c' }),
      ],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/67%.*above the 50%/);
  });

  it('default escalateFraction matches DEFAULT_ESCALATE_FRACTION (0.5)', () => {
    expect(DEFAULT_ESCALATE_FRACTION).toBe(0.5);
  });

  it('the empty-after-revert case escalates even when escalateFraction is raised to 1 (so the fraction rule alone would not fire)', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
      ],
    });
    const result = decideOutcome(r, { round: 1, escalateFraction: 1 });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/zero promise changes/);
  });

  it('a PR #326-shaped report (32 of 56 flagged) escalates', () => {
    const files: FileReviewResult[] = [
      ...Array.from({ length: 32 }, (_, i) =>
        fileResult({
          id: `flagged-${i}`,
          decision: 'indefensible',
          findings: [finding({ category: 'continuing_budget_line', severity: 'attention' })],
        }),
      ),
      ...Array.from({ length: 24 }, (_, i) => fileResult({ id: `ok-${i}` })),
    ];
    const r = report({ files });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/32 of 56/);
  });

  it('escalates on any PR-level finding', () => {
    const r = report({
      files: [fileResult({ id: 'a' })],
      pr_findings: [finding({ category: 'other_rule_violation', severity: 'hard' })],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/PR-level finding/);
  });

  it('escalates on a hard preflight other_rule_violation, even if it is the only flagged file', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          decided_by: 'preflight',
          findings: [
            finding({
              category: 'other_rule_violation',
              severity: 'hard',
              detail: 'moved to unfulfilled',
            }),
          ],
        }),
        fileResult({ id: 'b' }),
        fileResult({ id: 'c' }),
        fileResult({ id: 'd' }),
      ],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/hard other_rule_violation/);
    expect(result.reasons.join(' ')).toMatch(/moved to unfulfilled/);
  });

  it("reverts, never escalates, on the judge's own catch-all other_rule_violation", () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'other_rule_violation', severity: 'hard' })],
        }),
        fileResult({ id: 'b' }),
        fileResult({ id: 'c' }),
      ],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('revert_and_continue');
    expect(result.revert?.map((f) => f.id)).toEqual(['a']);
  });

  it('reverts, never escalates, a broken the strict review rejects (hemsida-fu6g)', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unsupported_broken', severity: 'hard' })],
        }),
        fileResult({ id: 'b' }),
        fileResult({ id: 'c' }),
      ],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('revert_and_continue');
    expect(result.revert?.map((f) => f.id)).toEqual(['a']);
  });

  it('does not escalate on a minor or attention other_rule_violation finding', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'other_rule_violation', severity: 'attention' })],
        }),
        fileResult({ id: 'b' }),
      ],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('revert_and_continue');
  });

  it('round > 1 escalates when a file flagged now was defensible in an earlier round (non-determinism)', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
      ],
    });
    const result = decideOutcome(r, {
      round: 2,
      previouslyDefensibleIds: new Set(['a']),
    });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/non-deterministic review: a/);
  });

  it('round > 1 escalates when a file changed on disk since the previous round', () => {
    const r = report({ files: [fileResult({ id: 'a' })] });
    const result = decideOutcome(r, {
      round: 2,
      changedSincePreviousRound: ['src/data/2026-2030/promises/outside-edit.json'],
    });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/outside-edit\.json/);
  });

  it('round 1 ignores previouslyDefensibleIds/changedSincePreviousRound (nothing to compare against yet)', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
        fileResult({ id: 'b' }),
      ],
    });
    const result = decideOutcome(r, {
      round: 1,
      previouslyDefensibleIds: new Set(['a']),
      changedSincePreviousRound: ['some/path.json'],
    });
    expect(result.action).toBe('revert_and_continue');
  });

  it('escalates when the round number exceeds maxRounds', () => {
    const r = report({ files: [fileResult({ id: 'a' })] });
    const result = decideOutcome(r, { round: 4, maxRounds: 3 });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/exceeds the max of 3 rounds/);
  });

  it('revert_and_continue lists every flagged file with its categories and a non-generic reason', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [
            finding({ category: 'unit_error', detail: 'figure is 1000x too small' }),
            finding({
              category: 'false_absence_claim',
              severity: 'attention',
              detail: 'absence claim',
            }),
          ],
        }),
        fileResult({ id: 'b' }),
        fileResult({ id: 'c' }),
      ],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('revert_and_continue');
    expect(result.revert).toEqual([
      {
        id: 'a',
        path: 'src/data/2026-2030/promises/a.json',
        categories: ['unit_error', 'false_absence_claim'],
        reason: 'figure is 1000x too small',
      },
    ]);
    for (const item of result.revert) {
      expect(item.reason).not.toBe('per review');
    }
  });

  it('falls back to the first finding of any severity when a flagged file has no hard finding', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'minor', severity: 'minor', detail: 'untidy title' })],
        }),
        fileResult({ id: 'b' }),
        fileResult({ id: 'c' }),
      ],
    });
    const result = decideOutcome(r, { round: 1 });
    expect(result.action).toBe('revert_and_continue');
    expect(result.revert[0]!.reason).toBe('untidy title');
  });

  it('surfaces a partial-pipeline-run note without changing a merge action', () => {
    const r = report({ files: [fileResult({ id: 'a' })] });
    const result = decideOutcome(r, { round: 1, partialPipelineRun: true });
    expect(result.action).toBe('merge');
    expect(result.reasons.join(' ')).toMatch(/partial.*merging a partial run is allowed/);
  });

  it('surfaces a partial-pipeline-run note without changing a revert_and_continue action', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
        fileResult({ id: 'b' }),
        fileResult({ id: 'c' }),
      ],
    });
    const result = decideOutcome(r, { round: 1, partialPipelineRun: true });
    expect(result.action).toBe('revert_and_continue');
    expect(result.reasons.join(' ')).toMatch(/merging a partial run is allowed/);
  });

  it('surfaces a partial-pipeline-run note without changing an escalate action', () => {
    const r = report({
      files: [fileResult({ id: 'a' })],
      pr_findings: [finding({ category: 'other_rule_violation', severity: 'hard' })],
    });
    const result = decideOutcome(r, { round: 1, partialPipelineRun: true });
    expect(result.action).toBe('escalate');
    expect(result.reasons.join(' ')).toMatch(/merging a partial run is allowed/);
  });

  it('does not add the partial-pipeline-run note when partialPipelineRun is false/omitted', () => {
    const r = report({ files: [fileResult({ id: 'a' })] });
    const result = decideOutcome(r, { round: 1 });
    expect(result.reasons.join(' ')).not.toMatch(/partial/);
  });
});

describe('isPartialPipelineRunPrBody', () => {
  it('matches the exact marker jobSummaryLines writes for a committed partial run', () => {
    expect(
      isPartialPipelineRunPrBody(
        'Some header\n\nThis run committed what it DID finish instead of discarding it (see the PR).',
      ),
    ).toBe(true);
  });

  it('is false for an ordinary, complete PR body', () => {
    expect(isPartialPipelineRunPrBody('## Riksdag incremental pipeline run\n\nAll clean.')).toBe(
      false,
    );
  });

  it('is false for a run that reported budget_exceeded/incomplete but committed nothing (no marker)', () => {
    expect(
      isPartialPipelineRunPrBody(
        '## Riksdag incremental pipeline: budget_exceeded\n\nNo commit was made.',
      ),
    ).toBe(false);
  });
});

describe('planRetries', () => {
  function revertItem(
    id: string,
    categories: FindingCategory[] = ['unit_error'],
    reason = `${id} reason`,
  ) {
    return { id, path: `src/data/2026-2030/promises/${id}.json`, categories, reason };
  }

  function decisionWith(revert: ReturnType<typeof revertItem>[]) {
    return { action: 'revert_and_continue' as const, reasons: [], revert };
  }

  function neverAddsSfs(): PlanRetriesOptions {
    return { headAddsSfs: () => false };
  }

  it.each(Array.from(RETRYABLE_CATEGORIES))(
    'keeps a file whose only hard finding is retryable (%s) in retry',
    (category) => {
      const r = report({
        files: [
          fileResult({
            id: 'a',
            decision: 'indefensible',
            findings: [finding({ category })],
          }),
        ],
      });
      const result = planRetries(decisionWith([revertItem('a', [category])]), r, neverAddsSfs());
      expect(result.retry.map((i) => i.id)).toEqual(['a']);
      expect(result.revertNow).toEqual([]);
    },
  );

  it.each([
    'outcome_type_rule',
    'budget_direction_contradicts',
    'other_rule_violation',
    'progress_line',
  ] as const)('reverts now when the only hard finding is non-retryable (%s)', (category) => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category })],
        }),
      ],
    });
    const result = planRetries(decisionWith([revertItem('a', [category])]), r, neverAddsSfs());
    expect(result.retry).toEqual([]);
    expect(result.revertNow).toHaveLength(1);
    expect(result.revertNow[0]!.id).toBe('a');
    expect(result.revertNow[0]!.not_retryable_reason).toMatch(/not retryable/);
    expect(result.revertNow[0]!.not_retryable_reason).toMatch(new RegExp(category));
  });

  it('reverts now when one hard finding is retryable but another on the same file is not', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [
            finding({ category: 'unit_error' }),
            finding({ category: 'outcome_type_rule' }),
          ],
        }),
      ],
    });
    const result = planRetries(
      decisionWith([revertItem('a', ['unit_error', 'outcome_type_rule'])]),
      r,
      neverAddsSfs(),
    );
    expect(result.retry).toEqual([]);
    expect(result.revertNow).toHaveLength(1);
    expect(result.revertNow[0]!.not_retryable_reason).toMatch(/outcome_type_rule/);
    expect(result.revertNow[0]!.not_retryable_reason).not.toMatch(/unit_error/);
  });

  it('reverts now when the flagged file has no hard finding at all (a low-confidence downgrade)', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [{ category: 'minor', severity: 'minor', detail: 'cosmetic' }],
        }),
      ],
    });
    const result = planRetries(decisionWith([revertItem('a', [])]), r, neverAddsSfs());
    expect(result.retry).toEqual([]);
    expect(result.revertNow[0]!.not_retryable_reason).toMatch(/no hard finding/);
  });

  it('reverts now when the file is new on head (no base_verdict)', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          base_verdict: undefined,
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
      ],
    });
    const result = planRetries(decisionWith([revertItem('a', ['unit_error'])]), r, neverAddsSfs());
    expect(result.retry).toEqual([]);
    expect(result.revertNow[0]!.not_retryable_reason).toMatch(/new on head/);
  });

  it('reverts now when head adds sfs evidence to the promise', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
      ],
    });
    const result = planRetries(decisionWith([revertItem('a', ['unit_error'])]), r, {
      headAddsSfs: (id) => id === 'a',
    });
    expect(result.retry).toEqual([]);
    expect(result.revertNow[0]!.not_retryable_reason).toMatch(/sfs/);
  });

  it('partitions decision.revert exactly: every id appears in exactly one of retry/revertNow', () => {
    const r = report({
      files: [
        fileResult({
          id: 'a',
          decision: 'indefensible',
          findings: [finding({ category: 'unit_error' })],
        }),
        fileResult({
          id: 'b',
          decision: 'indefensible',
          findings: [finding({ category: 'outcome_type_rule' })],
        }),
        fileResult({ id: 'c', base_verdict: undefined, decision: 'indefensible', findings: [] }),
      ],
    });
    const revert = [
      revertItem('a', ['unit_error']),
      revertItem('b', ['outcome_type_rule']),
      revertItem('c', []),
    ];
    const result = planRetries(decisionWith(revert), r, neverAddsSfs());
    const allIds = [...result.retry, ...result.revertNow].map((i) => i.id).sort();
    expect(allIds).toEqual(['a', 'b', 'c']);
    expect(result.retry).toEqual([revert[0]]);
    expect(result.revertNow.map((i) => i.id).sort()).toEqual(['b', 'c']);
  });

  it('returns an empty plan for an empty revert list', () => {
    const r = report({ files: [] });
    const result = planRetries(decisionWith([]), r, neverAddsSfs());
    expect(result).toEqual({ retry: [], revertNow: [] });
  });
});
