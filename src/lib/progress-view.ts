/**
 * View data for the Klart / Återstår / Motverkar lists in a promise page's verdict box (bead
 * hemsida-jpgr, docs/design/analys-page.md, "Promise page: the verdict box with Klart / Återstår").
 *
 * The lists are an optional field (`progress`, src/schema/progress.ts). A promise without it, with
 * a stale one (its `basis` no longer matches the promise) or with a verdict that has no lists gets
 * `undefined`, and the page renders the box exactly as it did before the field existed.
 */
import { isCurrent } from '@/schema/basis';
import { progressCiteId, type ProgressLine } from '@/schema/progress';
import type { Evidence, PromiseRecord } from '@/schema/promise';
import { formatDate } from '@/lib/start-page';

/** Verdicts that never show lists (mirrors NO_PROGRESS in src/schema/progress.ts). */
const NO_LISTS = new Set(['unassessed', 'no_evidence', 'not_assessable']);

/**
 * Id of an evidence entry's timeline item, so a list line can link to it on the same page:
 * `belagg-<dok_id>`, `belagg-budget-<kod>`, `belagg-statistik-<series>`. Undefined for agreement
 * entries, which a line never cites.
 */
export function evidenceAnchor(e: Evidence): string | undefined {
  const id = progressCiteId(e);
  if (id === undefined) return undefined;
  const slug = (s: string) => s.replace(/[^\p{L}\p{N}_-]+/gu, '-');
  if (e.kind === 'budget') return `belagg-budget-${slug(e.anslag.kod)}`;
  if (e.kind === 'statistic') return `belagg-statistik-${slug(e.series)}`;
  return `belagg-${slug(id)}`;
}

export interface CiteView {
  label: string;
  /** In-page link to the timeline entry. */
  href: string;
}

export interface LineView {
  text: string;
  cites: CiteView[];
}

export interface ListView {
  key: 'done' | 'remaining' | 'against';
  heading: string;
  lines: LineView[];
  /** Shown in place of the lines when there are none. */
  empty?: string;
  /** Shown after the lines (the in-force sentence of a fulfilled promise). */
  after?: string;
}

export interface ProgressView {
  /** Klart, then Återstår / Inte genomfört, side by side from `sm`. */
  columns: ListView[];
  /** Motverkar, full width under the columns, when it has lines. */
  against?: ListView;
}

export interface ProgressViewOptions {
  /** The promise's term has ended (`isTermEnded`): the remaining list is headed "Inte genomfört". */
  ended: boolean;
  /** Today's date (YYYY-MM-DD), for the in-force sentence of a fulfilled promise. */
  today: string;
  /** Display labels of the statistic series, by id. */
  seriesLabels?: Readonly<Record<string, string>>;
}

function citeLabel(e: Evidence, seriesLabels: Readonly<Record<string, string>>): string {
  if (e.kind === 'budget') return e.anslag.namn;
  if (e.kind === 'statistic') return seriesLabels[e.series] ?? e.series;
  if (e.kind === 'agreement') return e.source;
  return e.designation;
}

/** The ids of timeline entries that get an anchor: the first entry for each cite id. */
export function anchoredEvidence(evidence: readonly Evidence[]): Map<Evidence, string> {
  const out = new Map<Evidence, string>();
  const seen = new Set<string>();
  for (const e of evidence) {
    const a = evidenceAnchor(e);
    if (a === undefined || seen.has(a)) continue;
    seen.add(a);
    out.set(e, a);
  }
  return out;
}

/** The in-force sentence for a fulfilled promise whose law starts to apply after `today`. */
export function inForceSentence(evidence: readonly Evidence[], today: string): string | undefined {
  const ahead = evidence
    .filter((e) => e.kind === 'sfs' && e.relevance === 'full' && e.date > today)
    .map((e) => e.date)
    .sort();
  const last = ahead.at(-1);
  return last ? `Lagen börjar gälla den ${formatDate(last)}.` : undefined;
}

export function progressView(
  promise: PromiseRecord,
  { ended, today, seriesLabels = {} }: ProgressViewOptions,
): ProgressView | undefined {
  const progress = promise.progress;
  // `omitted`: no lists on purpose; the verdict box shows as it does without progress.
  if (!progress || progress.omitted || !isCurrent(promise, progress)) return undefined;
  const v = promise.verdict.value;
  if (NO_LISTS.has(v)) return undefined;

  const byId = new Map<string, Evidence>();
  for (const e of promise.evidence) {
    const id = progressCiteId(e);
    if (id !== undefined && !byId.has(id)) byId.set(id, e);
  }
  const line = (l: ProgressLine): LineView => ({
    text: l.text,
    cites: l.cites.flatMap((c) => {
      const e = byId.get(c);
      const anchor = e && evidenceAnchor(e);
      return e && anchor ? [{ label: citeLabel(e, seriesLabels), href: `#${anchor}` }] : [];
    }),
  });

  const done: ListView = {
    key: 'done',
    heading: 'Klart',
    lines: progress.done.map(line),
    empty: ended
      ? 'Dokumenten visar inget som genomfördes.'
      : 'Dokumenten visar inget som är genomfört ännu.',
  };
  const remaining: ListView = {
    key: 'remaining',
    heading: ended ? 'Inte genomfört' : 'Återstår',
    lines: progress.remaining.map(line),
  };
  if (v === 'fulfilled') {
    remaining.empty = 'Inget.';
    const after = inForceSentence(promise.evidence, today);
    if (after) remaining.after = after;
  }
  const against: ListView | undefined =
    progress.against.length > 0
      ? { key: 'against', heading: 'Motverkar', lines: progress.against.map(line) }
      : undefined;

  if (v === 'broken') {
    // Klart hidden when empty, Återstår hidden: the box leads with what works against the promise.
    return {
      columns: done.lines.length > 0 ? [done] : [],
      ...(against ? { against } : {}),
    };
  }
  return { columns: [done, remaining], ...(against ? { against } : {}) };
}
