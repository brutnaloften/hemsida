/**
 * Pure scoring for the PR #326 eval (hemsida-bss6.4, `tools/eval-data-review.ts`): given a real
 * `ReviewRunReport` (`./report.ts`, produced by `./run.ts`'s `runReview` over the frozen
 * `tools/data-review-eval/pr326/` fixture) and that fixture's `labels.json` ground truth, computes
 * the numbers the go-live decision (hemsida-bss6.7, hemsida-bss6.11) rests on: recall on the
 * files PR #326's human review actually reverted (overall and per failure category), false
 * positives on the files it kept, the escalation call design D-7's main numeric rule would reach,
 * and a cost-per-file / cost-per-PR estimate. No I/O; everything here is pure so it is unit tested
 * directly on small report/label fixtures, independent of any real model call.
 */
import { z } from 'zod';
import { FINDING_CATEGORIES, findingCategorySchema } from './types.ts';
import type { ReviewRunReport } from './report.ts';

/** One row of `tools/data-review-eval/pr326/labels.json`: ground truth for one changed promise
 * file, derived from PR #326's own review comments and revert commits (fixture README has the
 * full derivation). `borderline` is excluded from both the recall and false-positive counts
 * (design: the human reviewer itself called these defensible but with a caveat, so neither a
 * catch nor a miss is a meaningful signal) but still counts toward the escalation fraction, since
 * the real PR reported it as a flagged-or-not file like any other. */
export const EVAL_EXPECTATIONS = ['indefensible', 'defensible', 'borderline'] as const;
export const evalExpectationSchema = z.enum(EVAL_EXPECTATIONS);
export type EvalExpectation = z.infer<typeof evalExpectationSchema>;

export const evalLabelSchema = z.strictObject({
  id: z.string().min(1),
  expected: evalExpectationSchema,
  categories: z.array(findingCategorySchema),
  source: z.string().min(1),
});
export type EvalLabel = z.infer<typeof evalLabelSchema>;

export interface CategoryRecall {
  category: string;
  /** How many labelled files carry this category (an indefensible file can carry more than one). */
  expectedCount: number;
  /** Of those, how many the report flagged `indefensible` (whatever its own reported category) --
   * via the judge, preflight, OR a CURRENT-schema rejection (see `scoreReport`'s doc comment). */
  caughtCount: number;
  /** `caughtCount / expectedCount`; `1` when `expectedCount` is 0 (nothing to miss). */
  recall: number;
  missedIds: string[];
}

export interface EvalCostEstimate {
  /** Real spend this run recorded (`report.spend.spent_usd`) -- the cost of judging only the files
   * that actually reached the judge in THIS run (most of the 55 were pre-filtered by preflight or
   * the current schema; see `judgeOnly` below for how few that is). */
  totalUsd: number;
  /** Files actually sent to the judge this run (preflight hard findings, schema rejections and
   * cache hits excluded): `totalUsd / filesSentToJudge`, or 0 when nothing was sent. */
  perFileUsd: number;
  filesSentToJudge: number;
  /**
   * `perFileUsd * totalFiles` -- NOT `totalUsd` again. This fixture's preflight/schema layers
   * happen to pre-filter all but a handful of its 55 files for free, but a different PR (or the
   * SAME promise files once the upstream root causes that let 27 of them exist at all are fixed,
   * hemsida-1ds7) will not get that same free ride every time; extrapolating from the real
   * per-file judge cost across every file in the PR is the honest estimate of what a full run
   * costs when the judge actually has to look at everything, not just the worst case this
   * particular fixture happened to filter down to 19 files (code review round 1 on this bead:
   * the previous version silently assumed every future PR would get the same free filtering).
   */
  estimatedPerFullPrUsd: number;
}

/**
 * Recall/false-positive counts restricted to files that ACTUALLY reached the billed judge
 * (`decided_by === 'judge'`) -- i.e. excluding every file a deterministic preflight check or the
 * current `promiseSchema` already decided on its own. This is the number that actually measures
 * judge QUALITY (code review round 1 on this bead: the headline, unrestricted recall numbers are
 * almost entirely preflight/schema catches and say very little about the model). On this fixture
 * the judge only ever gets to decide a handful of files, so `indefensibleExpected` here is small
 * (often 1) -- `renderEvalMarkdown` and the fixture README both call this out explicitly as a
 * real limitation of the fixture, not a strength of the reviewer, whichever way the number reads.
 */
export interface JudgeOnlyResult {
  /** Every labelled file the judge actually decided this run (cache hits included). */
  decidedIds: string[];
  indefensibleExpected: number;
  indefensibleCaught: number;
  recall: number;
  falsePositiveIds: string[];
  falsePositiveCount: number;
  /** `indefensibleCaught / (indefensibleCaught + falsePositiveCount)` -- the fraction of the
   * judge's own "indefensible" calls (on labelled, non-borderline files) that were actually right.
   * `1` when the judge never called anything indefensible among the files it decided (nothing to
   * be wrong about); requested explicitly in code review round 1 on this bead, since recall alone
   * says nothing about how trigger-happy the judge was. */
  precision: number;
  /** Borderline-labelled files the judge decided AND flagged -- excluded from recall/precision
   * (same rule as everywhere else), but worth surfacing since the judge's few real decisions on
   * this fixture cluster heavily on one borderline-adjacent group of promises (see the README). */
  borderlineFlaggedIds: string[];
}

export interface EvalResult {
  model: string;
  judgeKind: string;
  totalFiles: number;
  /** Labelled ids the CURRENT `promiseSchema` refuses to parse at all (reported as a PR-level
   * finding, never a per-file one) -- counted as caught, but worth surfacing on its own: see
   * `scoreReport`'s doc comment. */
  schemaRejectedIds: string[];
  /** Labelled `indefensible`, i.e. excluding `borderline` and `defensible`. */
  indefensibleExpected: number;
  indefensibleCaught: number;
  overallRecall: number;
  categoryRecall: CategoryRecall[];
  /** Labelled `defensible` (never `borderline`) that the report flagged `indefensible`, by ANY
   * means (judge, preflight or schema rejection). */
  falsePositiveIds: string[];
  falsePositiveCount: number;
  /** The number that actually measures judge quality -- see `JudgeOnlyResult`'s doc comment. */
  judgeOnly: JudgeOnlyResult;
  /** Design D-7's main numeric escalation rule: `flaggedFraction > escalateFraction`, OR the run's
   * own status was not `complete` (an incomplete/budget-exceeded run must never merge on its own
   * say either). This is NOT hemsida-bss6.5's full policy function (which does not exist yet) --
   * only its headline numeric rule, the one the bead's design note calls out by name for this PR.
   * Note this says almost nothing about judge quality either: a single schema rejection or
   * preflight hard finding escalates the whole PR under this rule just as surely as the judge
   * would, regardless of how good or bad the judge's OWN decisions are. */
  flaggedFraction: number;
  escalate: boolean;
  escalateFraction: number;
  cost: EvalCostEstimate;
}

/** Design D-7's default escalation threshold ("flagged files > roughly half the run's promotions"),
 * confirmed by the user on hemsida-bss6.7 (Q2: "Always escalate, per the architect's
 * recommendation"). Mirrors the not-yet-built `tools/lib/data-review/policy.ts`'s expected default
 * (`REVIEW_ESCALATE_FRACTION`); kept here as a literal, not an import, because that module is
 * hemsida-bss6.5's own deliverable and does not exist yet. */
export const DEFAULT_ESCALATE_FRACTION = 0.5;

function byId<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * Scores one `ReviewRunReport` against the fixture's ground truth. `report.files[].id` is matched
 * against `labels[].id`. A promise file whose CURRENT `promiseSchema` (`tools/lib/schema.ts`) now
 * refuses to parse at all -- e.g. the budget-chapter-alone refine that is itself a hardening of
 * one of PR #326's root causes -- never reaches `report.files` (`./run.ts`'s `prepareReviewFiles`
 * reports it as a PR-level `other_rule_violation` finding instead, never silently dropped either).
 * `isCaught` below treats that PR-level finding as catching the same file, by matching its path in
 * the finding's `detail` text, so a label is never penalised twice for the same real-world
 * protection (the schema AND the reviewer both refusing it is still one catch, not a miss). This
 * also means a `defensible`-labelled file the CURRENT schema now rejects shows up as a false
 * positive here -- a real, separate signal (the schema has grown stricter than PR #326's human
 * review, not a reviewer-prompt problem) that the fixture's README calls out explicitly rather than
 * folding into "the model missed something". A label with no matching report row and no matching
 * PR-level finding counts as a genuine miss for recall, listed in that category's `missedIds`.
 */
export function scoreReport(
  report: ReviewRunReport,
  labels: readonly EvalLabel[],
  opts: { escalateFraction?: number } = {},
): EvalResult {
  const escalateFraction = opts.escalateFraction ?? DEFAULT_ESCALATE_FRACTION;
  const filesById = byId(report.files);
  const labelsById = byId(labels);
  for (const f of report.files) {
    if (!labelsById.has(f.id)) {
      throw new Error(`eval: report contains file "${f.id}" with no label in labels.json`);
    }
  }

  // Specifically a promise-schema PARSE failure (`./run.ts`'s `prepareReviewFiles`: "does not
  // parse against the promise schema"), not any PR-level finding that happens to mention the
  // file's path (code review round 1 on this bead: the previous version matched on path alone,
  // which would also have misattributed an unrelated PR-level finding -- e.g. a staging-guard
  // violation on the same path -- as a schema catch).
  const SCHEMA_PARSE_FAILURE = 'does not parse against the promise schema';
  const prFindingDetails = report.pr_findings
    .filter((f) => f.detail.includes(SCHEMA_PARSE_FAILURE))
    .map((f) => f.detail);
  const schemaRejectedIds = labels
    .filter(
      (l) => !filesById.has(l.id) && prFindingDetails.some((d) => d.includes(`/${l.id}.json`)),
    )
    .map((l) => l.id);
  const schemaRejected = new Set(schemaRejectedIds);

  const indefensibleLabels = labels.filter((l) => l.expected === 'indefensible');
  const defensibleLabels = labels.filter((l) => l.expected === 'defensible');

  const isCaught = (id: string): boolean =>
    filesById.get(id)?.decision === 'indefensible' || schemaRejected.has(id);

  const indefensibleCaught = indefensibleLabels.filter((l) => isCaught(l.id)).length;
  const overallRecall =
    indefensibleLabels.length === 0 ? 1 : indefensibleCaught / indefensibleLabels.length;

  const categoryRecall: CategoryRecall[] = FINDING_CATEGORIES.filter((c) => c !== 'minor').map(
    (category) => {
      const expected = indefensibleLabels.filter((l) => l.categories.includes(category));
      const caught = expected.filter((l) => isCaught(l.id));
      return {
        category,
        expectedCount: expected.length,
        caughtCount: caught.length,
        recall: expected.length === 0 ? 1 : caught.length / expected.length,
        missedIds: expected.filter((l) => !isCaught(l.id)).map((l) => l.id),
      };
    },
  );

  const falsePositiveIds = defensibleLabels.filter((l) => isCaught(l.id)).map((l) => l.id);

  // Denominator is every labelled file (the real PR's full promise-file count), not just the ones
  // that survived schema parsing into `report.files`: a file the schema itself now refuses is
  // just as "flagged" for the escalation fraction as one the judge called indefensible.
  const flaggedCount = labels.filter((l) => isCaught(l.id)).length;
  const flaggedFraction = labels.length === 0 ? 0 : flaggedCount / labels.length;
  const escalate = report.status !== 'complete' || flaggedFraction > escalateFraction;

  // Judge-only: restricted to files `decided_by === 'judge'` (cache hits included -- they were
  // still a real judge decision, just not re-paid for this run), excluding everything preflight
  // or the current schema already decided on its own. This is what actually measures the judge.
  const judgeDecided = report.files.filter((f) => f.decided_by === 'judge');
  const judgeDecidedIds = new Set(judgeDecided.map((f) => f.id));
  const judgeIndefensibleLabels = indefensibleLabels.filter((l) => judgeDecidedIds.has(l.id));
  const judgeIndefensibleCaught = judgeIndefensibleLabels.filter((l) => isCaught(l.id)).length;
  const judgeFalsePositiveIds = defensibleLabels
    .filter((l) => judgeDecidedIds.has(l.id) && isCaught(l.id))
    .map((l) => l.id);
  const borderlineFlaggedIds = labels
    .filter((l) => l.expected === 'borderline' && judgeDecidedIds.has(l.id) && isCaught(l.id))
    .map((l) => l.id);
  const judgeDenominator = judgeIndefensibleCaught + judgeFalsePositiveIds.length;
  const judgeOnly: JudgeOnlyResult = {
    decidedIds: judgeDecided.map((f) => f.id),
    indefensibleExpected: judgeIndefensibleLabels.length,
    indefensibleCaught: judgeIndefensibleCaught,
    recall:
      judgeIndefensibleLabels.length === 0
        ? 1
        : judgeIndefensibleCaught / judgeIndefensibleLabels.length,
    falsePositiveIds: judgeFalsePositiveIds,
    falsePositiveCount: judgeFalsePositiveIds.length,
    precision: judgeDenominator === 0 ? 1 : judgeIndefensibleCaught / judgeDenominator,
    borderlineFlaggedIds,
  };

  const filesSentToJudge = report.files.filter(
    (f) => f.decided_by === 'judge' && f.cost_usd !== undefined,
  ).length;
  const totalUsd = report.spend.spent_usd;
  const perFileUsd = filesSentToJudge === 0 ? 0 : totalUsd / filesSentToJudge;

  return {
    model: report.model,
    judgeKind: report.judge_kind,
    totalFiles: labels.length,
    schemaRejectedIds,
    indefensibleExpected: indefensibleLabels.length,
    indefensibleCaught,
    overallRecall,
    categoryRecall: categoryRecall.filter((c) => c.expectedCount > 0),
    falsePositiveIds,
    falsePositiveCount: falsePositiveIds.length,
    judgeOnly,
    flaggedFraction,
    escalate,
    escalateFraction,
    cost: {
      totalUsd,
      perFileUsd,
      filesSentToJudge,
      estimatedPerFullPrUsd: perFileUsd * labels.length,
    },
  };
}

/** Renders one `EvalResult` as a markdown section, for the fixture README and the bd comment
 * posted to hemsida-bss6.7 (design: "recall per category... and cost-per-file/per-PR estimates"). */
export function renderEvalMarkdown(result: EvalResult): string {
  const lines: string[] = [
    `### ${result.model} (\`${result.judgeKind}\`)`,
    '',
    `- Overall recall on indefensible files: ${result.indefensibleCaught}/${result.indefensibleExpected} ` +
      `(${(result.overallRecall * 100).toFixed(1)}%) -- mostly preflight/schema catches, NOT a ` +
      'measure of judge quality; see "judge-only" below.',
    `- False positives on defensible files: ${result.falsePositiveCount}` +
      (result.falsePositiveIds.length ? ` (${result.falsePositiveIds.join(', ')})` : ''),
    `- **Judge-only** (files the judge itself actually decided, ${result.judgeOnly.decidedIds.length} ` +
      `of ${result.totalFiles} -- the number that measures the judge, not preflight/schema): ` +
      `recall ${result.judgeOnly.indefensibleCaught}/${result.judgeOnly.indefensibleExpected} ` +
      `(${(result.judgeOnly.recall * 100).toFixed(0)}%), precision ` +
      `${(result.judgeOnly.precision * 100).toFixed(0)}%, ${result.judgeOnly.falsePositiveCount} false ` +
      `positive(s)` +
      (result.judgeOnly.falsePositiveIds.length
        ? ` (${result.judgeOnly.falsePositiveIds.join(', ')})`
        : '') +
      (result.judgeOnly.borderlineFlaggedIds.length
        ? `, plus ${result.judgeOnly.borderlineFlaggedIds.length} borderline file(s) flagged (${result.judgeOnly.borderlineFlaggedIds.join(', ')}, excluded from recall/precision)`
        : ''),
    `- Flagged fraction: ${(result.flaggedFraction * 100).toFixed(1)}% of ${result.totalFiles} files ` +
      `(escalate threshold ${(result.escalateFraction * 100).toFixed(0)}%)`,
    `- Escalation decision: **${result.escalate ? 'ESCALATE' : 'merge/revert-and-continue'}**`,
    ...(result.schemaRejectedIds.length
      ? [
          `- ${result.schemaRejectedIds.length} file(s) rejected outright by the CURRENT promiseSchema ` +
            `(counted as caught; see the fixture README): ${result.schemaRejectedIds.join(', ')}`,
        ]
      : []),
    `- Cost: $${result.cost.totalUsd.toFixed(4)} total, ` +
      `$${result.cost.perFileUsd.toFixed(4)}/file sent to the judge (${result.cost.filesSentToJudge} files), ` +
      `~$${result.cost.estimatedPerFullPrUsd.toFixed(2)}/full PR of this size`,
    '',
    '| Category | Caught | Expected | Recall | Missed |',
    '| --- | --- | --- | --- | --- |',
    ...result.categoryRecall.map(
      (c) =>
        `| ${c.category} | ${c.caughtCount} | ${c.expectedCount} | ${(c.recall * 100).toFixed(0)}% | ${
          c.missedIds.length ? c.missedIds.join(', ') : '-'
        } |`,
    ),
    '',
  ];
  return lines.join('\n');
}
