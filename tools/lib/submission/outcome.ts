/**
 * Outcome shape for `tools/process-submission.ts` (epic hemsida-fngu, bead hemsida-fngu.8) — the
 * single source of truth for what one orchestrator run decided, written to `--outcome-out` as JSON
 * and rendered into two different documents for two different audiences:
 *
 *  - `renderIssueComment` (Swedish, visitor-facing, epic S-7): what was checked, what passed, and
 *    exactly what failed in plain Swedish, plus the hidden `<!-- submission-key ... -->` and
 *    `<!-- submission-cost usd=... -->` markers (epic S-6/S-5) the calling workflow's daily-cap
 *    ledger and rejection-memory re-submission check read back later.
 *  - `renderPrBody` (English, code/PR-facing, epic S-7): "Closes #N", what changed, the drafter's
 *    own quote/justification, the reviewer's verdict, spend and models. Ends with NO Claude
 *    attribution line (AGENTS.md: this tool's own PR-body output must never carry the session
 *    attribution line, even though the commits/PR for THIS bead itself do).
 *
 * `action: 'no_change' | 'revised'` (the `--revise` flow, used by the not-yet-built review workflow
 * hemsida-fngu.11) are reserved here but not yet produced by `./run.ts` — see hemsida-fngu.8's own
 * follow-up bead for `--revise` support.
 */
import { z } from 'zod';

export const SUBMISSION_TYPES = ['evidence', 'promise'] as const;
export const submissionTypeSchema = z.enum(SUBMISSION_TYPES);

export const SUBMISSION_ACTIONS = [
  'open_pr',
  'reject',
  'budget_exceeded',
  'error',
  /** Reserved for the `--revise` flow (not yet implemented, see this bead's follow-up). */
  'no_change',
  'revised',
] as const;
export const submissionActionSchema = z.enum(SUBMISSION_ACTIONS);
export type SubmissionAction = z.infer<typeof submissionActionSchema>;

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
  promise_id: z.string().optional(),
  term: z.string().optional(),
  /** Repo-relative paths written this run — empty for every action except `open_pr`/`revised`. */
  files: z.array(z.string()).default([]),
  /** The epic S-6 `<!-- submission-key ... -->` marker value, computed from the raw submission so
   * it exists even when resolution/drafting/review never ran (e.g. a budget abort). */
  submission_key: z.string().optional(),
  /** English, one sentence each: why this action, one per failed step/document. */
  reasons: z.array(z.string()).default([]),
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
    for (const reason of outcome.reasons) lines.push(`- ${reason}`);
  }
  if (outcome.review && outcome.review.findings.length > 0) {
    lines.push('', 'Granskningens synpunkter:');
    for (const f of outcome.review.findings) lines.push(`- [${f.category}] ${f.detail}`);
  }
  lines.push(
    '',
    `Kostnad: $${outcome.spend.spent_usd.toFixed(4)} av $${outcome.spend.cap_usd.toFixed(4)}.`,
  );
  if (outcome.submission_key) lines.push('', SUBMISSION_KEY_MARKER(outcome.submission_key));
  lines.push(SUBMISSION_COST_MARKER(outcome.spend.spent_usd));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// English PR body (code-facing, epic S-7)
// ---------------------------------------------------------------------------

/** Renders the English PR body for an `open_pr`/`revised` outcome: "Closes #N", what changed, the
 * drafter's own quote/justification, the reviewer's verdict, spend and models. Deliberately ends
 * with NO Claude attribution line (AGENTS.md: this tool's own output must never carry one). */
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
  if (outcome.reasons.length > 0) {
    lines.push('', 'Drafter notes:');
    for (const reason of outcome.reasons) lines.push(`- ${reason}`);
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
