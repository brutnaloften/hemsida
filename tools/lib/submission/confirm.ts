/**
 * The confirmation checkbox block that `submission-intake.yml` appends to the SUBMITTER'S OWN
 * issue body once their submission parses cleanly (epic hemsida-fngu, decision hemsida-fngu.2
 * Q1: a non-collaborator cannot edit the bot's own comment, so the gate has to live where the
 * author can always edit it -- their own issue body). Also used by `submission-process.yml`
 * (hemsida-fngu.10) to detect the confirming edit itself, via `isConfirmTransition`.
 *
 * `renderConfirmation()` is appended below the author's own text with a blank line and the
 * `CONFIRM_MARKER` HTML comment first, so `hasConfirmMarker`/`isConfirmTransition` can find it
 * reliably regardless of what the author's own body contains (including, adversarially, text
 * that looks like the marker -- see `isConfirmTransition`'s module doc below).
 *
 * SECURITY (found in review of PR #365, hemsida-fngu.9): the issue BODY is entirely
 * submitter-controlled, including before the bot ever touches it -- a submitter can write
 * `CONFIRM_MARKER` plus an unchecked checkbox into their own issue body at creation time, which
 * makes `hasConfirmMarker` return true without the bot ever having validated or appended
 * anything. A body-only check can therefore never prove the marker is genuine. The only thing a
 * non-collaborator submitter cannot forge is a comment authored by `github-actions[bot]`
 * (`github.token` posts as that identity; a plain user cannot). So genuine confirmation requires
 * BOTH halves: `isConfirmTransition` (the body's own unchecked -> checked transition, forgery-
 * resistant only insofar as it requires `before` to already have the marker) AND
 * `hasBotConfirmationComment` (a real `github-actions[bot]` comment containing
 * `CONFIRM_POSTED_MARKER`, which only `submission-intake.yml`'s own "Post confirmation
 * instructions comment" step can create). `isGenuineConfirmation` composes both. Any workflow
 * that trusts a confirmation -- `submission-intake.yml`'s own "already confirmed, skip
 * re-validating" guard, and `submission-process.yml` (hemsida-fngu.10, not yet built) reacting to
 * the confirming edit -- MUST check both halves, never the body marker alone.
 */

/** Marks the confirmation block. `v1` so a future shape change can coexist with old open issues
 * instead of silently reinterpreting their checkbox. */
export const CONFIRM_MARKER = '<!-- submission-confirm v1 -->';

/** Marks the bot's own "please confirm" comment (posted by `submission-intake.yml`'s "Post
 * confirmation instructions comment" step, with `github.token`, so its author is always
 * `github-actions[bot]`). Unlike `CONFIRM_MARKER`, a non-collaborator submitter cannot forge a
 * comment with this author, which is exactly why `hasBotConfirmationComment` keys on it instead
 * of on anything in the issue body. */
export const CONFIRM_POSTED_MARKER = '<!-- submission-confirm-posted v1 -->';

/** The GitHub login every comment posted with `github.token` is authored as. */
const BOT_LOGIN = 'github-actions[bot]';

/** Matches the marker followed by the task-list checkbox line, capturing its checked state
 * (` ` unchecked, `x`/`X` checked). Anchored to the marker so a lookalike checkbox elsewhere in
 * the body (e.g. quoted by the author) is never mistaken for the real gate. */
const CONFIRM_BLOCK_RE = /<!-- submission-confirm v1 -->\s*\n- \[([ xX])\]/;

/** The exact block `submission-intake.yml` appends to the issue body (design doc, decision
 * hemsida-fngu.2 Q1). Starts unchecked; the submitter ticks it themselves. */
export function renderConfirmation(): string {
  return (
    `${CONFIRM_MARKER}\n` +
    '- [ ] Jag förstår att detta startar en automatisk granskning och kan leda till en ändring på sajten.'
  );
}

/** True once the confirmation block has already been appended -- the intake workflow's guard
 * against appending it (and posting the "please confirm" comment) a second time on a later
 * `issues: edited` event for the same issue. */
export function hasConfirmMarker(body: string): boolean {
  return body.includes(CONFIRM_MARKER);
}
// Checked for the same webhook-body-serialization sensitivity as `isConfirmTransition`
// (hemsida-f6qz): `hasConfirmMarker` is a plain `.includes()` substring presence check, not a
// byte-for-byte comparison, so it is unaffected by the spurious extra trailing newline that
// `github.event.issue.body` can carry -- the marker substring itself is unchanged either way.

function checkboxState(body: string): 'checked' | 'unchecked' | null {
  const m = CONFIRM_BLOCK_RE.exec(body);
  if (!m) return null;
  return m[1] === ' ' ? 'unchecked' : 'checked';
}

/** Collapses a run of trailing newlines at the very end of `s` to exactly one (or leaves `s`
 * unchanged if it has no trailing newline at all). Only the trailing run is touched -- every
 * other character, including any other whitespace earlier in the body, is left exactly as-is.
 *
 * Exists to absorb one specific, empirically-confirmed GitHub webhook quirk (hemsida-f6qz): for
 * an `issues: edited` event, `github.event.issue.body` (`after`) consistently carries one MORE
 * trailing newline than `github.event.changes.body.from` (`before`) reports for the very same
 * edit, even though the body actually stored (confirmed via a raw REST read of the issue) has no
 * such extra newline -- i.e. the discrepancy is introduced by the webhook payload itself, not by
 * the edit. Without this normalization, `isConfirmTransition`'s byte-for-byte comparison would
 * reject every real confirming edit delivered via that webhook. */
function normalizeTrailingNewlines(s: string): string {
  return /\n$/.test(s) ? s.replace(/\n+$/, '\n') : s;
}

/**
 * True for the one BODY transition that looks like a real confirmation: the marked checkbox goes
 * from unchecked to checked, and NOTHING else in the body changes. Used by `submission-process.yml`
 * on an `issues: edited` event, comparing `github.event.changes.body.from` (`before`) against the
 * current body (`after`).
 *
 * Deliberately strict, not just "was it checked afterwards": a submitter (or anyone who can edit
 * the issue) could otherwise tick the box in the same edit that slips in unrelated body changes,
 * and a careless reading of "did they confirm" might wave that through unexamined. By requiring
 * the rest of the body to be byte-for-byte unchanged, any such combined edit is rejected as not a
 * confirmation at all (the submitter can still re-edit cleanly afterwards).
 *
 * The ONE exception, added for hemsida-f6qz: trailing newlines on both sides are first collapsed
 * to at most a single trailing `\n` each (see `normalizeTrailingNewlines`), to absorb a confirmed
 * webhook-payload quirk where `after` reports one extra trailing newline beyond what `before`
 * reports for the same edit, independent of what was actually typed or stored. This narrows the
 * strictness to exactly that one byte-position class -- every other difference anywhere else in
 * the body, including any OTHER whitespace, still fails the comparison exactly as before.
 *
 * Also false when:
 * - no marker in `before` at all (`before` is just one point in the body's own history, so this
 *   only rules out the marker appearing in this particular edit -- it does NOT prove the marker
 *   in `before` was bot-written; see the module doc above, "SECURITY");
 * - marker present in both but already checked in `before` (ticking is one-way; an edit that
 *   un-ticks and re-ticks, or an already-checked body re-saved unchanged, is not a fresh
 *   confirmation);
 * - the checkbox goes from checked to unchecked (the reverse direction never counts).
 *
 * IMPORTANT: this checks only the body. It is NOT sufficient on its own to prove a genuine
 * confirmation -- a submitter fully controls their own issue body and can forge `CONFIRM_MARKER`
 * plus an unchecked box into `before` themselves, long before the bot ever validates anything, and
 * then "confirm" it in a later edit with nothing else changed. Any caller that needs to know
 * whether a confirmation is real, rather than merely well-shaped, MUST additionally call
 * `hasBotConfirmationComment` (or use `isGenuineConfirmation`, which composes both). This
 * includes `submission-process.yml` (hemsida-fngu.10, not yet built as of this fix).
 */
export function isConfirmTransition(before: string, after: string): boolean {
  const beforeState = checkboxState(before);
  const afterState = checkboxState(after);
  if (beforeState !== 'unchecked' || afterState !== 'checked') return false;

  const afterWithCheckboxUnticked = after.replace(CONFIRM_BLOCK_RE, (matched) =>
    matched.replace(/\[[ xX]\]/, '[ ]'),
  );
  return normalizeTrailingNewlines(afterWithCheckboxUnticked) === normalizeTrailingNewlines(before);
}

/** One issue comment, as narrowed from a GitHub API/`gh` response -- just enough for
 * `hasBotConfirmationComment` to check authorship and content. */
export interface IssueCommentLike {
  /** The comment author's GitHub login, e.g. `octocat` or `github-actions[bot]`. */
  authorLogin: string;
  body: string;
}

/**
 * True only if `comments` includes one actually authored by `github-actions[bot]` (the identity
 * every comment posted with `github.token` gets) whose body contains `CONFIRM_POSTED_MARKER`.
 *
 * This is the half of confirmation a submitter cannot forge: unlike the issue body, a
 * non-collaborator cannot author a comment as `github-actions[bot]`, so a true result here can
 * only come from `submission-intake.yml`'s own "Post confirmation instructions comment" step
 * having actually run (i.e. validation actually passed). See the module doc above, "SECURITY".
 */
export function hasBotConfirmationComment(comments: readonly IssueCommentLike[]): boolean {
  return comments.some(
    (comment) => comment.authorLogin === BOT_LOGIN && comment.body.includes(CONFIRM_POSTED_MARKER),
  );
}

/**
 * True only when the confirmation is genuine: the body's own unchecked -> checked transition
 * (`isConfirmTransition`) AND independent proof the bot actually validated this submission and
 * posted its own comment (`hasBotConfirmationComment`). Neither half alone is sufficient --
 * see the module doc above, "SECURITY", and each function's own doc comment. Any workflow that
 * acts on "the submitter confirmed" should call this, not `isConfirmTransition` by itself.
 */
export function isGenuineConfirmation(
  before: string,
  after: string,
  comments: readonly IssueCommentLike[],
): boolean {
  return isConfirmTransition(before, after) && hasBotConfirmationComment(comments);
}
