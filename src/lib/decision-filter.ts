/**
 * The decision list: its rows, filters, sort and their (de)serialisation to the URL query string.
 * Pure functions so they can be tested without a DOM. Params: q, loften, omrostning, utskott,
 * sortera.
 */
import type uFuzzy from '@leeoniya/ufuzzy';
import type { Decision, VoteRow } from '@/schema/decision';
import { COMMITTEE_NAMES, type PARTIES } from '@/schema/promise';

type Party = (typeof PARTIES)[number];

export const DECISION_PAGE_SIZE = 50;

/** One decision in the list, as served in `<term>/beslut.json`. */
export interface DecisionRowData {
  id: string;
  title: string;
  /** The day the chamber decides. */
  date: string;
  /** Committee code. */
  committee: string;
  /** `<rm>:<beteckning>`. */
  designation: string;
  outcome: Decision['outcome'];
  /** Number of linked promises. */
  promises: number;
  /** The main point's vote, when it has one. */
  totals?: VoteRow;
  /** The parties on each side of the main vote: yes, no, abstain. */
  sides?: [Party[], Party[], Party[]];
  /** What the tally needs said about it, when a yes there is not the result. */
  note?: string;
  /** Number of points the chamber votes on. */
  votes: number;
  /** Every point is decided without a vote. */
  quiet?: true;
  /** In at least one vote the parties do not all vote the same way. */
  split?: true;
  /** Searchable text that is not shown in the list: the proposals handled. */
  text: string;
}

/** What the row says instead of a tally. */
export function noTallyText(row: Pick<DecisionRowData, 'votes' | 'quiet'>): string {
  if (row.quiet) return 'Utan omröstning';
  if (row.votes === 0) return 'Ingen omröstning i riksdagens öppna data';
  return row.votes === 1 ? '1 omröstning i ärendet' : `${row.votes} omröstningar i ärendet`;
}

export const PROMISE_FILTERS = ['med', 'utan'] as const;
export const VOTE_FILTERS = ['olika', 'utan'] as const;
/** Chosen list order; '' is the default (best match while searching, otherwise newest first). */
export const DECISION_SORTS = ['senaste', 'aldst', 'loften', 'titel'] as const;

export type DecisionSort = '' | (typeof DECISION_SORTS)[number];

export interface DecisionFilters {
  q: string;
  promises: '' | (typeof PROMISE_FILTERS)[number];
  vote: '' | (typeof VOTE_FILTERS)[number];
  committee: string;
  sort: DecisionSort;
}

export const EMPTY_FILTERS: DecisionFilters = {
  q: '',
  promises: '',
  vote: '',
  committee: '',
  sort: '',
};

/** Parse a query string; unknown or invalid values are ignored so stale links still work. */
export function parseFilters(search: string): DecisionFilters {
  const p = new URLSearchParams(search);
  const committee = p.get('utskott') ?? '';
  return {
    q: p.get('q') ?? '',
    promises: PROMISE_FILTERS.find((v) => v === p.get('loften')) ?? '',
    vote: VOTE_FILTERS.find((v) => v === p.get('omrostning')) ?? '',
    committee: Object.hasOwn(COMMITTEE_NAMES, committee) ? committee : '',
    sort: DECISION_SORTS.find((v) => v === p.get('sortera')) ?? '',
  };
}

/** Serialise to a query string (with leading `?`, or empty when nothing is set). */
export function serializeFilters(f: DecisionFilters): string {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.promises) p.set('loften', f.promises);
  if (f.vote) p.set('omrostning', f.vote);
  if (f.committee) p.set('utskott', f.committee);
  if (f.sort) p.set('sortera', f.sort);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function hasActiveFilters(f: DecisionFilters): boolean {
  return f.q.trim() !== '' || f.promises !== '' || f.vote !== '' || f.committee !== '';
}

export function matchesFilters(row: DecisionRowData, f: DecisionFilters): boolean {
  return (
    (f.promises === '' || row.promises > 0 === (f.promises === 'med')) &&
    (f.vote === '' || (f.vote === 'olika' ? row.split === true : row.quiet === true)) &&
    (f.committee === '' || row.committee === f.committee)
  );
}

/** Newest first; the designation orders the decisions of one day. */
export function newestFirst(a: DecisionRowData, b: DecisionRowData): number {
  return (
    b.date.localeCompare(a.date) ||
    a.designation.localeCompare(b.designation, 'sv', { numeric: true })
  );
}

const compare: Record<
  Exclude<DecisionSort, ''>,
  (a: DecisionRowData, b: DecisionRowData) => number
> = {
  senaste: newestFirst,
  aldst: (a, b) => newestFirst(b, a),
  loften: (a, b) => b.promises - a.promises || newestFirst(a, b),
  titel: (a, b) => a.title.localeCompare(b.title, 'sv') || newestFirst(a, b),
};

export function searchText(row: DecisionRowData): string {
  return [
    row.title,
    row.designation,
    row.committee,
    COMMITTEE_NAMES[row.committee] ?? '',
    row.text,
  ].join(' ');
}

/**
 * Rows matching the filters. Without a chosen sort: best text match first when there is a query,
 * otherwise in row order (newest first). `haystack` is `rows.map(searchText)`, passed in so the
 * caller can memoise it.
 */
export function searchRows(
  fuzzy: uFuzzy,
  rows: readonly DecisionRowData[],
  haystack: string[],
  f: DecisionFilters,
): DecisionRowData[] {
  const q = f.q.trim();
  let ordered: readonly DecisionRowData[] = rows;
  if (q) {
    const [idxs, info, order] = fuzzy.search(haystack, q);
    const hits = info && order ? order.map((i) => info.idx[i]!) : (idxs ?? []);
    ordered = hits.map((i) => rows[i]!);
  }
  const matched = ordered.filter((r) => matchesFilters(r, f));
  return f.sort ? matched.sort(compare[f.sort]) : matched;
}

export interface DecisionCounts {
  total: number;
  withPromises: number;
}

export function countRows(rows: readonly Pick<DecisionRowData, 'promises'>[]): DecisionCounts {
  return { total: rows.length, withPromises: rows.filter((r) => r.promises > 0).length };
}

/** The committees that have a decision in the list, by name. */
export function committeeOptions(
  rows: readonly Pick<DecisionRowData, 'committee'>[],
): { value: string; label: string }[] {
  return [...new Set(rows.map((r) => r.committee))]
    .map((value) => ({ value, label: COMMITTEE_NAMES[value] ?? value }))
    .sort((a, b) => a.label.localeCompare(b.label, 'sv'));
}
