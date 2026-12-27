/**
 * Which budget-deferred web submissions to run again today (bead hemsida-5g7r). Pure; the gh
 * calls are in `tools/retry-deferred.ts`.
 *
 * A retry re-runs `submission-process.yml` on the SAME issue, so the reply link and the status
 * page keep working and nothing new is filed. The run applies every check again, the daily cap
 * included, so selecting too many cannot overspend; the limits here keep retries from using up the
 * whole day's budget before new submissions arrive.
 */
import { isWebSubmissionIssue, type WebIssueLike } from './web-author.ts';
import { budgetDeferrals, isWithdrawn, type CommentLike } from './withdrawal.ts';

/** Automatic retries per issue: after this many, only the submitter's own retry is left. */
export const MAX_AUTO_RETRIES = 3;
/** The daily cap is a rolling 24 hours, so a fresh deferral would only be deferred again. */
export const MIN_DEFERRED_MS = 12 * 3_600_000;
/** Share of the daily cost cap that retries may reserve. */
export const RETRY_BUDGET_SHARE = 0.5;

export interface DeferredIssue extends WebIssueLike {
  number: number;
  body?: string | null;
  comments: readonly CommentLike[];
}

/** How many worst-case runs fit in the retries' share of today's budget. On an idle day one is
 * always allowed (if it fits the cap at all), so a high per-run cap cannot stop retries. */
export function retrySlots(spentUsd: number, perRunCapUsd: number, dailyCapUsd: number): number {
  const slots = Math.floor((dailyCapUsd * RETRY_BUDGET_SHARE - spentUsd) / perRunCapUsd);
  if (slots > 0) return slots;
  return spentUsd === 0 && perRunCapUsd <= dailyCapUsd ? 1 : 0;
}

/** Issue numbers to retry, longest waiting first. */
export function selectRetries(
  issues: readonly DeferredIssue[],
  opts: { webBotLogin: string | undefined; nowMs: number; slots: number },
): number[] {
  return issues
    .flatMap((issue) => {
      if (!isWebSubmissionIssue(issue, opts.webBotLogin)) return [];
      if (isWithdrawn(issue, opts.webBotLogin)) return [];
      const { count, since } = budgetDeferrals(issue.comments);
      // The first deferral is the original run; each later one is a retry that did not fit.
      if (since === null || count > MAX_AUTO_RETRIES) return [];
      if (opts.nowMs - since < MIN_DEFERRED_MS) return [];
      return [{ number: issue.number, since }];
    })
    .sort((a, b) => a.since - b.since || a.number - b.number)
    .slice(0, Math.max(0, opts.slots))
    .map((i) => i.number);
}
