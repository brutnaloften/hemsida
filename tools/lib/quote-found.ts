/**
 * Finding a quote verbatim in a source text. Its own module so that text checks can use it without
 * importing the re-grounding judge (which imports, through the data review, those very checks).
 */
import { MIN_QUOTE_LENGTH } from './quote-length.ts';

export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Matches ONLY a well-formed Swedish thousands grouping: an initial 1-3 digit group followed by
 * one or more exactly-3-digit groups, each separated by a single space (after `collapseWhitespace`
 * has already folded any non-breaking/extra whitespace down to one plain space), e.g.
 * "1 445 000" -> "1445000". Bounded by digit lookarounds rather than `\b`: a word boundary does
 * NOT exist between a digit and an immediately following letter (both are `\w`), so `\b` at the end
 * silently refused to merge "1 500kr" into "1500kr" (code review round 4) — `(?!\d)`/`(?<![\d,.])`
 * only care whether the group continues into a LARGER number, which is the actual thing this must
 * avoid, regardless of what non-digit character (a letter, nothing, end of string) follows. */
const THOUSANDS_GROUP = /(?<![\d,.])\d{1,3}(?: \d{3})+(?!\d)/g;

/**
 * Strips a thousands-grouping SPACE (never a comma) so a quote matches its source text regardless
 * of exactly how extraction re-spaced a grouped amount. Deliberately narrower than `./context.ts`'s
 * `normalizeDigits` (built for ranking candidate passages, where a false positive is harmless):
 * code review round 1 on this bead found that stripping ANY punctuation between digits — comma
 * included — let two genuinely DIFFERENT numbers compare equal for quote verification ("15
 * miljarder" verified against "1,5 miljarder"; "1000" verified against "1,000"; a quote spanning a
 * year and an unrelated amount, "2023, 15", verified against "202315"). In Swedish notation a comma
 * is unambiguously the DECIMAL separator, never a thousands one, so it is never touched here — only
 * a plain space between well-formed 3-digit groups is, which is unambiguous and therefore safe. This
 * matters concretely because `unit_error` (a misread amount, e.g. off by a factor of 1000) is one of
 * the retryable finding categories: a looser normalizer here would let a retry "verify" the exact
 * numeric misread it exists to catch.
 */
function normalizeThousandsSpacing(s: string): string {
  return s.replace(THOUSANDS_GROUP, (m) => m.replace(/ /g, ''));
}

// Known limitation of `normalizeThousandsSpacing`: a plain space between a 1-3 digit group and a
// following exactly-3-digit group is, by construction, indistinguishable from an unrelated
// chapter/point/paragraph number immediately followed by an unrelated 3-digit amount — "kapitel 5
// 100" (chapter 5, [then] 100 of something) merges into "5100" exactly as a genuine "5 100" would.
// A reliable fix needs a list of the Swedish ordinal/reference words that precede such a number
// ("kapitel", "punkt", "artikel", "§", "nr", ...), which is itself an open-ended, language-specific
// list that would need its own upkeep; flagged here rather than guessed at (code review round 3).

function charAt(s: string, i: number): string | undefined {
  return i >= 0 && i < s.length ? s[i] : undefined;
}

/**
 * Whether the character of `text` at `boundaryIndex` (immediately next to one of the quote's own
 * digits; may be past either end of `text`, which is never a continuation) keeps that digit part of
 * a LARGER number than the quote itself: true immediately for another digit; for a decimal `.`/`,`
 * ONLY when the character one step further in the same `step` direction is ALSO a digit — e.g. the
 * `.` in "...2024.5..." continues (there is a `5` past it), but the `.` at the plain end of a
 * sentence, "...år 2024. Vidare...", or the `,` in an ordinary clause, "...2024, vilket...", does
 * not (nothing but a space, then a letter, on the far side).
 *
 * This two-sided check matters because a period/comma next to a quote's digit is otherwise
 * ambiguous: round 3's version of this check treated ANY `.`/`,` next to the quote's digit as
 * "still the same number", which correctly rejected a quote mid-decimal but ALSO wrongly rejected
 * an ordinary, correct quote that simply ends (or starts) right next to a number at a sentence or
 * clause boundary — exactly the common case in Riksdag prose, where a sentence constantly ends in
 * an amount or a year (code review round 4).
 */
function continuesIntoALargerNumber(text: string, boundaryIndex: number, step: 1 | -1): boolean {
  const boundaryChar = charAt(text, boundaryIndex);
  if (boundaryChar === undefined) return false;
  if (/\d/.test(boundaryChar)) return true;
  if (boundaryChar === '.' || boundaryChar === ',') {
    const further = charAt(text, boundaryIndex + step);
    return further !== undefined && /\d/.test(further);
  }
  return false;
}

/**
 * Whether `quote` is found verbatim in `text` (case-sensitive — a quote with different
 * capitalization than the source fails verification, same as a paraphrase would), after
 * whitespace-collapsing and thousands-space-normalizing both sides (`normalizeThousandsSpacing`
 * above). A quote shorter than `MIN_QUOTE_LENGTH`, measured AFTER whitespace-collapsing (so padding
 * cannot inflate a short quote past the floor), never verifies: a short fragment ("Riksdagen", a
 * single number) can be a verbatim substring of almost any document without actually supporting the
 * label.
 *
 * A quote whose first/last character is a digit must not land in the MIDDLE of a longer number in
 * `text` (code review round 3: a 40+ character quote still passed via plain `includes()` when it
 * was itself a genuine substring of a longer number — "15 miljarder..." inside "...0,15
 * miljarder...", "500 miljoner..." inside "...1 500 miljoner..."; both are real `unit_error`
 * shapes, the exact misread this bead's `MIN_QUOTE_LENGTH`/digit-normalization checks exist to
 * catch). Checked via `continuesIntoALargerNumber` above (round 4: a plain "is the neighbour a
 * digit/comma/period" check also rejected a quote that legitimately ends at an ordinary sentence or
 * clause boundary, since Riksdag prose constantly ends a sentence right after an amount or a year).
 * Every occurrence of the quote in the text is tried, not just the first, in case an earlier
 * occurrence fails the boundary check but a later one does not.
 *
 * Accepted, deliberate edge case: a quote like "15 miljarder" verifying inside a range such as
 * "1–15 miljarder" is allowed — the quoted number IS exactly "15", correctly bounded on both sides
 * (the dash is not a digit/decimal-continuation), so this is a correct match of a real number that
 * happens to be the upper end of a range, not the `unit_error` shape this function guards against.
 */
export function quoteFoundInText(quote: string, text: string): boolean {
  const collapsedQuote = collapseWhitespace(quote);
  if (collapsedQuote.length < MIN_QUOTE_LENGTH) return false;
  const normQuote = normalizeThousandsSpacing(collapsedQuote);
  const normText = normalizeThousandsSpacing(collapseWhitespace(text));
  if (normQuote.length === 0) return false;
  // A quote cut off right at a decimal separator ("... till 15,") is still a number quote: look
  // past one leading/trailing '.'/',' when deciding whether an edge is a digit.
  const lead = /^[.,]/.test(normQuote) ? 1 : 0;
  const trail = /[.,]$/.test(normQuote) ? 1 : 0;
  const startsWithDigit = /\d/.test(normQuote[lead] ?? '');
  const endsWithDigit = /\d/.test(normQuote[normQuote.length - 1 - trail] ?? '');

  let fromIndex = 0;
  for (;;) {
    const idx = normText.indexOf(normQuote, fromIndex);
    if (idx < 0) return false;
    const validStart =
      !startsWithDigit || !continuesIntoALargerNumber(normText, idx + lead - 1, -1);
    const validEnd =
      !endsWithDigit || !continuesIntoALargerNumber(normText, idx + normQuote.length - trail, 1);
    if (validStart && validEnd) return true;
    fromIndex = idx + 1;
  }
}
