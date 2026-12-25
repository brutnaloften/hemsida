/**
 * Dependency-free home of the quote-length floor shared by the relabel judge
 * (`./data-review/retry-judge.ts`, which re-exports it) and the submission issue parser
 * (`./submission/issue.ts`). Kept in a leaf module with no imports so the parser stays portable to
 * a Cloudflare Worker (docs/design/submission-flow.md, section 4.2 item 1).
 */

/** A quote shorter than this cannot establish a `match`/`partial` label on its own (the prompt asks
 * for "about 40-400 characters"; code review round 1 on this bead: with no lower bound, a one-word
 * "quote" like "Riksdagen" verifies against almost any document, including one that actually
 * REJECTS the promise — see the `false_decision_claim` repro in the review comment). Measured AFTER
 * `collapseWhitespace` (round 3: measuring the raw, un-collapsed quote let padding — repeated
 * spaces, a newline, a run of non-breaking spaces — inflate a real 9-character quote like
 * "Riksdagen" past the floor, since the padding vanishes for the actual substring match anyway). */
export const MIN_QUOTE_LENGTH = 40;
