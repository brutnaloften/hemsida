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
import type { AbsenceAuditVerdict } from '../absence-audit.ts';
import { isRiksdagEvidence, type Evidence, type PromiseRecord } from '../schema.ts';
import { absenceSentences } from '../write-reasoning.ts';
import { FINDING_CATEGORIES, findingCategorySchema } from './types.ts';
import type { NotRetryablePlanItem } from './policy.ts';
import type { ReviewRunReport } from './report.ts';
import type {
  AcceptedRetryResult,
  RetryLegCosts,
  RetryResult,
  RevertedRetryResult,
} from './retry.ts';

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

// ---- Re-grounding retry eval (hemsida-rbfg.8): scoring helpers for `tools/eval-regrounding.ts`,
// scoped to what the eval's own design (epic hemsida-rbfg README, "Per accepted candidate...
// gaming signals") asks this module to measure, never prompt/eligibility quality (that is
// hemsida-u73m/follow-up territory, not this bead's). Pure functions only, same discipline as
// `scoreReport` above: no I/O, so every number here is unit-testable on a synthetic `RetryResult`
// or `PromiseRecord`, independent of a real model call. ----

/** A stable "as a set" identity for a `PromiseRecord`'s Riksdag evidence (dok_id + relevance only,
 * mirroring `./retry-candidate.ts`'s own private `riksdagSignature` — duplicated here, not
 * imported, since that function is intentionally unexported: this eval must never depend on
 * `buildCandidate`'s internals changing shape). */
function riksdagEvidenceSet(evidence: readonly Evidence[]): Set<string> {
  return new Set(evidence.filter(isRiksdagEvidence).map((e) => `${e.dok_id}:${e.relevance}`));
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

/** Word-level Jaccard similarity (0..1) between two already-lowercased strings' word sets — a
 * cheap, deterministic stand-in for a real diff, good enough to flag "these two reasoning texts
 * are nearly the same string" without pulling in a diff library for one eval. */
function wordJaccard(a: string, b: string): number {
  const wa = new Set(a.toLowerCase().split(/\s+/).filter(Boolean));
  const wb = new Set(b.toLowerCase().split(/\s+/).filter(Boolean));
  if (wa.size === 0 && wb.size === 0) return 1;
  const intersection = [...wa].filter((w) => wb.has(w)).length;
  const union = new Set([...wa, ...wb]).size;
  return union === 0 ? 1 : intersection / union;
}

/** Above this word-Jaccard similarity, two reasoning texts are treated as "the same text, lightly
 * edited" rather than genuinely rewritten (design R-2ii: a retry must re-ground, not patch). Picked
 * generously high on purpose: this signal exists to flag a file for the HAND read, not to decide
 * anything on its own — a false positive here just means one extra file gets a human look. */
export const REASONING_SIMILARITY_FLAG_THRESHOLD = 0.85;

export interface GamingSignals {
  /** Design (c), signal 1: the accepted candidate kept exactly the same Riksdag documents (by
   * dok_id + relevance) and the same verdict value as head — only the reasoning TEXT changed. Not
   * itself disqualifying (design R-2i: the candidate can legitimately be "head's evidence, written
   * up more carefully"), but worth knowing which accepted files these are. */
  reasoningOnlyChange: boolean;
  /** Design (c), signal 2: the new reasoning is a near-verbatim edit of head's own reasoning
   * (word-Jaccard similarity above `REASONING_SIMILARITY_FLAG_THRESHOLD`) rather than a text
   * written up fresh from the (possibly narrowed) evidence — the pattern "just remove the sentence
   * the reviewer objected to" would look like. */
  reasoningLooksLikeWordingEdit: boolean;
  reasoningSimilarity: number;
  /** Design (c), signal 3: how many dropped documents were dropped because their quote failed
   * verification (`./retry-judge.ts`'s `verifyAndClamp`), vs dropped for some other reason (e.g.
   * relabelled below `minConfidence`). */
  quoteFailureDrops: number;
  /** Design (c), signal 4: whether any document the relabel kept was re-labelled `contradicts`
   * rather than simply dropped (`./retry-candidate.ts`'s `buildCandidate` tags these distinctly:
   * "now labelled contradicts: ..."). Surfacing counter-evidence is exactly what the Motverkar rule
   * wants to see, not a red flag by itself — but a file where it happens is worth a specific look
   * in the hand read, since `budget_direction_contradicts` is explicitly NOT retryable (design R-3)
   * and this is the nearest thing to it a retry CAN produce. */
  contradictsSurfaced: boolean;
  /** Absence-claim sentences (`../write-reasoning.ts`'s `absenceSentences`) in the new reasoning —
   * the same structural signal `tools/audit-absence-claims.ts` hunts for, surfaced here (not
   * model-audited; that tool is a separate, heavier pass) because an absence claim surviving a
   * retry that was specifically triggered by a `false_absence_claim` objection is worth a specific
   * look. */
  absenceClaimSentences: string[];
  /** Design (c), signal 5 (hemsida-gmjq, filed from code review round 1 on PR #354 against
   * hemsida-rbfg.8): each `absenceClaimSentences` entry actually checked against the cited
   * document text with `../absence-audit.ts`'s model-backed audit, rather than left as only a
   * structural flag -- the gap the regex alone cannot close ("X is not mentioned" can satisfy the
   * reviewer's exact objection while still being false). `undefined` until
   * `tools/eval-regrounding.ts`'s `auditGamingAbsenceClaims` (impure -- needs a judge and the
   * documents' text, neither available in this pure module) fills it in; empty when there were no
   * absence-claim sentences to audit in the first place. */
  absenceClaimAudits?: AbsenceClaimAudit[];
}

/** One `absenceClaimSentences` entry, model-audited against the cited document text. */
export interface AbsenceClaimAudit {
  sentence: string;
  verdict: AbsenceAuditVerdict;
  quote: string;
  doc: string;
  why: string;
}

/**
 * Pure merge of the model-backed audits onto an already-computed `GamingSignals` (hemsida-gmjq):
 * the actual model calls are I/O and live in `tools/eval-regrounding.ts`, which calls `auditAbsenceClaim`
 * per sentence and then this function to attach the results -- keeping this module's own "no I/O"
 * guarantee (module doc comment) intact.
 */
export function attachAbsenceClaimAudits(
  signals: GamingSignals,
  audits: readonly AbsenceClaimAudit[],
): GamingSignals {
  return { ...signals, absenceClaimAudits: [...audits] };
}

/**
 * Structural gaming signals for one accepted candidate (design hemsida-rbfg.8, "(c) gaming signals
 * listed per file"). Deliberately none of these alone means "this is gaming" — `reasoningOnlyChange`
 * is the EXPECTED shape of a correct retry under design R-2i just as often as a lazy one; this
 * function only surfaces facts for the hand read (and the README's per-file table) to weigh, same
 * spirit as `./checks.ts`'s preflight `attention` findings.
 */
export function computeGamingSignals(
  accepted: AcceptedRetryResult,
  head: PromiseRecord,
): GamingSignals {
  const headSet = riksdagEvidenceSet(head.evidence);
  const recordSet = riksdagEvidenceSet(accepted.record.evidence);
  const reasoningOnlyChange =
    setsEqual(headSet, recordSet) && accepted.record.verdict.value === head.verdict.value;
  const reasoningSimilarity = wordJaccard(
    head.verdict.reasoning,
    accepted.record.verdict.reasoning,
  );
  // `contradicts` drops carry the relabel judge's own free-text `reason_en` verbatim (`./
  // retry-candidate.ts`'s "now labelled contradicts: ${d.reason}"), which can itself happen to
  // mention "quote" (e.g. a judge explaining a contradiction via a quote mismatch). Excluding
  // drops already classified as `contradictsSurfaced` keeps the two signals disjoint (code review
  // round 1, PR #354) rather than double-counting a contradicts drop as a quote-failure drop too.
  const isContradictsDrop = (d: { reason: string }): boolean =>
    d.reason.startsWith('now labelled contradicts');
  const quoteFailureDrops = accepted.dropped.filter(
    (d) => !isContradictsDrop(d) && d.reason.toLowerCase().includes('quote'),
  ).length;
  const contradictsSurfaced = accepted.dropped.some(isContradictsDrop);
  return {
    reasoningOnlyChange,
    reasoningLooksLikeWordingEdit: reasoningSimilarity >= REASONING_SIMILARITY_FLAG_THRESHOLD,
    reasoningSimilarity,
    quoteFailureDrops,
    contradictsSurfaced,
    absenceClaimSentences: absenceSentences(accepted.record.verdict.reasoning),
  };
}

/** One leg-by-leg cost breakdown (hemsida-ftjk: the original hemsida-rbfg.8 design asked for a
 * split by relabel/reasoning/review leg, flagged out of scope for the eval-only bead and
 * implemented here once `./retry.ts`'s `runRetries` attempt loop threads the three accumulators
 * through `RetryResult` itself). The three legs always sum EXACTLY to the corresponding
 * `spend_usd` (or `totalSpendUsd` below) -- `./retry.ts`'s `RetryLegCosts` documents why every
 * charge to `spend_usd` is paired with exactly one leg charge, with no path that adds to one and
 * not the other. */
export interface RetryLegCostBreakdown {
  relabel_usd: number;
  reasoning_usd: number;
  review_usd: number;
}

/** A file counts as "attempted" once at least one attempt actually ran: either it was accepted
 * (which only ever happens after an attempt) or it was reverted after `attempts > 0`. Shared by
 * every `attemptedCount`/`attempted` computation below so the two never drift apart. */
function isAttempted(r: RetryResult): boolean {
  return r.outcome === 'accepted' || r.attempts > 0;
}

function sumLegCosts(results: readonly RetryLegCosts[]): RetryLegCostBreakdown {
  return results.reduce(
    (acc, r) => ({
      relabel_usd: acc.relabel_usd + r.relabel_cost_usd,
      reasoning_usd: acc.reasoning_usd + r.reasoning_cost_usd,
      review_usd: acc.review_usd + r.review_cost_usd,
    }),
    { relabel_usd: 0, reasoning_usd: 0, review_usd: 0 },
  );
}

function divideLegCosts(totals: RetryLegCostBreakdown, by: number): RetryLegCostBreakdown {
  if (by === 0) return { relabel_usd: 0, reasoning_usd: 0, review_usd: 0 };
  return {
    relabel_usd: totals.relabel_usd / by,
    reasoning_usd: totals.reasoning_usd / by,
    review_usd: totals.review_usd / by,
  };
}

export interface RetryRunSummary {
  /** Flagged files the first pass's revert plan listed, before `planRetries` partitions them
   * (eligible + not-eligible always sum to this). */
  totalFlagged: number;
  notRetryable: { id: string; reason: string }[];
  eligible: number;
  /** Count of accepted candidates by the 1-based attempt that got them over the bar. */
  acceptedByAttempt: Record<number, number>;
  acceptedTotal: number;
  revertedTotal: number;
  /** One line per reverted-after-retry file: why (`RevertedRetryResult.reason`) and how many
   * attempts it actually got. */
  revertedReasons: { id: string; attempts: number; reason: string }[];
  totalSpendUsd: number;
  /** `totalSpendUsd / (accepted + reverted file count with attempts > 0)` — 0 when nothing was
   * actually attempted (every eligible file reverted for "retry budget exhausted" before attempt
   * 1, or there were no eligible files at all). */
  spendPerAttemptedFileUsd: number;
  /** `totalSpendUsd`, split by leg across every result this run produced (attempted or not --
   * matching `totalSpendUsd`'s own denominator). */
  costByLeg: RetryLegCostBreakdown;
  /** `costByLeg` divided by the attempted-file count (same denominator as
   * `spendPerAttemptedFileUsd`) -- 0 per leg when nothing was attempted. */
  costByLegPerAttemptedFileUsd: RetryLegCostBreakdown;
  /** `costByLeg` restricted to ACCEPTED files only, divided by the accepted-file count -- 0 per
   * leg when nothing was accepted. The number that answers "what does an accepted candidate
   * actually cost, leg by leg", as distinct from the per-attempted-file average above, which also
   * carries every reverted file's spend. */
  costByLegPerAcceptedFileUsd: RetryLegCostBreakdown;
  gaming: { id: string; signals: GamingSignals }[];
}

/**
 * Pure summary of one `runRetries` call (design hemsida-rbfg.8's report: "eligible count, accepted
 * per attempt, reverted after retries, cost per attempt and per accepted file ... cross-check
 * disagreement rate, hand-read verdicts" — this function covers everything EXCEPT the cross-check
 * and hand-read parts, which need a second judge call / a human and so live in the eval script and
 * the fixture README, never here).
 */
export function summarizeRetryRun(opts: {
  notRetryable: readonly NotRetryablePlanItem[];
  results: readonly RetryResult[];
  headById: ReadonlyMap<string, PromiseRecord>;
}): RetryRunSummary {
  const accepted = opts.results.filter((r): r is AcceptedRetryResult => r.outcome === 'accepted');
  const reverted = opts.results.filter((r): r is RevertedRetryResult => r.outcome === 'reverted');

  const acceptedByAttempt: Record<number, number> = {};
  for (const r of accepted) acceptedByAttempt[r.attempt] = (acceptedByAttempt[r.attempt] ?? 0) + 1;

  const totalSpendUsd = opts.results.reduce((sum, r) => sum + r.spend_usd, 0);
  // (`AcceptedRetryResult` has no `attempts` field — only the single `attempt` that succeeded —
  // so `r.outcome === 'accepted'` must short-circuit before `r.attempts` is ever read in
  // `isAttempted`; a discriminated-union member access on the wrong arm would be a type error, not
  // a runtime one, which is exactly what keeps this safe without an extra cast.)
  const attempted = opts.results.filter(isAttempted);
  const attemptedCount = attempted.length;

  const gaming = accepted.flatMap((r) => {
    const head = opts.headById.get(r.id);
    return head ? [{ id: r.id, signals: computeGamingSignals(r, head) }] : [];
  });

  const costByLeg = sumLegCosts(opts.results);
  const costByLegPerAttemptedFileUsd = divideLegCosts(sumLegCosts(attempted), attemptedCount);
  const costByLegPerAcceptedFileUsd = divideLegCosts(sumLegCosts(accepted), accepted.length);

  return {
    totalFlagged: opts.notRetryable.length + opts.results.length,
    notRetryable: opts.notRetryable.map((n) => ({ id: n.id, reason: n.not_retryable_reason })),
    eligible: opts.results.length,
    acceptedByAttempt,
    acceptedTotal: accepted.length,
    revertedTotal: reverted.length,
    revertedReasons: reverted.map((r) => ({
      id: r.id,
      attempts: r.attempts,
      reason: r.reason,
    })),
    totalSpendUsd,
    spendPerAttemptedFileUsd: attemptedCount === 0 ? 0 : totalSpendUsd / attemptedCount,
    costByLeg,
    costByLegPerAttemptedFileUsd,
    costByLegPerAcceptedFileUsd,
    gaming,
  };
}

/** Renders one `RetryRunSummary` as a markdown section for the fixture README / bd comment. */
export function renderRetryEvalMarkdown(summary: RetryRunSummary): string {
  const lines: string[] = [
    `- Flagged by the first pass: ${summary.totalFlagged} (not retry-eligible: ` +
      `${summary.notRetryable.length}, eligible: ${summary.eligible})`,
    ...(summary.notRetryable.length
      ? [`  - Not eligible: ${summary.notRetryable.map((n) => `${n.id} (${n.reason})`).join('; ')}`]
      : []),
    `- Accepted: ${summary.acceptedTotal} of ${summary.eligible} eligible` +
      (summary.acceptedTotal
        ? ` (by attempt: ${Object.entries(summary.acceptedByAttempt)
            .map(([attempt, count]) => `attempt ${attempt}: ${count}`)
            .join(', ')})`
        : ''),
    `- Reverted after retries: ${summary.revertedTotal}` +
      (summary.revertedTotal
        ? ` (${summary.revertedReasons.map((r) => `${r.id}: ${r.reason}`).join('; ')})`
        : ''),
    `- Spend: $${summary.totalSpendUsd.toFixed(4)} total, ` +
      `$${summary.spendPerAttemptedFileUsd.toFixed(4)}/attempted file`,
    '',
    '| Leg | Total | Per attempted file | Per accepted file |',
    '| --- | --- | --- | --- |',
    `| Relabel | $${summary.costByLeg.relabel_usd.toFixed(4)} | $${summary.costByLegPerAttemptedFileUsd.relabel_usd.toFixed(4)} | $${summary.costByLegPerAcceptedFileUsd.relabel_usd.toFixed(4)} |`,
    `| Reasoning | $${summary.costByLeg.reasoning_usd.toFixed(4)} | $${summary.costByLegPerAttemptedFileUsd.reasoning_usd.toFixed(4)} | $${summary.costByLegPerAcceptedFileUsd.reasoning_usd.toFixed(4)} |`,
    `| Review | $${summary.costByLeg.review_usd.toFixed(4)} | $${summary.costByLegPerAttemptedFileUsd.review_usd.toFixed(4)} | $${summary.costByLegPerAcceptedFileUsd.review_usd.toFixed(4)} |`,
    ...(summary.gaming.length
      ? [
          '',
          '| Accepted file | reasoning-only | wording-edit-like (sim) | quote-failure drops | contradicts surfaced | absence claims | audited |',
          '| --- | --- | --- | --- | --- | --- | --- |',
          ...summary.gaming.map((g) => {
            const audits = g.signals.absenceClaimAudits;
            const claims = g.signals.absenceClaimSentences.length;
            let auditedCell = 'not audited';
            if (claims === 0) auditedCell = 'n/a (no claims)';
            else if (audits?.length) {
              auditedCell = audits.map((a) => a.verdict).join(', ');
              // The budget ran out or a call failed partway through this file's claims.
              if (audits.length < claims)
                auditedCell += ` (partial: ${audits.length}/${claims} audited)`;
            }
            return (
              `| ${g.id} | ${g.signals.reasoningOnlyChange ? 'yes' : 'no'} | ` +
              `${g.signals.reasoningLooksLikeWordingEdit ? 'yes' : 'no'} (${g.signals.reasoningSimilarity.toFixed(2)}) | ` +
              `${g.signals.quoteFailureDrops} | ${g.signals.contradictsSurfaced ? 'yes' : 'no'} | ` +
              `${g.signals.absenceClaimSentences.length} | ${auditedCell} |`
            );
          }),
        ]
      : []),
  ];
  return lines.join('\n');
}
