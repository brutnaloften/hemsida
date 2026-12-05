/**
 * Outcome JSON schema for the data-PR reviewer's `--apply` loop (epic hemsida-bss6, design: "Writes
 * an outcome JSON {action, final_head_sha, rounds, reverted, reasons, shadow} for the workflow" —
 * plus `pipeline_run_partial`, added for the design's own "surface (not escalate) when the PR body
 * says the pipeline run was partial" note, see below).
 * This is the handoff shape between this bead (hemsida-bss6.5, `tools/lib/data-review/apply.ts`)
 * and the CI workflow (hemsida-bss6.6, not built yet): that workflow reads this file and decides
 * whether to post a comment, label the PR, merge it or open an escalation issue — none of which
 * this tool does itself (it only ever reverts, commits and, outside `--shadow`, pushes).
 */
import { z } from 'zod';
import { reviewStatusSchema, type ReviewStatus } from './types.ts';
import { reviewTotalsSchema, type ReviewTotals } from './report.ts';

/** `merge`: the final round was clean, ready for the workflow to merge (hemsida-bss6.6's job).
 * `escalate`: some round's report tripped an escalation condition (design D-7); the workflow must
 * leave the PR open and surface it loudly, never merge. `nothing_to_do`: round 1 reviewed zero
 * promise files and found zero PR-level findings — nothing in this PR needed a data review at all
 * (e.g. a run that only touched `freshness.json`), so there is nothing for the workflow to act on
 * either way; distinct from `merge` so a later report of "how many runs did this ever actually
 * review" is not inflated by these. */
export const OUTCOME_ACTIONS = ['merge', 'escalate', 'nothing_to_do'] as const;
export const outcomeActionSchema = z.enum(OUTCOME_ACTIONS);
export type OutcomeAction = z.infer<typeof outcomeActionSchema>;

/** One reverted promise file, tagged with the round it was reverted in (design: "lists every
 * reverted id with its categories and a real one-line reason"). */
export const revertedFileSchema = z.strictObject({
  round: z.number().int().positive(),
  id: z.string().min(1),
  path: z.string().min(1),
  categories: z.array(z.string()),
  reason: z.string().min(1),
  /** The revert commit SHA this file's restore landed in (shadow mode: the throwaway local branch's
   * commit, never pushed). */
  commit_sha: z.string().min(1),
});
export type RevertedFile = z.infer<typeof revertedFileSchema>;

export const POLICY_ACTIONS = ['merge', 'revert_and_continue', 'escalate'] as const;
export const policyActionSchema = z.enum(POLICY_ACTIONS);

/** One round's review report, condensed to what the workflow needs to show progress across the
 * loop without re-deriving it from each round's full `ReviewRunReport` (design: "rounds: [...report
 * summaries]"). */
export const roundSummarySchema = z.strictObject({
  round: z.number().int().positive(),
  status: reviewStatusSchema,
  head_sha: z.string().min(1),
  totals: reviewTotalsSchema,
  policy_action: policyActionSchema,
  policy_reasons: z.array(z.string()),
});
export type RoundSummary = z.infer<typeof roundSummarySchema>;

export const outcomeSchema = z.strictObject({
  action: outcomeActionSchema,
  /** The HEAD this loop ended on: the last revert commit's SHA, or the SHA `--apply` started from
   * when nothing was ever reverted. UNDER `--shadow` (`shadow: true` below) THIS SHA IS NEVER
   * REACHABLE FROM ANY BRANCH after this run exits — the throwaway local branch that reached it is
   * deleted before returning, and nothing was ever pushed. The workflow (hemsida-bss6.6) must
   * never pass this to `git merge`/`gh pr merge --match-head-commit` when `shadow` is `true`; it
   * exists only so a shadow run's own log/outcome is self-describing. */
  final_head_sha: z.string().min(1),
  rounds: z.array(roundSummarySchema).min(1),
  reverted: z.array(revertedFileSchema),
  /** The reasons behind the FINAL round's decision (merge's own one-line summary, or every
   * escalation reason `decideOutcome` found on the round that escalated) — may include a
   * `partialPipelineRun` surfacing note (see `pipeline_run_partial` below) even on `merge`. */
  reasons: z.array(z.string()),
  /** `true` when this loop ran in shadow mode (design D-11: the default in CI until go-live):
   * every decision was computed, but no revert was ever pushed and no merge was ever implied for
   * the real PR branch. */
  shadow: z.boolean(),
  /** Whether the riksdag-incremental run that opened this PR was itself partial (budget_exceeded or
   * incomplete, but still safe to publish per hemsida-hmf2) — `policy.ts`'s
   * `isPartialPipelineRunPrBody` on the PR body given to `runApplyLoop`, or `false` when no PR body
   * was given. Design D-7: "surface (not escalate)" — this NEVER affects `action`. */
  pipeline_run_partial: z.boolean(),
});
export type Outcome = z.infer<typeof outcomeSchema>;

export type { ReviewStatus, ReviewTotals };
