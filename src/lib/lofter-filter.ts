/**
 * Filter state of the Löften page and its (de)serialisation to the URL query string.
 * Pure functions so they can be tested without a DOM. Params: q, parti, omrade,
 * bedomning, overenskommelse (repeatable where several values are allowed), sortera.
 */
import type uFuzzy from '@leeoniya/ufuzzy';
import { AGREEMENT_OUTCOMES, PARTIES, VERDICTS, VERDICT_LABELS } from '@/schema/promise';
import type { AgreementOutcome } from '@/schema/promise';
import { partyName } from '@/lib/promise-labels';
import { AREAS } from '@/schema/areas';

type Verdict = (typeof VERDICTS)[number];

export const LOFTER_PAGE_SIZE = 50;

/** Chosen list order; '' is the default (best match while searching, otherwise by title). */
export const LOFTER_SORTS = ['titel', 'omrade', 'bedomning'] as const;
export type LofterSort = '' | (typeof LOFTER_SORTS)[number];

export interface LofterFilters {
  sort: LofterSort;
  q: string;
  parties: string[];
  area: string;
  verdicts: Verdict[];
  outcomes: AgreementOutcome[];
}

export const EMPTY_FILTERS: LofterFilters = {
  q: '',
  parties: [],
  area: '',
  verdicts: [],
  outcomes: [],
  sort: '',
};

export interface FilterableRow {
  parties: readonly string[];
  area: string;
  verdict: Verdict;
  outcome?: AgreementOutcome;
}

/** One promise in the Löften list, as served in `<term>/lofter.json`. */
export interface LofterRow extends FilterableRow {
  id: string;
  title: string;
  parties: string[];
  /** Page of the source document the promise was taken from. */
  page?: number;
  /** What the AI tag on the row marks (see aiTagKind); left out when there is no tag. */
  aiTag?: 'verdict' | 'text';
  /** Searchable text that is not shown in the list: description, keywords, committee, type. */
  text: string;
}

/** Text the fuzzy search runs over, composed in the browser so it is not sent twice. */
export function searchText(row: LofterRow): string {
  return [
    row.title,
    row.text,
    row.parties.map((c) => `${c} ${partyName(c)}`).join(' '),
    row.area,
    VERDICT_LABELS[row.verdict],
  ].join(' ');
}

export interface LofterCounts {
  party: Record<string, number>;
  verdict: Record<string, number>;
  outcome: Record<string, number>;
}

/** Number of rows per filter option. */
export function countOptions(rows: readonly FilterableRow[]): LofterCounts {
  const counts: LofterCounts = { party: {}, verdict: {}, outcome: {} };
  const add = (group: Record<string, number>, key: string) => {
    group[key] = (group[key] ?? 0) + 1;
  };
  for (const r of rows) {
    for (const p of r.parties) add(counts.party, p);
    add(counts.verdict, r.verdict);
    if (r.outcome) add(counts.outcome, r.outcome);
  }
  return counts;
}

/** Keep only values from the allowed list, in the list's order; unknown values are dropped. */
function pick<T extends string>(values: string[], allowed: readonly T[]): T[] {
  return allowed.filter((a) => values.includes(a));
}

/** Parse a query string; unknown or invalid values are ignored so stale links still work. */
export function parseFilters(search: string): LofterFilters {
  const p = new URLSearchParams(search);
  const area = p.get('omrade') ?? '';
  return {
    q: p.get('q') ?? '',
    parties: pick(p.getAll('parti'), PARTIES),
    area: (AREAS as readonly string[]).includes(area) ? area : '',
    verdicts: pick(p.getAll('bedomning'), VERDICTS),
    outcomes: pick(p.getAll('overenskommelse'), AGREEMENT_OUTCOMES),
    sort: LOFTER_SORTS.find((s) => s === p.get('sortera')) ?? '',
  };
}

/** Serialise to a query string (with leading `?`, or empty when no filter is set). */
export function serializeFilters(f: LofterFilters): string {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set('q', f.q.trim());
  for (const v of f.parties) p.append('parti', v);
  if (f.area) p.set('omrade', f.area);
  for (const v of f.verdicts) p.append('bedomning', v);
  for (const v of f.outcomes) p.append('overenskommelse', v);
  if (f.sort) p.set('sortera', f.sort);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function hasActiveFilters(f: LofterFilters): boolean {
  return (
    f.q.trim() !== '' ||
    f.parties.length > 0 ||
    f.area !== '' ||
    f.verdicts.length > 0 ||
    f.outcomes.length > 0
  );
}

/** Non-text filters; each group is OR within itself and AND across groups. */
export function matchesFilters(row: FilterableRow, f: LofterFilters): boolean {
  return (
    (f.parties.length === 0 || row.parties.some((p) => f.parties.includes(p))) &&
    (f.area === '' || row.area === f.area) &&
    (f.verdicts.length === 0 || f.verdicts.includes(row.verdict)) &&
    (f.outcomes.length === 0 || (row.outcome !== undefined && f.outcomes.includes(row.outcome)))
  );
}

const compare: Record<Exclude<LofterSort, ''>, (a: LofterRow, b: LofterRow) => number> = {
  titel: (a, b) => a.title.localeCompare(b.title, 'sv'),
  omrade: (a, b) => a.area.localeCompare(b.area, 'sv'),
  bedomning: (a, b) => VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict),
};

/**
 * Rows matching the filters. Without a chosen sort: best text match first when there is a query,
 * otherwise in row order. A chosen sort keeps that order among equal rows.
 * `haystack` is `rows.map(searchText)`, passed in so the caller can memoise it.
 */
export function searchRows(
  fuzzy: uFuzzy,
  rows: readonly LofterRow[],
  haystack: string[],
  f: LofterFilters,
): LofterRow[] {
  const q = f.q.trim();
  let ordered: readonly LofterRow[] = rows;
  if (q) {
    const [idxs, info, order] = fuzzy.search(haystack, q);
    const hits = info && order ? order.map((i) => info.idx[i]!) : (idxs ?? []);
    ordered = hits.map((i) => rows[i]!);
  }
  const matched = ordered.filter((r) => matchesFilters(r, f));
  return f.sort ? matched.sort(compare[f.sort]) : matched;
}

/** Toggle a value in a list, keeping the list free of duplicates. */
export function toggleValue<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}
