/**
 * Outcome shape for `tools/process-submission.ts` (epic hemsida-fngu, bead hemsida-fngu.8) — the
 * single source of truth for what one orchestrator run decided, written to `--outcome-out` as JSON
 * and rendered into two different documents for two different audiences:
 *
 *  - `renderIssueComment` (Swedish, visitor-facing, epic S-7): what was checked, what passed, and
 *    exactly what failed in plain Swedish, plus the hidden `<!-- submission-key ... -->` and
 *    `<!-- submission-cost usd=... -->` markers (epic S-6/S-5) the calling workflow's daily-cap
 *    ledger and rejection-memory re-submission check read back later, and, as its last line, the
 *    `<!-- submission-outcome v1 ... -->` marker (`./outcome-marker.ts`) a status reader maps to a
 *    fixed Swedish sentence.
 *  - `renderPrBody` (English, code/PR-facing, epic S-7): "Closes #N", what changed, the drafter's
 *    own quote(s) (`quotes`, verbatim from the submitted document/source, never from `reasons`)
 *    and English justification (`note_en`, when the drafter gave one), the reviewer's verdict,
 *    spend and models. Ends with NO Claude attribution line (AGENTS.md: this tool's own PR-body
 *    output must never carry the session attribution line, even though the commits/PR for THIS
 *    bead itself do).
 *
 * `action: 'no_change' | 'revised'` (the `--revise` flow, `submission-review.yml`/hemsida-fngu.11):
 * `tools/process-submission.ts` produces these by re-running the ordinary pipeline (`./run.ts`
 * itself only ever reports `open_pr`/`reject`/`budget_exceeded`/`error`) and diffing the written
 * file against the PR branch's current HEAD — `no_change` when identical, `revised` otherwise.
 */
import { z } from 'zod';
import {
  renderOutcomeMarker,
  SOURCE_REJECT_REASONS,
  type OutcomeMarker,
  type OutcomeReason,
} from './outcome-marker.ts';
import { escapeHtml } from './untrusted.ts';

export const SUBMISSION_TYPES = ['evidence', 'promise'] as const;
export const submissionTypeSchema = z.enum(SUBMISSION_TYPES);

export const SUBMISSION_ACTIONS = [
  'open_pr',
  'reject',
  'budget_exceeded',
  'error',
  /** Only produced by `tools/process-submission.ts`'s `--revise` flow (hemsida-fngu.11). */
  'no_change',
  'revised',
] as const;
export const submissionActionSchema = z.enum(SUBMISSION_ACTIONS);
export type SubmissionAction = z.infer<typeof submissionActionSchema>;

/** Why a `reject` happened, as a stable code for the hidden outcome marker
 * (`./outcome-marker.ts`); `reasons` holds the Swedish detail. Set by `./run.ts` on every
 * rejection it produces; absent means `unspecified`. */
export const SUBMISSION_REJECT_REASONS = [
  'invalid_submission',
  'promise_not_found',
  'already_known',
  ...SOURCE_REJECT_REASONS,
  'evidence_not_supported',
  'promise_not_drafted',
  'review_not_confirmed',
  'technical_error',
] as const satisfies readonly OutcomeReason[];
export const submissionRejectReasonSchema = z.enum(SUBMISSION_REJECT_REASONS);
export type SubmissionRejectReason = z.infer<typeof submissionRejectReasonSchema>;

export const submissionFindingSchema = z.object({
  category: z.string(),
  severity: z.string(),
  detail: z.string(),
});
export type SubmissionFinding = z.infer<typeof submissionFindingSchema>;

export const submissionReviewSchema = z.object({
  decision: z.string().optional(),
  confidence: z.string().optional(),
  findings: z.array(submissionFindingSchema).default([]),
});
export type SubmissionReview = z.infer<typeof submissionReviewSchema>;

export const submissionOutcomeSchema = z.object({
  issue: z.number().int().positive(),
  /** Absent only when the issue body itself failed to parse (should not happen past the intake
   * workflow's own validation, but this tool re-parses defensively). */
  type: submissionTypeSchema.optional(),
  action: submissionActionSchema,
  /** Only meaningful for `action: 'reject'`: see `SUBMISSION_REJECT_REASONS`. */
  reject_reason: submissionRejectReasonSchema.optional(),
  promise_id: z.string().optional(),
  term: z.string().optional(),
  /** Repo-relative paths written this run — empty for every action except `open_pr`/`revised`. */
  files: z.array(z.string()).default([]),
  /** The epic S-6 `<!-- submission-key ... -->` marker value, computed from the raw submission so
   * it exists even when resolution/drafting/review never ran (e.g. a budget abort). May contain
   * submitter-controlled text (e.g. a raw URL); `renderIssueComment` HTML-escapes it before
   * embedding it in its marker (code review #367 finding #4). */
  submission_key: z.string().optional(),
  /** SWEDISH, one sentence each: why this action, one per failed step/document — this is the
   * visitor-facing wording `renderIssueComment` prints verbatim (escaped) in the issue comment.
   * May contain submitter-controlled text (e.g. a raw URL quoted back in a rejection reason), so
   * `renderIssueComment` HTML-escapes each entry before printing it. Never shown in the English
   * `renderPrBody` output (code review #367 finding #3: these used to leak into the English PR
   * body verbatim). */
  reasons: z.array(z.string()).default([]),
  /** The drafter's own verbatim quote(s) from the submitted document/source — ENGLISH-safe (a
   * quote is the document's own text, not submitter-authored prose), structured separately from
   * `reasons` so `renderPrBody` can show real evidence without reading Swedish-only text (code
   * review #367, blocking finding #1). Empty when the drafter step never ran or produced no quote
   * (e.g. an unverified `contradicts` label). */
  quotes: z.array(z.string()).default([]),
  /** A short ENGLISH justification from the drafter step, when it gave one (e.g. a new-promise
   * drafter's own `reason_en`) — the English-facing counterpart to a Swedish justification/reason,
   * never a translation of anything in `reasons`. */
  note_en: z.string().optional(),
  /** Internal, ENGLISH-only diagnostic for an `action: 'error'` outcome (an unexpected crash) —
   * e.g. the raw `err.message` from the top-level try/catch. NEVER rendered by `renderIssueComment`
   * (the public comment gets a fixed generic Swedish sentence instead, never this raw text — code
   * review #367, blocking finding #4) and not meant for `renderPrBody` either; it exists only so
   * the calling workflow's own escalation path (or a human) can see what actually went wrong. */
  error_en: z.string().optional(),
  spend: z.object({ cap_usd: z.number(), spent_usd: z.number() }),
  review: submissionReviewSchema.optional(),
  models: z.object({ drafter: z.string(), reviewer: z.string() }),
});
export type SubmissionOutcome = z.infer<typeof submissionOutcomeSchema>;

// ---------------------------------------------------------------------------
// Swedish issue comment (visitor-facing, epic S-7)
// ---------------------------------------------------------------------------

const SUBMISSION_KEY_MARKER = (key: string) => `<!-- submission-key ${key} -->`;
const SUBMISSION_COST_MARKER = (usd: number) => `<!-- submission-cost usd=${usd.toFixed(4)} -->`;

/** The hidden outcome marker for one orchestrator run (`./outcome-marker.ts`, which holds the
 * trust rules for reading it). */
export function outcomeMarkerFor(outcome: SubmissionOutcome): OutcomeMarker {
  switch (outcome.action) {
    case 'open_pr':
      return { state: 'proposal', reason: 'pr_opened' };
    case 'reject':
      return { state: 'rejected', reason: outcome.reject_reason ?? 'unspecified' };
    case 'budget_exceeded':
      return { state: 'needs_human', reason: 'cost_cap' };
    case 'error':
      return { state: 'needs_human', reason: 'technical_error' };
    case 'no_change':
      return { state: 'proposal', reason: 'no_change' };
    case 'revised':
      return { state: 'proposal', reason: 'revised' };
  }
}

function swedishActionHeadline(outcome: SubmissionOutcome): string {
  switch (outcome.action) {
    case 'open_pr':
      return 'Tack! Ditt inskick har granskats och ett förslag till ändring har skapats.';
    case 'reject':
      return 'Ditt inskick kunde inte godkännas automatiskt.';
    case 'budget_exceeded':
      return 'Granskningen av ditt inskick fick avbrytas (kostnadsgränsen nåddes). Inget har ändrats.';
    case 'error':
      return 'Ett tekniskt fel uppstod vid granskningen av ditt inskick. Inget har ändrats.';
    case 'no_change':
      return 'Inget nytt att granska: det befintliga förslaget gäller fortfarande.';
    case 'revised':
      return 'Förslaget har uppdaterats utifrån kommentaren.';
  }
}

/** Renders the Swedish issue comment: what was checked, what passed, exactly what failed, plus the
 * hidden `submission-key`/`submission-cost` markers the calling workflow reads back. */
export function renderIssueComment(outcome: SubmissionOutcome): string {
  const lines: string[] = [swedishActionHeadline(outcome), ''];

  if (outcome.action === 'open_pr' || outcome.action === 'revised') {
    lines.push(
      'En granskare (en annan AI-modell än den som skrev förslaget) har bedömt det som väl underbyggt.',
    );
  }
  if (outcome.reasons.length > 0) {
    lines.push('Detaljer:');
    // Escaped (code review #367 finding #4): a `reason` can quote back submitter-controlled text
    // (e.g. a raw submitted URL) verbatim. Unescaped, a `-->` in it would end this comment's own
    // `<!-- submission-key ... -->`/`<!-- submission-cost ... -->` markers early, letting
    // whatever follows render as literal content a naive bot-comment parser could mistake for a
    // forged marker (e.g. a fabricated `submission-cost`/`submission-confirm` value).
    for (const reason of outcome.reasons) lines.push(`- ${escapeHtml(reason)}`);
  }
  if (outcome.review && outcome.review.findings.length > 0) {
    lines.push('', 'Granskningens synpunkter:');
    // `category` comes from a model's structured output; escaped like `reasons` so it can never
    // carry a `<!--` that imitates one of the markers below.
    for (const f of outcome.review.findings) {
      lines.push(`- [${escapeHtml(f.category)}] ${f.detail}`);
    }
  }
  lines.push(
    '',
    `Kostnad: $${outcome.spend.spent_usd.toFixed(4)} av $${outcome.spend.cap_usd.toFixed(4)}.`,
  );
  // The submission key is built from raw submitter text too (`buildSubmissionKey`, `./run.ts`) and
  // is embedded INSIDE its own `<!-- submission-key ... -->` marker, so it is escaped before that
  // marker is built, not just before being printed as plain text.
  if (outcome.submission_key) {
    lines.push('', SUBMISSION_KEY_MARKER(escapeHtml(outcome.submission_key)));
  }
  lines.push(SUBMISSION_COST_MARKER(outcome.spend.spent_usd));
  // Always the last line (`./outcome-marker.ts`, rule 4).
  const marker = outcomeMarkerFor(outcome);
  lines.push(renderOutcomeMarker(marker.state, marker.reason));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// English PR body (code-facing, epic S-7)
// ---------------------------------------------------------------------------

/** Renders the English PR body for an `open_pr`/`revised` outcome: "Closes #N", what changed, the
 * drafter's own verbatim quote(s) (`outcome.quotes`) and English justification (`outcome.note_en`,
 * when given), the reviewer's verdict, spend and models. Deliberately ends with NO Claude
 * attribution line (AGENTS.md: this tool's own output must never carry one). */
export function renderPrBody(outcome: SubmissionOutcome): string {
  const lines: string[] = [`Closes #${outcome.issue}`, ''];
  lines.push(
    outcome.type === 'promise'
      ? `Adds a new ${outcome.promise_id ? `promise \`${outcome.promise_id}\`` : 'promise'} from a user submission.`
      : `Adds evidence to \`${outcome.promise_id ?? '(unknown)'}\` from a user submission.`,
  );
  if (outcome.files.length > 0) {
    lines.push('', 'Files changed:');
    for (const f of outcome.files) lines.push(`- \`${f}\``);
  }
  // `outcome.reasons` is Swedish, visitor-facing text (see its schema doc comment) — never copied
  // into this English PR body (code review #367 finding #3; this function used to do exactly
  // that under a "Drafter notes" heading). The structured `quotes`/`note_en` fields below are the
  // English-safe replacement (code review #367, blocking finding #1): the drafter's own verbatim
  // quote(s) from the document/source, and its own English justification, never a translation of
  // any Swedish text.
  if (outcome.quotes.length > 0) {
    lines.push('', 'Quote(s) the draft is based on:');
    for (const q of outcome.quotes) lines.push(`> ${q}`);
  }
  if (outcome.note_en) {
    lines.push('', `Drafter's justification: ${outcome.note_en}`);
  }
  if (outcome.review) {
    lines.push(
      '',
      `Reviewer verdict: ${outcome.review.decision ?? '(unknown)'} ` +
        `(confidence: ${outcome.review.confidence ?? '(unknown)'}).`,
    );
    if (outcome.review.findings.length > 0) {
      lines.push('', 'Reviewer findings:');
      for (const f of outcome.review.findings) {
        lines.push(`- [${f.severity}/${f.category}] ${f.detail}`);
      }
    }
  }
  lines.push(
    '',
    `Spend: $${outcome.spend.spent_usd.toFixed(4)} of $${outcome.spend.cap_usd.toFixed(4)}.`,
    `Models: drafter \`${outcome.models.drafter}\`, reviewer \`${outcome.models.reviewer}\`.`,
  );
  return lines.join('\n');
}
