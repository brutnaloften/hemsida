/**
 * What the status endpoints tell a visitor about one web submission (docs/design/submission-flow.md,
 * section 4.1 "Status page states", section 4.2 item 5). The answer is a state and a reason CODE
 * only; the site maps them to its own fixed Swedish sentences. No comment text, title or body ever
 * leaves here, so nobody can put text on the site by commenting on a public issue.
 *
 * Sources of truth, in order:
 *  1. the Worker's own store (`IssueInfo`): withdrawn by the submitter, or superseded by a reply or
 *     retry issue;
 *  2. the issue closed as `completed`: the merged PR's `Closes #N`, so the change is published;
 *  3. the latest valid outcome marker on a `github-actions[bot]` comment
 *     (`tools/lib/submission/outcome-marker.ts`'s `latestOutcome`, which applies the trust rules;
 *     comments by the web App itself, or anyone else, never count);
 *  4. otherwise closed (by someone, for some other reason) or received.
 */
import {
  isPipelineBotAuthor,
  latestOutcome,
  parseOutcomeMarker,
  type OutcomeReason,
} from '../../tools/lib/submission/outcome-marker.ts';
import { isWebAppAuthor, WEB_SUBMISSION_LABEL } from '../../tools/lib/submission/web-author.ts';
import type { GhComment, GhIssue } from './github.ts';
import type { IssueInfo } from './store.ts';

export const PUBLIC_STATES = [
  'received',
  'proposal',
  'published',
  'rejected',
  'needs_human',
  'deferred',
  'withdrawn',
  'superseded',
  'closed',
] as const;
export type PublicState = (typeof PUBLIC_STATES)[number];

export interface PublicStatus {
  number: number;
  state: PublicState;
  reason: OutcomeReason | null;
  issueUrl: string;
  /** Set when `state` is `superseded`: the follow-up issue that replaced this one. */
  supersededBy?: number;
}

/** True only for an issue the web App opened as a submission (any state): the status endpoint
 * refuses everything else, so it is not a general GitHub proxy. */
export function isWebIssue(issue: GhIssue, webBotLogin: string): boolean {
  if (issue.pull_request !== undefined) return false;
  if (!isWebAppAuthor(issue.user, webBotLogin)) return false;
  return issue.labels.some((l) => (typeof l === 'string' ? l : l.name) === WEB_SUBMISSION_LABEL);
}

export function deriveStatus(
  issue: GhIssue,
  comments: readonly GhComment[],
  info: IssueInfo | null,
): PublicStatus {
  const base = { number: issue.number, issueUrl: issue.html_url };
  if (info?.withdrawn) return { ...base, state: 'withdrawn', reason: null };
  if (info?.supersededBy !== undefined) {
    return { ...base, state: 'superseded', reason: null, supersededBy: info.supersededBy };
  }
  if (issue.state === 'closed' && issue.state_reason === 'completed') {
    return { ...base, state: 'published', reason: null };
  }
  const marker = latestOutcome(
    comments.map((c) => ({
      authorLogin: c.user.login,
      authorType: c.user.type,
      body: c.body ?? '',
      createdAt: c.created_at,
    })),
  );
  if (marker) {
    const state: PublicState =
      marker.state === 'proposal'
        ? 'proposal'
        : marker.state === 'rejected'
          ? 'rejected'
          : marker.state === 'needs_human'
            ? 'needs_human'
            : 'deferred';
    // A deferred submission whose issue was closed is no longer waiting for anything.
    if (state === 'deferred' && issue.state === 'closed') {
      return { ...base, state: 'closed', reason: null };
    }
    return { ...base, state, reason: marker.reason };
  }
  if (issue.state === 'closed') return { ...base, state: 'closed', reason: null };
  return { ...base, state: 'received', reason: null };
}

/**
 * True when the pipeline has EVER said a PR exists for this issue (a trusted `proposal` marker on
 * any `github-actions[bot]` comment), not only in its latest marker: `submission-review.yml`
 * posts `needs_human`/`review_escalated` (or `review_cap`) on the issue while the PR stays open, and
 * following up then would leave a live PR behind. Once true, only withdrawing is allowed
 * (`allowedActions`), which closes the PR.
 */
export function hadProposal(comments: readonly GhComment[]): boolean {
  return comments.some(
    (c) =>
      isPipelineBotAuthor(c.user.login, c.user.type) &&
      parseOutcomeMarker(c.body ?? '')?.state === 'proposal',
  );
}

export interface AllowedActions {
  /** Send more documents: evidence submissions the pipeline refused, at most `MAX_REPLIES`. */
  reply: boolean;
  /** File it again: a submission deferred by the daily budget (hemsida-aco0). */
  retry: boolean;
  /** Withdraw: anything not yet published, an open proposal included (hemsida-3oja). */
  withdraw: boolean;
}

const NONE: AllowedActions = { reply: false, retry: false, withdraw: false };

/**
 * `history.proposed`: `hadProposal` on the issue's comments. `history.complete`: false when the
 * issue has more comments than the Worker reads (`./github.ts`'s `MAX_COMMENT_PAGES`); then an
 * older proposal marker could be out of view, so no follow-up is allowed (fail closed).
 * Withdrawing depends on neither: the workflows refuse to merge a withdrawn submission and close
 * its PR (`tools/lib/submission/withdrawal.ts`).
 */
export function allowedActions(
  status: PublicStatus,
  record: { kind: string; replies: number; retries: number; withdrawn: boolean },
  limits: { maxReplies: number; maxRetries: number },
  history: { proposed: boolean; complete: boolean },
): AllowedActions {
  if (record.withdrawn) return { ...NONE };
  const s = status.state;
  const withdraw =
    s === 'received' ||
    s === 'proposal' ||
    s === 'rejected' ||
    s === 'needs_human' ||
    s === 'deferred' ||
    s === 'closed';
  if (history.proposed || !history.complete) return { ...NONE, withdraw };
  return {
    reply: record.kind === 'evidence' && s === 'rejected' && record.replies < limits.maxReplies,
    retry: s === 'deferred' && record.retries < limits.maxRetries,
    withdraw,
  };
}
