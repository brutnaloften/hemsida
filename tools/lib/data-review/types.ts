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
  /** Any other violation of docs/data-model.md's verdict rules, including a verdict regression. */
  'other_rule_violation',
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
