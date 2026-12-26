/**
 * View data for the Klart / Återstår / Motverkar lists in a promise page's verdict box (bead
 * hemsida-jpgr, docs/design/analys-page.md, "Promise page: the verdict box with Klart / Återstår").
 *
 * The lists are an optional field (`progress`, src/schema/progress.ts). A promise without it, with
 * a stale one (its `basis` no longer matches the promise) or with lists the page does not show gets
 * `undefined`, and the page renders the box exactly as it did before the field existed. The page
 * shows them only when part of the promise is decided and part is not (`shownProgressLists`,
 * hemsida-144y); a record written under the earlier, wider rules stays valid and shows nothing.
 */
import { isCurrent } from '@/schema/basis';
import { progressCiteId, shownProgressLists, type ProgressLine } from '@/schema/progress';
import type { Evidence, PromiseRecord } from '@/schema/promise';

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
  /** Display labels of the statistic series, by id. */
  seriesLabels?: Readonly<Record<string, string>>;
  /** When the promise was made (its source's date): earlier documents are not a decided part. */
  promiseDate?: string;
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

export function progressView(
  promise: PromiseRecord,
  { ended, seriesLabels = {}, promiseDate }: ProgressViewOptions,
): ProgressView | undefined {
  const progress = promise.progress;
  // `omitted`: no lists on purpose; the verdict box shows as it does without progress.
  if (!progress || progress.omitted || !isCurrent(promise, progress)) return undefined;
  const shown = shownProgressLists({ ...promise, progress }, { promiseDate });
  if (!shown) return undefined;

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

  const done: ListView = { key: 'done', heading: 'Klart', lines: shown.done.map(line) };
  const remaining: ListView = {
    key: 'remaining',
    heading: ended ? 'Inte genomfört' : 'Återstår',
    lines: shown.remaining.map(line),
  };
  const against: ListView | undefined =
    shown.against.length > 0
      ? { key: 'against', heading: 'Motverkar', lines: shown.against.map(line) }
      : undefined;
  return { columns: [done, remaining], ...(against ? { against } : {}) };
}
