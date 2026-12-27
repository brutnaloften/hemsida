/**
 * Withdrawn and abandoned web submissions (beads hemsida-3oja and hemsida-5g7r). The submitter
 * withdraws through the Worker's reply link, which can only write issues: it replaces the issue
 * body with `WITHDRAWN_BODY`. The workflows read that and refuse to open or merge a PR, and close
 * one that is already open.
 *
 * It is safe to act on App-authored data here because the signal can only BLOCK: it never makes
 * anything run, merge or publish.
 *
 * Imports nothing but its two sibling modules, so the Worker can import it too.
 */
import { isPipelineBotAuthor, parseOutcomeMarker } from './outcome-marker.ts';
import { isWebAppAuthor, type IssueAuthorLike } from './web-author.ts';

/** Body of a withdrawn issue. Replaces everything the submitter wrote. */
export const WITHDRAWN_BODY = 'Den som skickade in det här har dragit tillbaka inskicket.';

/** An issue as `GET /repos/{owner}/{repo}/issues/{n}` returns it, narrowed. */
export interface SubmissionIssueLike {
  user: IssueAuthorLike;
  state: string;
  state_reason?: string | null;
  body?: string | null;
}

export interface CommentLike {
  user: IssueAuthorLike;
  body?: string | null;
  created_at: string;
}

/** True when the web App's own issue carries the withdrawal notice. */
export function isWithdrawn(issue: SubmissionIssueLike, webBotLogin: string | undefined): boolean {
  return isWebAppAuthor(issue.user, webBotLogin) && (issue.body ?? '').trim() === WITHDRAWN_BODY;
}

/** The pipeline's daily-budget deferrals on an issue, and whether the latest outcome is one. */
export function budgetDeferrals(comments: readonly CommentLike[]): {
  count: number;
  /** When the latest one was posted, if it is also the latest outcome; else null. */
  since: number | null;
} {
  const markers = comments
    .filter((c) => isPipelineBotAuthor(c.user.login, c.user.type))
    .flatMap((c) => {
      const marker = parseOutcomeMarker(c.body ?? '');
      return marker ? [{ ...marker, at: Date.parse(c.created_at) }] : [];
    })
    .sort((a, b) => a.at - b.at);
  const deferred = markers.filter((m) => m.state === 'deferred' && m.reason === 'daily_budget');
  const latest = markers.at(-1);
  return {
    count: deferred.length,
    since: latest && latest === deferred.at(-1) ? latest.at : null,
  };
}

/**
 * Whether a run may still process the issue and open a PR for it. A withdrawn issue never may. An
 * automatic retry additionally requires the issue to still be open: the submitter may have sent it
 * again through the reply link meanwhile, which closes this one.
 */
export function mayProceed(
  issue: SubmissionIssueLike,
  opts: { webBotLogin: string | undefined; autoRetry: boolean },
): boolean {
  if (isWithdrawn(issue, opts.webBotLogin)) return false;
  return !opts.autoRetry || issue.state === 'open';
}
