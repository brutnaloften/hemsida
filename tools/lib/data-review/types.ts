/**
 * Shared types for the automated data-PR review (epic hemsida-bss6). A `Finding` is the one
 * currency the whole epic passes around: the free preflight checks (`./checks.ts`, hemsida-bss6.1)
 * produce them, the billed judge (hemsida-bss6.2) produces more of them per promise file, the
 * report (hemsida-bss6.3) collects them into a `ReviewReport`, and the outcome policy
 * (hemsida-bss6.5, design D-7) decides merge / revert / escalate from their severities. Defined
 * once here (design D-4) so no later bead re-types the category list or the shapes.
 */
import { z } from 'zod';

/**
 * Closed set of finding categories (design D-4), covering every failure class PR #326's review
 * found plus a general escape hatch. `evidence_mismatch` and `budget_direction_contradicts` are
 * not produced by any check in `./checks.ts` (they need judgement a deterministic rule cannot
 * make); they exist so the billed judge (hemsida-bss6.2) can use the same enum.
 */
export const FINDING_CATEGORIES = [
  /** A cited `bet` whose live dokumentstatus is still `planerat` (no decision yet). */
  'planned_not_decided',
  /** The only qualifying evidence behind a promotion is one continuing budget-proposition chapter. */
  'continuing_budget_line',
  /** A budget change (e.g. a cut) runs against the promise it is cited for. */
  'budget_direction_contradicts',
  /** An `outcome` promise promoted from Riksdag documents alone, with no statistic evidence. */
  'outcome_type_rule',
  /** A Swedish-notation number is off by a factor of 1000 (e.g. "1,445 miljoner" for 1 445 MSEK). */
  'unit_error',
  /** The reasoning claims a cited document is silent on something it actually covers. */
  'false_absence_claim',
  /** Cited evidence does not actually support the promise it is attached to. */
  'evidence_mismatch',
  /** The reasoning claims the Riksdag decided something no evidence entry backs. */
  'false_decision_claim',
  /** A date relationship between evidence entries (or a placeholder date) looks wrong. */
  'date_inconsistency',
  /**
   * A `broken` verdict the decision text does not bear out: no explicit contrary act of the
   * promise's own party, or a decision before the promise was made (hemsida-fu6g). Reverts the
   * file; never retried.
   */
  'unsupported_broken',
  /** Any other violation of docs/data-model.md's verdict rules, including a verdict regression. */
  'other_rule_violation',
  /**
   * A Klart / Återstår / Motverkar line (hemsida-jpgr) the documents do not support: a `done` line
   * for something that changes nothing from where things stood when the promise was made (the
   * starting-point rule), a figure or claim the cited document does not carry, a list that
   * contradicts the reasoning. Hard: the whole file reverts, which takes the lists with it. Not
   * retryable (`./policy.ts`'s `RETRYABLE_CATEGORIES`): a retry rewrites the reasoning, which only
   * makes the lists stale.
   */
  'progress_line',
  /** A real but non-blocking issue (grammar, generous relevance, an untidy title): never reverts. */
  'minor',
] as const;
export const findingCategorySchema = z.enum(FINDING_CATEGORIES);
export type FindingCategory = z.infer<typeof findingCategorySchema>;

/**
 * `hard` makes the file indefensible without a model call (the preflight layer alone can revert
 * it). `attention` is a free check's suspicion that the billed judge must confirm or clear against
 * the full document text. `minor` never reverts a file; it is listed in the PR comment only
 * (design D-2).
 */
export const SEVERITIES = ['hard', 'attention', 'minor'] as const;
export const severitySchema = z.enum(SEVERITIES);
export type Severity = z.infer<typeof severitySchema>;

/** One concrete problem found with a promise file's content. */
export const findingSchema = z.strictObject({
  category: findingCategorySchema,
  severity: severitySchema,
  /** Human-readable explanation, in English, naming the specific evidence/text at fault. */
  detail: z.string().min(1),
  /** The evidence designation the finding is about (e.g. "Bet. 2026/27:NU7"), when there is one. */
  designation: z.string().min(1).optional(),
});
export type Finding = z.infer<typeof findingSchema>;

/**
 * JSON-schema mirror of `findingSchema`, hand-kept in sync (same pattern as
 * `tools/lib/link/judge.ts`'s `JUDGEMENT_JSON_SCHEMA`) rather than generated, so it can be embedded
 * directly as an Anthropic `Tool.InputSchema` with `strict: true`.
 */
export const FINDING_JSON_SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: FINDING_CATEGORIES },
    severity: { type: 'string', enum: SEVERITIES },
    detail: { type: 'string' },
    designation: { type: 'string' },
  },
  required: ['category', 'severity', 'detail'],
  additionalProperties: false,
} as const;

/** All findings for one changed promise file. */
export const fileReviewSchema = z.strictObject({
  /** Repo-relative path, e.g. `src/data/2026-2030/promises/<id>.json`. */
  path: z.string().min(1),
  findings: z.array(findingSchema),
});
export type FileReview = z.infer<typeof fileReviewSchema>;

/**
 * Tool input schema for the billed judge's per-file call (hemsida-bss6.2): it reports every finding
 * it has for the one promise file it was given, as `strict: true` tool input. An empty array means
 * the judge found nothing beyond what the preflight layer already flagged.
 */
export const FILE_FINDINGS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    findings: { type: 'array', items: FINDING_JSON_SCHEMA },
  },
  required: ['findings'],
  additionalProperties: false,
} as const;

/**
 * How one review round ended (design D-7). `complete` means every changed file was judged;
 * anything else means the policy step must escalate rather than revert-and-merge, even if every
 * finding seen so far looks fine.
 */
export const REVIEW_STATUSES = ['complete', 'budget_exceeded', 'incomplete', 'failed'] as const;
export const reviewStatusSchema = z.enum(REVIEW_STATUSES);
export type ReviewStatus = z.infer<typeof reviewStatusSchema>;

/**
 * Skeleton of one review round's full result: every changed promise file's findings, plus findings
 * that are about the PR as a whole (not tied to one promise file, e.g. a staging-guard violation).
 * Later beads (hemsida-bss6.3's report, hemsida-bss6.5's policy) add fields as they need them
 * (reviewed head SHA, cost, per-file judge status); this shape is deliberately minimal for now.
 */
export const reviewReportSchema = z.strictObject({
  status: reviewStatusSchema,
  files: z.array(fileReviewSchema),
  prFindings: z.array(findingSchema),
});
export type ReviewReport = z.infer<typeof reviewReportSchema>;

/**
 * Shared types for re-grounding (epic hemsida-rbfg, design R-1, R-2): the bounded RELABEL step that
 * lets the producer model re-judge, from the full document text, exactly the Riksdag documents the
 * pipeline head added to one flagged promise file, before the candidate goes through a full blind
 * re-review (hemsida-rbfg.5). Defined here, not in `./judge.ts` or `./retry-judge.ts`, so later beads
 * (`.4`'s candidate builder, `.5`'s attempt loop, `.6`'s commit) share one shape rather than each
 * re-typing it.
 */

/** A Riksdag evidence relevance a retry is allowed to end at: never `contradicts` (that is its own
 * outcome, see `RelabelResult.contradicts`) and never anything the head did not already claim. */
export type RelabelHeadRelevance = 'full' | 'partial';

/** How far along the process a document is (same three values the link judge uses, `src/schema/eval.ts`). */
export type RelabelStage = 'definitive' | 'preparatory' | 'background';

/**
 * One Riksdag evidence document the pipeline head added to the flagged promise (design R-1/R-2i: the
 * candidate set is a SUBSET of the head's own new documents — no new document is ever introduced by a
 * retry). `documentText` is whatever text the caller showed the blind reviewer for this same document
 * (`./context.ts`'s `ReviewDocument` tier-1 extract plus its full-text passages, rendered) — the
 * producer must see no less than the reviewer did, never a separately-budgeted re-extraction.
 */
export interface RelabelCandidate {
  dok_id: string;
  designation: string;
  /** Riksdag document kind, e.g. `bet`, `prop`, `dir`, `sou`. */
  kind: string;
  title: string;
  date: string;
  headRelevance: RelabelHeadRelevance;
  /** Absent when the caller has no recorded stage for this document (today: always, since `stage` is
   * not persisted on `RiksdagEvidence` — kept for a future caller that does carry one). */
  headStage?: RelabelStage;
  documentText: string;
  /** The stretches of `documentText` that are the document's own text. When set, a quote must be
   * found within one of them (`documentText` also holds lines this repo wrote: header, OBS). */
  quotable?: readonly string[];
}

/** One hard finding from an earlier pass (the first-pass judge, or an earlier retry attempt's blind
 * review), shown to the producer as a hypothesis to check against the text, never as a fact (design
 * R-2 ii). Only hard findings are ever passed in — a `minor` or `attention` finding gives the
 * producer nothing to retry against. */
export interface RelabelObjection {
  category: FindingCategory;
  detail: string;
  designation?: string;
}

/** Input to one billed RELABEL call (`./retry-judge.ts`'s `RelabelJudge`). */
export interface RelabelInput {
  promise: {
    id: string;
    title: string;
    description: string;
    type: string;
    /** The verdict on `base` (before this pipeline run touched the file), for context only — the
     * retry never reasons from the head verdict, which is exactly what is being re-grounded. */
    baseVerdict: string;
  };
  candidates: RelabelCandidate[];
  objections: RelabelObjection[];
}

/** A candidate document the post-processing step kept, at a relevance that can only be at or below
 * `headRelevance` (design R-2i). */
export interface KeptRelabelDocument {
  dok_id: string;
  relevance: RelabelHeadRelevance;
  stage?: RelabelStage;
  /** The model's own reported confidence for this document, already confirmed to be at or above the
   * relabel's own `minConfidence` (`verifyAndClamp` drops anything below it before this point).
   * Carried through rather than collapsed to a fixed value (hemsida-rbfg.4 review round 1): a
   * caller building a verdict from this result — `applyInquiry` in particular, which only counts a
   * `match` at `high` confidence — needs the real value, not a caller-chosen placeholder that could
   * systematically under- or over-count. */
  confidence: 'high' | 'medium' | 'low';
  /** English note the candidate's evidence/reasoning step can cite (not shown on the site). */
  note_en: string;
}

/** A candidate document the post-processing step dropped, and why (never silently — the report
 * always lists it, design R-6). */
export interface DroppedRelabelDocument {
  dok_id: string;
  reason: string;
}

/**
 * Deterministic result of `verifyAndClamp` (`./retry-judge.ts`): the model's raw per-document labels,
 * verified against the candidate's own text and clamped so the result can only ever be at or below
 * what the head claimed. `contradicts` is its own list (never hidden, design R-2ii) rather than folded
 * into `dropped`, since "this document works against the promise" is a different kind of fact from
 * "this document could not be kept".
 */
export interface RelabelResult {
  kept: KeptRelabelDocument[];
  dropped: DroppedRelabelDocument[];
  /** A `dok_id` in the model's output that is not one of the candidates (never in `kept`/`dropped`). */
  ignored: string[];
  /** `dok_id`s dropped specifically because their quote did not verify — either not found verbatim
   * or shorter than the minimum quote length (a subset of `dropped`'s ids, kept separately so a
   * caller can report "N quotes failed verification" on its own). */
  quote_failures: string[];
  contradicts: DroppedRelabelDocument[];
  /** A `dok_id` the model reported more than once (never in `kept`/`dropped`/`ignored`; the first
   * entry for that id is the one actually used, code review round 1 on this bead: silently skipping
   * a duplicate without reporting it anywhere hid a real model-output problem). */
  duplicates: string[];
}
