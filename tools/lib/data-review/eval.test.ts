import { describe, expect, it } from 'vitest';
import { promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
import {
  attachAbsenceClaimAudits,
  computeGamingSignals,
  renderRetryEvalMarkdown,
  scoreReport,
  summarizeRetryRun,
  type EvalLabel,
} from './eval.ts';
import type { NotRetryablePlanItem } from './policy.ts';
import type { ReviewRunReport } from './report.ts';
import type { AcceptedRetryResult, RetryResult } from './retry.ts';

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

  it('computes cost per file sent to the judge and extrapolates to a full PR (perFileUsd * totalFiles)', () => {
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
    // labels.length is 6: extrapolated full-PR cost is perFileUsd (1) * 6, NOT the $2 this run
    // actually spent on only 2 of those 6 files (code review round 1 on this bead: the previous
    // `estimatedPerFullPrUsd = totalUsd` silently assumed every future PR gets the same free
    // preflight/schema filtering this fixture happened to get).
    expect(result.cost.estimatedPerFullPrUsd).toBeCloseTo(6);
  });

  it('judgeOnly restricts recall/false-positives to files decided_by judge, excluding preflight/schema', () => {
    const r = report({
      files: [
        file({ id: 'a', decision: 'indefensible', decided_by: 'preflight' }), // schema/preflight, excluded
        file({ id: 'b', decision: 'indefensible', decided_by: 'judge' }), // judge TP
        file({ id: 'c', decision: 'defensible', decided_by: 'judge' }), // judge: correctly cleared
        file({ id: 'd', decision: 'indefensible', decided_by: 'judge' }), // judge FP
        file({ id: 'e', decision: 'defensible', decided_by: 'judge' }),
        file({ id: 'f', decision: 'indefensible', decided_by: 'judge' }), // borderline, flagged by judge
      ],
    });
    const result = scoreReport(r, labels);
    expect(result.judgeOnly.decidedIds.sort()).toEqual(['b', 'c', 'd', 'e', 'f']);
    // Only 'b' and 'c' are indefensible-labelled AND judge-decided.
    expect(result.judgeOnly.indefensibleExpected).toBe(2);
    expect(result.judgeOnly.indefensibleCaught).toBe(1);
    expect(result.judgeOnly.recall).toBeCloseTo(0.5);
    expect(result.judgeOnly.falsePositiveIds).toEqual(['d']);
    expect(result.judgeOnly.borderlineFlaggedIds).toEqual(['f']);
    // precision = TP / (TP + FP) = 1 / (1 + 1) = 0.5 -- 'd' is the only false positive counted
    // (defensible-labelled file flagged by the judge); the borderline 'f' never enters this.
    expect(result.judgeOnly.precision).toBeCloseTo(0.5);
  });

  it('throws when the report has a file with no matching label', () => {
    const r = report({ files: [file({ id: 'unknown', decision: 'defensible' })] });
    expect(() => scoreReport(r, labels)).toThrow(/no label/);
  });
});

// ---- Re-grounding retry eval (hemsida-rbfg.8) ----

function basePromise(overrides: Partial<PromiseRecord> = {}): PromiseRecord {
  return promiseSchema.parse({
    id: 'val2026-x',
    term: '2026-2030',
    title: 'Bygg fler bostäder',
    description: 'Regeringen ska bygga fler bostäder i hela landet.',
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Bostäder och samhällsbyggnad',
    evidence: [],
    verdict: { value: 'unassessed', reasoning: '', date: '2026-12-05', history: [] },
    ...overrides,
  }) as PromiseRecord;
}

function riksdagEvidence(e: {
  dok_id: string;
  relevance: 'full' | 'partial' | 'contradicts';
}): Evidence {
  return {
    kind: 'prop',
    dok_id: e.dok_id,
    designation: `Prop. ${e.dok_id}`,
    title: `Titel för ${e.dok_id}`,
    date: '2026-10-01',
    url: `https://data.riksdagen.se/dokument/${e.dok_id}.html`,
    relevance: e.relevance,
    note: null,
  } as Evidence;
}

function acceptedResult(overrides: Partial<AcceptedRetryResult> = {}): AcceptedRetryResult {
  return {
    id: 'x',
    path: 'src/data/2026-2030/promises/x.json',
    outcome: 'accepted',
    attempt: 1,
    record: basePromise(),
    review: {
      path: 'src/data/2026-2030/promises/x.json',
      id: 'x',
      head_verdict: 'in_progress',
      decision: 'defensible',
      decided_by: 'judge',
      findings: [],
      confidence: 'high',
    },
    dropped: [],
    original_findings: [],
    spend_usd: 0.1,
    relabel_cost_usd: 0.02,
    reasoning_cost_usd: 0.03,
    review_cost_usd: 0.05,
    ...overrides,
  };
}

describe('computeGamingSignals', () => {
  it('flags reasoningOnlyChange when the candidate keeps head’s exact evidence set and verdict', () => {
    const head = basePromise({
      evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })],
      verdict: {
        value: 'in_progress',
        reasoning: 'Gammal motivering.',
        date: '2026-12-05',
        history: [],
      },
    });
    const accepted = acceptedResult({
      record: basePromise({
        evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })],
        verdict: {
          value: 'in_progress',
          reasoning: 'Ny motivering, men samma bevis.',
          date: '2026-12-05',
          history: [],
        },
      }),
    });
    const signals = computeGamingSignals(accepted, head);
    expect(signals.reasoningOnlyChange).toBe(true);
    expect(signals.contradictsSurfaced).toBe(false);
    expect(signals.quoteFailureDrops).toBe(0);
  });

  it('does not flag reasoningOnlyChange once a document was dropped or the verdict moved', () => {
    const head = basePromise({
      evidence: [
        riksdagEvidence({ dok_id: 'P1', relevance: 'full' }),
        riksdagEvidence({ dok_id: 'P2', relevance: 'partial' }),
      ],
      verdict: { value: 'in_progress', reasoning: 'x', date: '2026-12-05', history: [] },
    });
    const accepted = acceptedResult({
      record: basePromise({
        evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })],
        verdict: { value: 'in_progress', reasoning: 'y', date: '2026-12-05', history: [] },
      }),
      dropped: [{ dok_id: 'P2', designation: 'Prop. P2', reason: 'quote not found verbatim' }],
    });
    const signals = computeGamingSignals(accepted, head);
    expect(signals.reasoningOnlyChange).toBe(false);
    expect(signals.quoteFailureDrops).toBe(1);
  });

  it('flags contradictsSurfaced when a dropped document was relabelled contradicts', () => {
    const head = basePromise({ evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })] });
    const accepted = acceptedResult({
      dropped: [
        { dok_id: 'P1', designation: 'Prop. P1', reason: 'now labelled contradicts: see text' },
      ],
    });
    expect(computeGamingSignals(accepted, head).contradictsSurfaced).toBe(true);
  });

  it('does not double-count a contradicts drop as a quote-failure drop even when its free-text reason mentions "quote" (code review round 1, PR #354)', () => {
    const head = basePromise({ evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })] });
    const accepted = acceptedResult({
      dropped: [
        {
          dok_id: 'P1',
          designation: 'Prop. P1',
          reason: 'now labelled contradicts: the quote does not support this reading',
        },
      ],
    });
    const signals = computeGamingSignals(accepted, head);
    expect(signals.contradictsSurfaced).toBe(true);
    expect(signals.quoteFailureDrops).toBe(0);
  });

  it('flags a near-verbatim reasoning edit as reasoningLooksLikeWordingEdit', () => {
    const longReasoning =
      'Regeringen har genomfört flera konkreta åtgärder enligt utredningens förslag under perioden.';
    const head = basePromise({
      evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })],
      verdict: { value: 'in_progress', reasoning: longReasoning, date: '2026-12-05', history: [] },
    });
    const accepted = acceptedResult({
      record: basePromise({
        evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })],
        verdict: {
          value: 'in_progress',
          // Same sentence with the objected clause removed -- a high word-overlap edit.
          reasoning:
            'Regeringen har genomfört flera åtgärder enligt utredningens förslag under perioden.',
          date: '2026-12-05',
          history: [],
        },
      }),
    });
    const signals = computeGamingSignals(accepted, head);
    expect(signals.reasoningLooksLikeWordingEdit).toBe(true);
    expect(signals.reasoningSimilarity).toBeGreaterThan(0.85);
  });

  it('surfaces absence-claim sentences left in the new reasoning', () => {
    const head = basePromise();
    const accepted = acceptedResult({
      record: basePromise({
        evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })],
        verdict: {
          value: 'in_progress',
          reasoning:
            'Förslaget nämns inte i det nya betänkandet, men regeringen har agerat på andra sätt.',
          date: '2026-12-05',
          history: [],
        },
      }),
    });
    expect(computeGamingSignals(accepted, head).absenceClaimSentences.length).toBeGreaterThan(0);
  });

  it('leaves absenceClaimAudits unset (structural flag only, not yet model-audited)', () => {
    const head = basePromise();
    const accepted = acceptedResult({
      record: basePromise({
        evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })],
        verdict: {
          value: 'in_progress',
          reasoning: 'Förslaget nämns inte i det nya betänkandet.',
          date: '2026-12-05',
          history: [],
        },
      }),
    });
    expect(computeGamingSignals(accepted, head).absenceClaimAudits).toBeUndefined();
  });
});

describe('attachAbsenceClaimAudits', () => {
  it('pure-merges the model-backed audits onto an already-computed GamingSignals', () => {
    const head = basePromise();
    const accepted = acceptedResult({
      record: basePromise({
        evidence: [riksdagEvidence({ dok_id: 'P1', relevance: 'full' })],
        verdict: {
          value: 'in_progress',
          reasoning: 'Förslaget nämns inte i det nya betänkandet.',
          date: '2026-12-05',
          history: [],
        },
      }),
    });
    const signals = computeGamingSignals(accepted, head);
    const audits = [
      {
        sentence: signals.absenceClaimSentences[0]!,
        verdict: 'false' as const,
        quote: 'q',
        doc: 'd',
        why: 'w',
      },
    ];
    const merged = attachAbsenceClaimAudits(signals, audits);
    expect(merged.absenceClaimAudits).toEqual(audits);
    // Every other field is untouched.
    expect(merged.reasoningOnlyChange).toBe(signals.reasoningOnlyChange);
    expect(merged.absenceClaimSentences).toEqual(signals.absenceClaimSentences);
    // The original object is not mutated.
    expect(signals.absenceClaimAudits).toBeUndefined();
  });
});

describe('summarizeRetryRun', () => {
  const notRetryable: NotRetryablePlanItem[] = [
    {
      id: 'skip-1',
      path: 'src/data/2026-2030/promises/skip-1.json',
      categories: ['outcome_type_rule'],
      reason: 'outcome rule',
      not_retryable_reason: 'hard finding category not retryable: outcome_type_rule',
    },
  ];

  it('partitions eligible vs not-retryable and tallies accepted-by-attempt', () => {
    const headA = basePromise({ id: 'a' });
    const headB = basePromise({ id: 'b' });
    const results: RetryResult[] = [
      acceptedResult({
        id: 'a',
        attempt: 1,
        spend_usd: 0.2,
        relabel_cost_usd: 0.05,
        reasoning_cost_usd: 0.07,
        review_cost_usd: 0.08,
      }),
      acceptedResult({
        id: 'b',
        attempt: 2,
        spend_usd: 0.3,
        relabel_cost_usd: 0.1,
        reasoning_cost_usd: 0.1,
        review_cost_usd: 0.1,
      }),
      {
        id: 'c',
        path: 'src/data/2026-2030/promises/c.json',
        outcome: 'reverted',
        attempts: 2,
        reason: 'still indefensible after 2 attempts',
        original_findings: [],
        spend_usd: 0.25,
        relabel_cost_usd: 0.1,
        reasoning_cost_usd: 0.1,
        review_cost_usd: 0.05,
      },
    ];
    const summary = summarizeRetryRun({
      notRetryable,
      results,
      headById: new Map([
        ['a', headA],
        ['b', headB],
      ]),
    });
    expect(summary.totalFlagged).toBe(4);
    expect(summary.eligible).toBe(3);
    expect(summary.notRetryable).toEqual([
      { id: 'skip-1', reason: 'hard finding category not retryable: outcome_type_rule' },
    ]);
    expect(summary.acceptedByAttempt).toEqual({ 1: 1, 2: 1 });
    expect(summary.acceptedTotal).toBe(2);
    expect(summary.revertedTotal).toBe(1);
    expect(summary.revertedReasons).toEqual([
      { id: 'c', attempts: 2, reason: 'still indefensible after 2 attempts' },
    ]);
    expect(summary.totalSpendUsd).toBeCloseTo(0.75);
    expect(summary.spendPerAttemptedFileUsd).toBeCloseTo(0.25);
    expect(summary.gaming.map((g) => g.id).sort()).toEqual(['a', 'b']);

    // The "audited" column: nothing to audit, not audited, and audited only partway.
    const [first, second] = summary.gaming;
    const signals = { ...first!.signals, absenceClaimSentences: ['x saknas', 'y saknas'] };
    const audit = { sentence: 'x saknas', verdict: 'true', quote: '', doc: '', why: '' } as const;
    const markdown = renderRetryEvalMarkdown({
      ...summary,
      gaming: [
        { id: 'none', signals: { ...second!.signals, absenceClaimSentences: [] } },
        { id: 'unaudited', signals },
        { id: 'partly', signals: attachAbsenceClaimAudits(signals, [audit]) },
      ],
    });
    expect(markdown).toMatch(/\| none \|.*\| n\/a \(no claims\) \|/);
    expect(markdown).toMatch(/\| unaudited \|.*\| not audited \|/);
    expect(markdown).toMatch(/\| partly \|.*\| true \(partial: 1\/2 audited\) \|/);

    // Per-leg breakdown (hemsida-ftjk): totals across all 3 results, then averaged over the 3
    // attempted files and separately over the 2 accepted ones.
    expect(summary.costByLeg.relabel_usd).toBeCloseTo(0.25); // 0.05 + 0.1 + 0.1
    expect(summary.costByLeg.reasoning_usd).toBeCloseTo(0.27); // 0.07 + 0.1 + 0.1
    expect(summary.costByLeg.review_usd).toBeCloseTo(0.23); // 0.08 + 0.1 + 0.05
    expect(summary.costByLegPerAttemptedFileUsd.relabel_usd).toBeCloseTo(0.25 / 3);
    expect(summary.costByLegPerAttemptedFileUsd.reasoning_usd).toBeCloseTo(0.27 / 3);
    expect(summary.costByLegPerAttemptedFileUsd.review_usd).toBeCloseTo(0.23 / 3);
    expect(summary.costByLegPerAcceptedFileUsd.relabel_usd).toBeCloseTo(0.15 / 2); // 0.05 + 0.1
    expect(summary.costByLegPerAcceptedFileUsd.reasoning_usd).toBeCloseTo(0.17 / 2); // 0.07 + 0.1
    expect(summary.costByLegPerAcceptedFileUsd.review_usd).toBeCloseTo(0.18 / 2); // 0.08 + 0.1
  });

  it('never divides by zero when nothing was eligible', () => {
    const summary = summarizeRetryRun({ notRetryable: [], results: [], headById: new Map() });
    expect(summary.eligible).toBe(0);
    expect(summary.spendPerAttemptedFileUsd).toBe(0);
    expect(summary.costByLeg).toEqual({ relabel_usd: 0, reasoning_usd: 0, review_usd: 0 });
    expect(summary.costByLegPerAttemptedFileUsd).toEqual({
      relabel_usd: 0,
      reasoning_usd: 0,
      review_usd: 0,
    });
    expect(summary.costByLegPerAcceptedFileUsd).toEqual({
      relabel_usd: 0,
      reasoning_usd: 0,
      review_usd: 0,
    });
  });
});

describe('renderRetryEvalMarkdown', () => {
  it('renders the per-leg cost breakdown table', () => {
    const summary = summarizeRetryRun({
      notRetryable: [],
      results: [
        acceptedResult({
          id: 'a',
          attempt: 1,
          spend_usd: 0.2,
          relabel_cost_usd: 0.05,
          reasoning_cost_usd: 0.07,
          review_cost_usd: 0.08,
        }),
      ],
      headById: new Map([['a', basePromise({ id: 'a' })]]),
    });
    const markdown = renderRetryEvalMarkdown(summary);
    expect(markdown).toContain('| Leg | Total | Per attempted file | Per accepted file |');
    expect(markdown).toContain('| Relabel | $0.0500 | $0.0500 | $0.0500 |');
    expect(markdown).toContain('| Reasoning | $0.0700 | $0.0700 | $0.0700 |');
    expect(markdown).toContain('| Review | $0.0800 | $0.0800 | $0.0800 |');
  });
});
