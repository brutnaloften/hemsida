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
 */

/** Marks the confirmation block. `v1` so a future shape change can coexist with old open issues
 * instead of silently reinterpreting their checkbox. */
export const CONFIRM_MARKER = '<!-- submission-confirm v1 -->';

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

function checkboxState(body: string): 'checked' | 'unchecked' | null {
  const m = CONFIRM_BLOCK_RE.exec(body);
  if (!m) return null;
  return m[1] === ' ' ? 'unchecked' : 'checked';
}

/**
 * True only for the one transition that counts as a real confirmation: the marked checkbox goes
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
 * Also false when:
 * - no marker in `before` at all (so a marker block forged by the user, present only in `after`,
 *   never counts -- the real marker is only ever written by the bot);
 * - marker present in both but already checked in `before` (ticking is one-way; an edit that
 *   un-ticks and re-ticks, or an already-checked body re-saved unchanged, is not a fresh
 *   confirmation);
 * - the checkbox goes from checked to unchecked (the reverse direction never counts).
 */
export function isConfirmTransition(before: string, after: string): boolean {
  const beforeState = checkboxState(before);
  const afterState = checkboxState(after);
  if (beforeState !== 'unchecked' || afterState !== 'checked') return false;

  const afterWithCheckboxUnticked = after.replace(CONFIRM_BLOCK_RE, (matched) =>
    matched.replace(/\[[ xX]\]/, '[ ]'),
  );
  return afterWithCheckboxUnticked === before;
}
