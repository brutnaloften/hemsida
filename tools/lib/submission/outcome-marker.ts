/**
 * Machine-readable outcome markers for user submissions (docs/design/submission-flow.md, section
 * 4.2 item 5; bead hemsida-taop). Every comment the pipeline posts about a submission's fate ends
 * with one hidden line:
 *
 *     <!-- submission-outcome v1 state=<state> reason=<reason> -->
 *
 * so a reader (the web status endpoint of a later phase) can tell the visitor what happened
 * without ever rendering comment text: it maps the `(state, reason)` pair to a fixed Swedish
 * sentence of its own. This module has NO imports at all, so it runs unchanged in a Cloudflare
 * Worker.
 *
 * TRUST RULES (read these before adding a writer or a reader):
 *
 *  1. A marker is authoritative only on a comment authored by the pipeline's own bot,
 *     `github-actions[bot]` (the identity every `github.token` comment gets). `isPipelineBotAuthor`
 *     is the one check; it normalises the GraphQL spelling (`github-actions`, no `[bot]`) the same
 *     way `./ledger.ts`'s `isBotLogin` does, and, when the caller knows the author's `type`,
 *     also requires `Bot`. A marker anywhere else -- the issue body, a visitor's comment, a
 *     collaborator's comment, a comment by the web-submission GitHub App -- is text, never state.
 *  2. The web-submission App (`./web-author.ts`) is deliberately NOT a marker author, even though
 *     it is a bot and opens the issue. A later "reply to feedback" feature lets a submitter post
 *     comments through the Worker, which the App will author; those comments stay untrusted data
 *     under rule 1 whatever they contain, so the feature can be added without touching these
 *     rules. Such comments should carry their own `<!-- submission-reply v1 -->` marker (reserved
 *     name, never parsed here) and must never be given the power to set a state.
 *  3. Values come from the closed `OUTCOME_STATES`/`OUTCOME_REASONS` lists. A marker with an
 *     unknown version, state or reason is ignored (not an error), so a newer writer never makes
 *     an older reader show something wrong; it falls back to the previous known marker.
 *  4. A marker counts only on a line of its own, and only the LAST valid marker in a comment
 *     counts. Writers put theirs after any text that may echo model or submitter content (which
 *     is HTML-escaped anyway, so it cannot contain `<!--`); `renderIssueComment` and the review
 *     comment make it the final line.
 *  5. Across comments, the latest one wins (chronological order, by `createdAt` when given).
 *
 * States a reader derives WITHOUT a marker, from the issue itself: no marker yet means the
 * submission is received and waiting; an issue closed as `completed` (a merged PR's
 * `Closes #N`) means published.
 */

export const OUTCOME_MARKER_VERSION = 'v1';

/**
 * Why `./sources.ts` accepted none of a submission's source lines, one code per case, so a reader
 * can name the actual problem (hemsida-fngu.19).
 */
export const SOURCE_REJECT_REASONS = [
  'document_not_found',
  'document_fetch_failed',
  'document_type_motion',
  'document_type_skrivelse',
  'document_type_law',
  'document_type_other',
  'document_no_text',
  'not_riksdag_document',
  'source_unknown',
  'source_wrong_kind',
  'source_old_term',
  'source_fetch_failed',
  'source_is_riksdag_document',
  /** Lines refused for different reasons. It is also what markers written before the codes above
   * say for every case, so it stays readable. */
  'source_not_accepted',
] as const;
export type SourceRejectReason = (typeof SOURCE_REJECT_REASONS)[number];

/** What a reader tells the visitor, coarse on purpose (one Swedish sentence each). */
export const OUTCOME_STATES = [
  /** A PR exists (or is being merged) -- "Förslag finns". */
  'proposal',
  /** The submission was refused for good -- "Avvisat", with a reason. */
  'rejected',
  /** The pipeline stopped and a human has to look -- "Väntar på en människa". */
  'needs_human',
  /** Nothing went wrong, but processing waits (the daily budget) -- "Dagens gräns nådd". */
  'deferred',
] as const;
export type OutcomeState = (typeof OUTCOME_STATES)[number];

/** Why, as a stable code. A reader maps it to a fixed Swedish sentence; never shows the comment. */
export const OUTCOME_REASONS = [
  // From `tools/process-submission.ts` (`./outcome.ts`'s `reason_code`, `./run.ts`).
  'pr_opened',
  'invalid_submission',
  'promise_not_found',
  'already_known',
  ...SOURCE_REJECT_REASONS,
  'evidence_not_supported',
  'promise_not_drafted',
  'review_not_confirmed',
  'cost_cap',
  'technical_error',
  'unspecified',
  'revised',
  'no_change',
  // From the workflows themselves (submission-process.yml, submission-review.yml).
  'daily_budget',
  'resubmission_blocked',
  'pr_open',
  'pipeline_failure',
  'review_escalated',
  'review_cap',
  'awaiting_merge',
  'merging',
] as const;
export type OutcomeReason = (typeof OUTCOME_REASONS)[number];

export interface OutcomeMarker {
  state: OutcomeState;
  reason: OutcomeReason;
}

const STATE_SET: ReadonlySet<string> = new Set(OUTCOME_STATES);
const REASON_SET: ReadonlySet<string> = new Set(OUTCOME_REASONS);

/** Renders the one marker line. Throws on a value outside the closed lists, so a typo in a writer
 * fails its tests instead of producing a marker every reader ignores. */
export function renderOutcomeMarker(state: OutcomeState, reason: OutcomeReason): string {
  if (!STATE_SET.has(state)) throw new Error(`unknown submission outcome state: ${state}`);
  if (!REASON_SET.has(reason)) throw new Error(`unknown submission outcome reason: ${reason}`);
  return `<!-- submission-outcome ${OUTCOME_MARKER_VERSION} state=${state} reason=${reason} -->`;
}

const MARKER_LINE_RE =
  /^<!-- submission-outcome (v\d+) state=([a-z_]{1,40}) reason=([a-z_]{1,40}) -->[ \t]*$/;

/** The last valid marker in one comment body (rule 4), or null. Pure; does not check authorship. */
export function parseOutcomeMarker(body: string): OutcomeMarker | null {
  let found: OutcomeMarker | null = null;
  for (const line of body.split(/\r?\n/)) {
    const m = MARKER_LINE_RE.exec(line);
    if (!m) continue;
    const [, version, state, reason] = m;
    if (version !== OUTCOME_MARKER_VERSION) continue;
    if (!STATE_SET.has(state!) || !REASON_SET.has(reason!)) continue;
    found = { state: state as OutcomeState, reason: reason as OutcomeReason };
  }
  return found;
}

/** The pipeline bot's login. The REST API spells it with `[bot]`, `gh ... --json comments`
 * without. */
const PIPELINE_BOT_LOGIN = 'github-actions';

/** Rule 1: true only for a comment by `github-actions[bot]` (either spelling), and, when the
 * caller knows the author's account type, only if that type is `Bot`. */
export function isPipelineBotAuthor(login: string, type?: string): boolean {
  if (type !== undefined && type !== 'Bot') return false;
  return login.replace(/\[bot\]$/, '') === PIPELINE_BOT_LOGIN;
}

export interface OutcomeCommentLike {
  authorLogin: string;
  /** `user.type` from the REST API (`User`, `Bot`, `Organization`), when known. */
  authorType?: string;
  body: string;
  /** ISO timestamp; when every comment has one, comments are ordered by it (rule 5). */
  createdAt?: string;
}

/** The submission's current marker (rules 1, 4, 5), or null when the pipeline has posted none. */
export function latestOutcome(comments: readonly OutcomeCommentLike[]): OutcomeMarker | null {
  const ordered = comments.every(
    (c) => c.createdAt !== undefined && !Number.isNaN(Date.parse(c.createdAt)),
  )
    ? [...comments].sort((a, b) => Date.parse(a.createdAt!) - Date.parse(b.createdAt!))
    : comments;
  let latest: OutcomeMarker | null = null;
  for (const c of ordered) {
    if (!isPipelineBotAuthor(c.authorLogin, c.authorType)) continue;
    const marker = parseOutcomeMarker(c.body);
    if (marker) latest = marker;
  }
  return latest;
}
