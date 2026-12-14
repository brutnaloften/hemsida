/**
 * Report shape and markdown rendering for the data-PR review CLI (hemsida-bss6.3,
 * `tools/review-data-pr.ts`). `./types.ts`'s `reviewReportSchema`/`fileReviewSchema` (hemsida-bss6.1)
 * are the shared, minimal currency the free preflight checks and the billed judge pass around; this
 * module's `reviewRunReportSchema` is the RICHER shape this CLI actually writes to `--out` — one
 * entry per changed promise file with its base/head verdict, final decision and who decided it, cost
 * and findings, plus run-level totals and spend. This is deliberately the shape hemsida-bss6.4 (the
 * PR #326 eval) and hemsida-bss6.5 (the outcome policy, design D-7) are expected to read, so its
 * fields are documented here rather than re-derived by either later bead.
 */
import { z } from 'zod';
import { findingSchema, reviewStatusSchema, type ReviewStatus } from './types.ts';
import { reviewConfidenceSchema } from './judge.ts';

/** Who/what decided a file's outcome (design D-1/D-2): `preflight` means a hard finding made the
 * file indefensible before any model call; `judge` means the billed judge (cache hit or a real
 * call) decided it; `unjudged` means neither ever reached a decision (budget cap, a judge error) —
 * AGENTS.md's "prefer unassessed over a guess" applies here too, so this is never reported as
 * `defensible`. */
export const DECIDED_BY = ['preflight', 'judge', 'unjudged'] as const;
export const decidedBySchema = z.enum(DECIDED_BY);
export type DecidedBy = z.infer<typeof decidedBySchema>;

/** A file's final outcome. `unjudged` is a THIRD state, distinct from judge.ts's own narrower
 * `ReviewDecision` (`defensible` | `indefensible`): a file this run never managed to judge is never
 * reported as defensible, per the bead's design. */
export const FILE_DECISIONS = ['defensible', 'indefensible', 'unjudged'] as const;
export const fileDecisionSchema = z.enum(FILE_DECISIONS);
export type FileDecision = z.infer<typeof fileDecisionSchema>;

export const fileReviewResultSchema = z.strictObject({
  /** Repo-relative path, e.g. `src/data/2026-2030/promises/<id>.json`. */
  path: z.string().min(1),
  id: z.string().min(1),
  /** Absent for a newly added promise file (itself always a hard finding, see `./run.ts`). */
  base_verdict: z.string().optional(),
  head_verdict: z.string(),
  decision: fileDecisionSchema,
  decided_by: decidedBySchema,
  /** Every finding for this file (preflight's, confirmed/added by the judge, or both). */
  findings: z.array(findingSchema),
  /** Real spend attributed to this file this run; absent for a preflight decision or cache hit. */
  cost_usd: z.number().optional(),
  confidence: reviewConfidenceSchema.optional(),
  summary_en: z.string().optional(),
  /** Why the file is `unjudged`: `budget_exceeded`, or the judge's own error message. */
  error: z.string().optional(),
});
export type FileReviewResult = z.infer<typeof fileReviewResultSchema>;

export const spendSchema = z.strictObject({
  /** Absent for a run with no cap (should not happen outside a bug: `--max-cost` is required). */
  cap_usd: z.number().optional(),
  spent_usd: z.number(),
  remaining_usd: z.number().optional(),
});
export type Spend = z.infer<typeof spendSchema>;

export const reviewTotalsSchema = z.strictObject({
  /** Every path the base/head diff touched, promise files and everything else combined. */
  changed_paths: z.number(),
  reviewed_promise_files: z.number(),
  defensible: z.number(),
  indefensible: z.number(),
  unjudged: z.number(),
});
export type ReviewTotals = z.infer<typeof reviewTotalsSchema>;

/**
 * The full report this CLI writes to `--out` (design: "reviewed head SHA, base ref, rules hash,
 * template version, model, per-file {...}, PR-level findings, totals, status, spend").
 */
export const reviewRunReportSchema = z.strictObject({
  status: reviewStatusSchema,
  base_ref: z.string().min(1),
  head_sha: z.string().min(1),
  rules_hash: z.string().min(1),
  template_version: z.number(),
  judge_kind: z.string().min(1),
  model: z.string().min(1),
  files: z.array(fileReviewResultSchema),
  /** Findings about the PR as a whole, not tied to one promise file (hemsida-bss6.1's `runPrChecks`:
   * a disallowed changed path, a bad `freshness.json`/`reasoning-pending.json` edit). */
  pr_findings: z.array(findingSchema),
  totals: reviewTotalsSchema,
  spend: spendSchema,
});
export type ReviewRunReport = z.infer<typeof reviewRunReportSchema>;

export type ReviewOutcomeLabel = 'CLEAN' | 'FLAGGED' | 'INCOMPLETE';

/**
 * `INCOMPLETE` when the run itself did not finish cleanly (anything but `complete`) OR any file
 * could not be judged at all; `FLAGGED` when the run finished but found at least one indefensible
 * file or PR-level finding; `CLEAN` only when every file is defensible and there is nothing else to
 * report. This is the label the markdown header and hemsida-bss6.5's outcome policy both read.
 */
export function outcomeLabel(report: ReviewRunReport): ReviewOutcomeLabel {
  if (report.status !== 'complete' || report.totals.unjudged > 0) return 'INCOMPLETE';
  if (report.totals.indefensible > 0 || report.pr_findings.length > 0) return 'FLAGGED';
  return 'CLEAN';
}

/** Collapses internal whitespace/newlines and escapes a literal `|` (which would otherwise break a
 * markdown table row) so a finding's `detail` always renders as one well-formed table/list line. */
function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
}

/** The one finding a flagged file's table row shows: the first `hard` one (there is always at least
 * one for an `indefensible` file), falling back to the first finding of any severity. */
function leadFinding(result: FileReviewResult) {
  return result.findings.find((f) => f.severity === 'hard') ?? result.findings[0];
}

/** The machine-readable block appended to the markdown body (design: "so a later run can read it",
 * epic D-9): the outcome, status, head SHA, totals and a finding-category histogram across every
 * file AND PR-level finding, independent of severity. */
export interface MachineReadableSummary {
  outcome: ReviewOutcomeLabel;
  status: ReviewStatus;
  head_sha: string;
  totals: ReviewTotals;
  categories: Record<string, number>;
}

export function machineReadableSummary(report: ReviewRunReport): MachineReadableSummary {
  const categories: Record<string, number> = {};
  const bump = (category: string) => {
    categories[category] = (categories[category] ?? 0) + 1;
  };
  for (const f of report.files) for (const finding of f.findings) bump(finding.category);
  for (const finding of report.pr_findings) bump(finding.category);
  return {
    outcome: outcomeLabel(report),
    status: report.status,
    head_sha: report.head_sha,
    totals: report.totals,
    categories,
  };
}

/**
 * The PR-comment body a later bead (hemsida-bss6.5) posts as is: a header naming the outcome and
 * head SHA, a table of flagged files (category + one-line reason each), the unjudged and accepted
 * files, every minor finding, PR-level findings, spend against the cap, and a trailing fenced JSON
 * block with `machineReadableSummary`'s output. Pure and unit tested — no I/O.
 */
export function renderReviewMarkdown(report: ReviewRunReport): string {
  const outcome = outcomeLabel(report);
  const flagged = report.files.filter((f) => f.decision === 'indefensible');
  const unjudged = report.files.filter((f) => f.decision === 'unjudged');
  const accepted = report.files.filter((f) => f.decision === 'defensible');

  const lines: string[] = [`## DATA REVIEW: ${outcome} ${report.head_sha}`, ''];

  if (flagged.length > 0) {
    lines.push(
      // This tool never reverts anything itself (read-only, hemsida-bss6.3) — "reverted" here would
      // overclaim; hemsida-bss6.5's revert-and-reloop acts on this report, not this heading.
      `### Flagged, indefensible (${flagged.length})`,
      '',
      '| Path | Category | Reason |',
      '| --- | --- | --- |',
      ...flagged.map((f) => {
        const lead = leadFinding(f);
        return `| \`${f.path}\` | ${lead?.category ?? '-'} | ${lead ? oneLine(lead.detail) : '(no finding recorded)'} |`;
      }),
      '',
    );
  }

  if (unjudged.length > 0) {
    lines.push(
      `### Unjudged (${unjudged.length})`,
      '',
      'Never defensible: these need a re-run before this PR can be considered reviewed.',
      '',
      ...unjudged.map((f) => `- \`${f.path}\`${f.error ? `: ${oneLine(f.error)}` : ''}`),
      '',
    );
  }

  lines.push(
    `### Accepted (${accepted.length})`,
    '',
    accepted.length > 0 ? accepted.map((f) => `- \`${f.path}\``).join('\n') : 'None.',
    '',
  );

  const minor = report.files.flatMap((f) =>
    f.findings
      .filter((finding) => finding.severity === 'minor')
      .map((finding) => `- \`${f.path}\`: [${finding.category}] ${oneLine(finding.detail)}`),
  );
  lines.push(
    `### Minor findings (${minor.length})`,
    '',
    minor.length > 0 ? minor.join('\n') : 'None.',
    '',
  );

  lines.push(
    `### PR-level findings (${report.pr_findings.length})`,
    '',
    report.pr_findings.length > 0
      ? report.pr_findings
          .map((f) => `- [${f.severity}] ${f.category}: ${oneLine(f.detail)}`)
          .join('\n')
      : 'None.',
    '',
  );

  const spend = report.spend;
  const spendLine =
    spend.cap_usd !== undefined
      ? `Spend: $${spend.spent_usd.toFixed(4)} of a $${spend.cap_usd.toFixed(2)} cap` +
        (spend.remaining_usd !== undefined ? ` ($${spend.remaining_usd.toFixed(4)} left).` : '.')
      : `Spend: $${spend.spent_usd.toFixed(4)} (no cap recorded).`;
  lines.push('### Spend', '', spendLine, '');

  lines.push('```json', JSON.stringify(machineReadableSummary(report), null, 2), '```', '');

  return lines.join('\n');
}
