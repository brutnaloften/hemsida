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
 * promise files, changed no decision or motion file and found zero PR-level findings — nothing in this PR needed a data review at all
 * (e.g. a run that only touched `freshness.json`), so there is nothing for the workflow to act on
 * either way; distinct from `merge` so a later report of "how many runs did this ever actually
 * review" is not inflated by these. */
export const OUTCOME_ACTIONS = ['merge', 'escalate', 'nothing_to_do'] as const;
export const outcomeActionSchema = z.enum(OUTCOME_ACTIONS);
export type OutcomeAction = z.infer<typeof outcomeActionSchema>;

/** Re-grounding rollout mode (epic hemsida-rbfg, design R-7): `off` never attempts a retry; `shadow`
 * runs the attempt loop and bills it against the retry ledger, but the commit stays a pure revert of
 * everything flagged (exactly as `off`); `on` commits an accepted candidate instead of reverting it.
 * The CLI's own `--retry-mode` default is `off`; the CI workflow (hemsida-rbfg.7) resolves and passes
 * the value (unset `DATA_REVIEW_RETRY` means `shadow` there, not here). */
export const RETRY_MODES = ['off', 'shadow', 'on'] as const;
export const retryModeSchema = z.enum(RETRY_MODES);
export type RetryMode = z.infer<typeof retryModeSchema>;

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
  /** How many re-grounding attempts this file went through before reverting, when it was
   * retry-eligible (design R-6b); absent for a file that was never retry-eligible (`--retry-mode
   * off`, or `planRetries` sent it straight to `revertNow`). */
  retry_attempts: z.number().int().nonnegative().optional(),
});
export type RevertedFile = z.infer<typeof revertedFileSchema>;

/** One retry-eligible flagged file's re-grounding outcome (design R-6d: "Outcome JSON and PR comment
 * get a 'retried' section"). `applied` is `false` under `--retry-mode shadow` (computed, never
 * committed) and for an `outcome: 'reverted'` entry (nothing to apply either way); it is `true` only
 * for an `outcome: 'accepted'` entry under `--retry-mode on`, which is what the commit actually wrote. */
export const retriedFileSchema = z.strictObject({
  id: z.string().min(1),
  path: z.string().min(1),
  outcome: z.enum(['accepted', 'reverted']),
  attempts: z.number().int().nonnegative(),
  original_categories: z.array(z.string()),
  /** Designation of every document the accepted candidate dropped relative to head. Always `[]`
   * for a `reverted` entry: `./retry.ts`'s `RevertedRetryResult` never carries the last attempt's
   * own candidate (there is nothing accepted to report a drop list FOR), so there is nothing to
   * surface here even when an attempt got as far as building one. Code review round 1 (PR #350,
   * minor a): this used to claim otherwise; fixed the doc rather than the behaviour, since
   * threading the last failed attempt's own drops through would need `RevertedRetryResult` to
   * carry its candidate too, which nothing else needs. */
  dropped: z.array(z.string()),
  spend_usd: z.number().nonnegative(),
  applied: z.boolean(),
  /** Why this retry ended the way it did (`./retry.ts`'s `RetryResult.reason`/the pre-attempt
   * `'retry budget exhausted'` short-circuit for an `outcome: 'reverted'` entry), sanitized the
   * same way `./apply.ts`'s `sanitizeRetryStatus` keeps raw internal-error text out of
   * `verdict-history.json` — so a shadow-mode PR comment can say WHY a would-be re-grounding
   * failed, not just that it did (code review round 1, minor b). Absent for an `accepted` entry
   * (there is nothing to explain; the commit message/history entry already say what was dropped). */
  reason: z.string().min(1).optional(),
  /** The blind review's own summary of the accepted candidate (epic design). Absent for a
   * `reverted` entry. */
  review_summary: z.string().min(1).optional(),
});
export type RetriedFile = z.infer<typeof retriedFileSchema>;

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
  /** Re-grounding rollout mode this run used (design R-7). `off` is both the CLI's own default and
   * what every pre-hemsida-rbfg.6 outcome implicitly was — AC1: "`--retry-mode off` ... gains only
   * `retry_mode: 'off'` with empty `retried`." */
  retry_mode: retryModeSchema,
  /** Every retry-eligible flagged file's re-grounding outcome (design R-6d), empty when
   * `retry_mode` is `'off'` or round 1 was never `revert_and_continue` (escalate/merge: zero retry
   * calls, design R-2v). */
  retried: z.array(retriedFileSchema),
  /** The separate retry ledger's summary (design R-5), present only once an attempt loop actually
   * ran (i.e. `retry_mode !== 'off'` and round 1 had at least one retry-eligible file) — omitted
   * under `retry_mode: 'off'` so AC1's "gains only retry_mode/retried" holds literally. */
  retry_spend: z
    .strictObject({ cap_usd: z.number().nonnegative(), spent_usd: z.number().nonnegative() })
    .optional(),
});
export type Outcome = z.infer<typeof outcomeSchema>;

export type { ReviewStatus, ReviewTotals };

/**
 * The one PR comment the review workflow posts per run (hemsida-bss6.6, design: "post exactly one
 * PR comment per run ... head SHA, rounds, reverted ids with reasons, accepted ids, minors, spend,
 * JSON block"). Built from this `Outcome` alone — the `--apply` loop's own condensed per-round
 * summaries, not a full `ReviewRunReport` (that per-file detail, including spend, is on
 * `renderReviewMarkdown` in `./report.ts`, which only the non-`--apply` report mode writes) — so
 * "accepted ids"/"minors" are reported at the round-totals level (how many were defensible/
 * unjudged this round), not as a per-file list. Pure and unit tested, no I/O.
 */
export function renderOutcomeMarkdown(outcome: Outcome): string {
  const lastRound = outcome.rounds[outcome.rounds.length - 1]!;
  const header =
    outcome.action === 'merge'
      ? outcome.shadow
        ? 'DATA REVIEW: WOULD MERGE (shadow — not merged)'
        : 'DATA REVIEW: MERGE'
      : outcome.action === 'nothing_to_do'
        ? 'DATA REVIEW: NOTHING TO DO'
        : outcome.shadow
          ? 'DATA REVIEW: WOULD ESCALATE (shadow)'
          : 'DATA REVIEW: ESCALATE';

  const lines: string[] = [`## ${header}`, '', `Final head: \`${outcome.final_head_sha}\``];
  if (outcome.shadow) {
    lines.push(
      '_Shadow mode: every decision below was computed on a throwaway branch — nothing was ' +
        'pushed or merged on the real PR branch._',
    );
  }
  lines.push('');

  lines.push(`**Rounds (${outcome.rounds.length}):**`);
  for (const r of outcome.rounds) {
    lines.push(
      `- Round ${r.round} (\`${r.head_sha}\`, ${r.status}): ${r.totals.reviewed_promise_files} ` +
        `reviewed, ${r.totals.defensible} accepted, ${r.totals.indefensible} flagged, ` +
        `${r.totals.unjudged} unjudged -> **${r.policy_action}**` +
        (r.policy_reasons.length > 0 ? ` (${r.policy_reasons.join('; ')})` : ''),
    );
  }
  lines.push('');

  if (outcome.reverted.length > 0) {
    lines.push(`**Reverted (${outcome.reverted.length}):**`);
    for (const f of outcome.reverted) {
      lines.push(
        `- round ${f.round}, \`${f.id}\` (${f.path}) — ${f.categories.join(', ')}: ${f.reason}`,
      );
    }
  } else {
    lines.push('**Reverted:** none.');
  }
  lines.push('');

  // Re-grounding (epic hemsida-rbfg, design R-6d): a separate section, since an accepted retry is
  // NOT a clean first-pass approval (R-6, the provenance requirement this renders for). An applied
  // accepted retry is not in the "Reverted" list above; a file that exhausted its retries and was
  // reverted appears in both. A `retry_mode: 'off'` or no-retry-eligible-file run renders nothing
  // extra here at all.
  if (outcome.retry_mode !== 'off' && outcome.retried.length > 0) {
    const accepted = outcome.retried.filter((r) => r.outcome === 'accepted');
    const reverted = outcome.retried.filter((r) => r.outcome === 'reverted');
    const shadowRetry = outcome.retry_mode === 'shadow';

    lines.push(
      shadowRetry
        ? '**Re-grounded — would have re-grounded (not applied, DATA_REVIEW_RETRY=shadow):**'
        : '**Re-grounded:**',
    );
    if (accepted.length > 0) {
      for (const r of accepted) {
        lines.push(
          `- \`${r.id}\` (${r.path}), attempt ${r.attempts}, original: ${r.original_categories.join(', ') || 'none'}` +
            (r.dropped.length > 0 ? `, dropped: ${r.dropped.join(', ')}` : '') +
            (r.review_summary ? `\n  - Review: ${r.review_summary.replace(/\s+/g, ' ')}` : ''),
        );
      }
    } else {
      lines.push('- none.');
    }
    lines.push('');

    lines.push('**Re-grounding attempted, reverted:**');
    if (reverted.length > 0) {
      for (const r of reverted) {
        lines.push(
          `- \`${r.id}\` (${r.path}), ${r.attempts} attempt(s)${r.reason ? `: ${r.reason}` : ''}`,
        );
      }
    } else {
      lines.push('- none.');
    }
    lines.push('');

    if (outcome.retry_spend) {
      lines.push(
        `Retry spend: $${outcome.retry_spend.spent_usd.toFixed(4)} of a ` +
          `$${outcome.retry_spend.cap_usd.toFixed(2)} cap.`,
      );
      lines.push('');
    }
  }

  lines.push(`**Final decision reasons:**\n${outcome.reasons.map((r) => `- ${r}`).join('\n')}`);
  if (outcome.pipeline_run_partial) {
    lines.push('', '_The riksdag-incremental run that opened this PR was itself partial._');
  }
  lines.push(
    '',
    `Last round totals: ${lastRound.totals.defensible} accepted, ` +
      `${lastRound.totals.indefensible} flagged, ${lastRound.totals.unjudged} unjudged of ` +
      `${lastRound.totals.reviewed_promise_files} reviewed promise file(s).` +
      // A later round reviews an applied re-grounded file again, so it is in these totals too.
      (outcome.rounds.length > 1 &&
      outcome.retried.some((r) => r.outcome === 'accepted' && r.applied)
        ? ' Re-grounded files reviewed again in that round are included.'
        : ''),
  );

  lines.push('', '```json', JSON.stringify(outcome, null, 2), '```');
  return lines.join('\n');
}
