/**
 * The daily-cost ledger and 90-day resubmission-memory check for `submission-process.yml`
 * (epic hemsida-fngu, bead hemsida-fngu.10, epic design S-5/S-6/S-9). Pure functions only — this
 * module never calls `gh` or touches the network itself; the calling workflow fetches the raw
 * `gh issue list`/`gh pr list --json ...,comments` data (and, separately, the current issue body
 * for the resubmission key) and passes it in as plain data, so every decision here is unit
 * testable offline.
 *
 * Two independent checks, both run BEFORE any model spend:
 *
 *  1. `exceedsDailyCap` / `sumRecentCost`: sums the hidden `<!-- submission-cost usd=... -->`
 *     markers posted by `github-actions[bot]` on `user-submission`-labelled issues/PRs updated in
 *     the last 24h (both processing and re-review runs post this marker — see
 *     `./outcome.ts`'s `renderIssueComment`). The workflow refuses with a Swedish "budget för
 *     idag är slut" comment, no model spend, when `spent + perSubmissionCapUsd > dailyCapUsd` —
 *     the WORST CASE this run could cost, not its actual (unknown ahead of time) spend.
 *
 *  2. `findActiveRejection`: epic design S-9's lightweight rejection memory for GitHub issues
 *     specifically (as opposed to `../data-review/history.ts`'s `isPairRejected`, which
 *     `./run.ts`'s own pre-checks already use for the committed-data side of the same idea).
 *     Refuses a resubmission whose `submission-key` (computed from the CURRENT, re-parsed issue
 *     body — see `computeEscapedSubmissionKey` below, and hemsida-fngu.10's security note on why
 *     this must be the current body, not a cached snapshot) matches a `submission-rejected`
 *     issue closed within the last `windowDays` (default 90).
 *
 * SECURITY: `computeEscapedSubmissionKey` strips the confirmation block
 * (`tools/lib/submission/confirm.ts`'s `CONFIRM_MARKER` onward) from the body before parsing it,
 * exactly like `submission-process.yml` must do before treating the parsed `notes` field as
 * submitter content (see that bead's own security notes) — otherwise the bot's own appended
 * checkbox text could fold into the parsed submission and skew the computed key.
 */
import { escapeHtml } from './untrusted.ts';
import { parseSubmissionIssue } from './issue.ts';
import { buildSubmissionKey } from './run.ts';
import { CONFIRM_MARKER } from './confirm.ts';

/** The label applied to every user-submission issue/PR (epic S-6). */
export const SUBMISSION_LABEL = 'user-submission';

/** The label applied to a submission issue closed as not-defensible (epic S-6). */
export const REJECTED_LABEL = 'submission-rejected';

/** The GitHub login every comment posted with `github.token` gets. Only a comment with this
 * author counts toward the ledger or the rejection-memory check — a submitter cannot forge one
 * (see `./confirm.ts`'s module doc for the same property used elsewhere).
 *
 * The REST API spells this `github-actions[bot]` (used by `submission-intake.yml`'s own
 * bot-comment check), but this module's data comes from `gh issue list`/`gh pr list --json
 * comments`, which is GraphQL-backed under the hood — and GraphQL reports the same account's
 * login WITHOUT the `[bot]` suffix, as plain `github-actions`. Both spellings must be accepted
 * here or the comparison silently never matches and every bot-authored check (the daily-cost
 * ledger, the rejection-memory check) becomes a no-op. `isBotLogin` normalises by stripping a
 * trailing `[bot]` before comparing. */
const BOT_LOGIN = 'github-actions';

/** True when `login` is the submission workflow's own bot account, under either the REST
 * (`github-actions[bot]`) or GraphQL (`github-actions`) spelling — see `BOT_LOGIN`'s doc.
 *
 * Exported (not just used internally by this module) so `submission-review.yml`'s own comment-
 * trigger guard (hemsida-fngu.11, epic design: "comment author is NOT a bot") reuses this exact
 * normalisation for its own non-bot check, rather than re-deriving a second, possibly-inconsistent
 * bot-login test that only handles one of the two spellings. */
export function isBotLogin(login: string): boolean {
  return login.replace(/\[bot\]$/, '') === BOT_LOGIN;
}

/** Counts earlier `submission-review.yml` runs on one PR (epic design: "count of earlier review
 * runs on this PR ... < SUBMISSION_MAX_REVIEWS_PER_PR, else ... stop") — every BOT-authored
 * comment (never a forged submitter comment) containing `SUBMISSION_REVIEW_MARKER`. Counts every
 * such comment ever posted on the PR, not windowed to 24h like `sumRecentCost` (a re-review cap
 * is a lifetime-per-PR budget, not a rolling one). */
export function countReviewRuns(comments: readonly LedgerCommentLike[]): number {
  return comments.filter(
    (c) => isBotLogin(c.authorLogin) && c.body.includes(SUBMISSION_REVIEW_MARKER),
  ).length;
}

const COST_MARKER_RE = /<!-- submission-cost usd=([0-9]+(?:\.[0-9]+)?) -->/;
const KEY_MARKER_RE = /<!-- submission-key (.*?) -->/;

/** The marker `submission-review.yml` (hemsida-fngu.11) embeds verbatim in its own posted PR
 * comment, every run (first review and every re-review alike) — the literal string, no
 * interpolation, so `countReviewRuns` below can count occurrences by exact substring. */
export const SUBMISSION_REVIEW_MARKER = '<!-- submission-review -->';

/** One comment, narrowed from a `gh issue list`/`gh pr list --json comments` element. */
export interface LedgerCommentLike {
  authorLogin: string;
  body: string;
}

/** One issue or PR, narrowed from `gh issue list`/`gh pr list --json
 * number,updatedAt,closedAt,labels,comments`. `labels` is already flattened to plain names (the
 * raw `gh` shape is `{ name: string }[]` — see `toLedgerItem` below for the mapper). */
export interface LedgerItemLike {
  number: number;
  updatedAt: string;
  closedAt?: string | null;
  labels: string[];
  comments: LedgerCommentLike[];
}

/** The raw shape `gh issue list --json number,updatedAt,closedAt,labels,comments` (and the
 * equivalent `gh pr list`) actually produces. `toLedgerItem` narrows this to `LedgerItemLike`. */
export interface RawGhListItem {
  number: number;
  updatedAt: string;
  closedAt?: string | null;
  labels: { name: string }[];
  comments: { author: { login: string }; body: string }[];
}

/** Narrows one raw `gh issue list`/`gh pr list --json ...` element into `LedgerItemLike`. */
export function toLedgerItem(raw: RawGhListItem): LedgerItemLike {
  return {
    number: raw.number,
    updatedAt: raw.updatedAt,
    closedAt: raw.closedAt ?? null,
    labels: raw.labels.map((l) => l.name),
    comments: raw.comments.map((c) => ({ authorLogin: c.author.login, body: c.body })),
  };
}

/** Sums every bot-authored `<!-- submission-cost usd=... -->` marker on an item updated within
 * `windowHours` of `now` (default 24h, epic S-5's rolling-24h daily cap). Markers posted by
 * anyone other than `github-actions[bot]` are ignored — a submitter commenting a fake marker on
 * their own issue must not be able to inflate (or deflate) the ledger. */
export function sumRecentCost(
  items: readonly LedgerItemLike[],
  now: Date,
  windowHours = 24,
): number {
  const windowStart = new Date(now.getTime() - windowHours * 60 * 60 * 1000);
  let total = 0;
  for (const item of items) {
    const updatedAt = new Date(item.updatedAt);
    if (updatedAt < windowStart) continue;
    for (const comment of item.comments) {
      if (!isBotLogin(comment.authorLogin)) continue;
      const match = COST_MARKER_RE.exec(comment.body);
      if (match) total += Number(match[1]);
    }
  }
  return total;
}

/** True when running this submission (at its worst case, `perSubmissionCapUsd`) would push the
 * rolling 24h total over `dailyCapUsd` — the refuse-before-spending check (epic S-5). The
 * boundary is inclusive of the cap itself: spending exactly up to the cap is allowed, only
 * exceeding it refuses. */
export function exceedsDailyCap(
  spentUsd: number,
  perSubmissionCapUsd: number,
  dailyCapUsd: number,
): boolean {
  return spentUsd + perSubmissionCapUsd > dailyCapUsd;
}

/** Strips the confirmation block (`CONFIRM_MARKER` onward) from `body`, same as the security note
 * on hemsida-fngu.10 requires before treating any parsed field as submitter content — the bot's
 * own appended checkbox text must never fold into the parsed submission. */
export function stripConfirmationBlock(body: string): string {
  const idx = body.indexOf(CONFIRM_MARKER);
  return idx === -1 ? body : body.slice(0, idx);
}

/**
 * Re-parses the CURRENT issue body (never a cached/event-payload snapshot — see
 * hemsida-fngu.10's security note) into the same `submission-key` value `./outcome.ts`'s
 * `renderIssueComment` embeds (HTML-escaped, since it is embedded inside an HTML comment marker
 * and the raw key can contain submitter-controlled text such as a URL). Returns `null` when the
 * body does not parse into a submission at all (e.g. a since-edited, now-broken submission) —
 * callers should not refuse a resubmission check they cannot compute.
 */
export function computeEscapedSubmissionKey(issueBody: string): string | null {
  const stripped = stripConfirmationBlock(issueBody);
  const parsed = parseSubmissionIssue(stripped);
  if (!parsed.ok) return null;
  return escapeHtml(buildSubmissionKey(parsed.submission));
}

/** One matching rejected issue, enough for the calling workflow to link back to it in its own
 * refusal comment. */
export interface RejectionMatch {
  number: number;
  closedAt: string;
}

/**
 * Epic design S-9: refuses a resubmission whose `submission-key` matches a `submission-rejected`
 * issue closed within the last `windowDays` (default 90) days of `now`. `escapedSubmissionKey`
 * must already be HTML-escaped the same way `computeEscapedSubmissionKey` produces it (and the
 * same way `./outcome.ts` embeds it in its own marker) — comparison is exact string equality
 * against whatever is inside each candidate's own `<!-- submission-key ... -->` marker, never a
 * fuzzy match.
 *
 * Only issues/PRs actually labelled `submission-rejected` AND actually closed are considered — an
 * item that is merely open, or carries the label without being closed yet (should not happen in
 * practice), never counts. The 90-day window is measured against `closedAt`, inclusive of exactly
 * `windowDays` days ago; a `submission-rejected` issue closed further in the past than that no
 * longer blocks a resubmission.
 *
 * Only a `<!-- submission-key ... -->` marker posted by the bot itself (`isBotLogin`) counts —
 * otherwise a submitter could plant a comment mentioning another submission's key on an unrelated
 * `submission-rejected` issue and falsely block that OTHER submission's resubmission for 90 days.
 */
export function findActiveRejection(
  items: readonly LedgerItemLike[],
  escapedSubmissionKey: string,
  now: Date,
  windowDays = 90,
): RejectionMatch | null {
  const cutoff = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
  for (const item of items) {
    if (!item.labels.includes(REJECTED_LABEL)) continue;
    if (!item.closedAt) continue;
    const closedAt = new Date(item.closedAt);
    if (closedAt < cutoff) continue;
    for (const comment of item.comments) {
      if (!isBotLogin(comment.authorLogin)) continue;
      const match = KEY_MARKER_RE.exec(comment.body);
      if (match && match[1] === escapedSubmissionKey) {
        return { number: item.number, closedAt: item.closedAt };
      }
    }
  }
  return null;
}
