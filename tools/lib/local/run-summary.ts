/**
 * What a CI run of `tools/ingest-local.ts` says about each place: the job summary and PR body, and
 * the warning annotations (docs/local-ingest.md, "Weekly run in CI"). It uses only what the report
 * holds: places, URLs, counts and codes.
 */
import type { PlaceResult } from './ingest.ts';

export interface RunReport {
  term: string;
  mode: 'scheduled' | 'manual';
  places: (PlaceResult & { seconds: number })[];
  skipped: { place: string; reason: string }[];
  errors: { place: string; error: string }[];
}

/** Warnings about stored data that a person should look at: in the PR and in a local run. */
export const NOTABLE: ReadonlySet<string> = new Set([
  'documents_gone',
  'paragraph_lost_kept',
  'paragraph_removed',
  'paragraph_weaker_kept',
  'paragraph_weakened',
  'document_replaced',
  'meeting_withheld',
  'unknown_party',
  'file_not_understood',
]);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const cell = (text: string) => text.replaceAll('|', '\\|').replace(/\s+/g, ' ');

function placeOutcome(p: RunReport['places'][number], newFiles: ReadonlySet<string>): string {
  if (p.skipped) return `skipped: ${p.skipped}`;
  const added = p.written.filter((f) => newFiles.has(f)).length;
  const updated = p.written.length - added;
  const parts: string[] = [];
  if (p.stopped) {
    const status = p.stopped.status === undefined ? '' : ` ${p.stopped.status}`;
    parts.push(`**stopped** (${p.stopped.reason}${status})`);
  }
  if (p.leftOut) parts.push(`**left out**: ${p.leftOut}`);
  if (added > 0) parts.push(plural(added, 'new meeting'));
  if (updated > 0) parts.push(plural(updated, 'updated meeting'));
  if (p.failures.length > 0) parts.push(plural(p.failures.length, 'failure'));
  return parts.join(', ') || 'nothing new';
}

/** `newFiles` are the data files the run added, relative to the repository root. */
export function renderSummary(report: RunReport, newFiles: ReadonlySet<string>): string {
  const rows = [
    ...report.places.map((p) => ({
      place: p.place,
      outcome: placeOutcome(p, newFiles),
      requests: p.requests,
      time: `${p.seconds} s`,
    })),
    ...report.skipped.map((s) => ({
      place: s.place,
      outcome: `skipped (policy): ${s.reason}`,
      requests: 0,
      time: '-',
    })),
    ...report.errors.map((e) => ({
      place: e.place,
      outcome: `**failed**: ${e.error}`,
      requests: '-',
      time: '-',
    })),
  ].sort((a, b) => a.place.localeCompare(b.place));

  const lines = [
    `## Local ingest, ${report.term} (${report.mode})`,
    '',
    '| Place | Result | Requests | Time |',
    '| --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.place} | ${cell(r.outcome)} | ${r.requests} | ${r.time} |`),
  ];

  const models = report.places.map((p) => p.model).filter((m) => m !== undefined);
  const total = (key: 'filled' | 'asked' | 'failed' | 'notAsked' | 'costUsd') =>
    models.reduce((sum, m) => sum + m[key], 0);
  if (total('asked') + total('filled') + total('notAsked') > 0) {
    lines.push(
      '',
      `Model pass: ${plural(total('filled'), 'outcome')} read by the model (marked \`outcomeSource\`), ` +
        `${plural(total('asked'), 'call')} (${total('failed')} failed), ${total('notAsked')} not asked, ` +
        `about ${total('costUsd').toFixed(3)} USD.`,
    );
  }

  const details = report.places.flatMap((p) => [
    ...(p.stopped ? [`- ${p.place}: stopped at ${p.stopped.url}`] : []),
    ...p.failures.map((f) => `- ${p.place}: ${f.detail}: ${f.url}`),
    ...p.warnings
      .filter((w) => NOTABLE.has(w.code))
      .map((w) => {
        const what = [w.code, w.paragraph && `§ ${w.paragraph}`, w.date].filter(Boolean).join(' ');
        return `- ${p.place}: ${what}: ${w.meeting}`;
      }),
  ]);
  if (details.length > 0) lines.push('', '### To look at', '', ...details);
  return lines.join('\n') + '\n';
}

/** Escaping of a workflow command's message and, with `property`, of its parameters. */
function escape(text: string, property = false): string {
  const message = text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  return property ? message.replaceAll(':', '%3A').replaceAll(',', '%2C') : message;
}

const warning = (title: string, message: string) =>
  `::warning title=${escape(title, true)}::${escape(message)}`;

/** Warning annotations for places that were stopped, left out or (partly) failed. */
export function annotations(report: RunReport): string[] {
  const out: string[] = [];
  for (const p of report.places) {
    if (p.stopped) {
      const status = p.stopped.status === undefined ? '' : ` ${p.stopped.status}`;
      out.push(
        warning(
          `Stopped: ${p.place}`,
          `${p.stopped.reason}${status} at ${p.stopped.url}. The stop lasts this run only: ` +
            'if the site objects, set its hosts to ask-first or never before the next cron run.',
        ),
      );
    }
    if (p.leftOut) {
      out.push(warning(`Left out: ${p.place}`, `${p.leftOut}; none of its changes are in the PR`));
    }
    if (p.failures.length > 0) {
      out.push(
        warning(`Failures: ${p.place}`, `${plural(p.failures.length, 'failure')}, see the summary`),
      );
    }
  }
  for (const e of report.errors) out.push(warning(`Failed: ${e.place}`, e.error));
  return out;
}
