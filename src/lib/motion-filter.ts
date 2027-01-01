/**
 * The motion list: its rows, filters, sort and their (de)serialisation to the URL query string.
 * Pure functions so they can be tested without a DOM. Params: q, parti, svar, sortera.
 */
import type { ResultTone } from '@/lib/decision-text';
import { PARTIES } from '@/schema/promise';

type Party = (typeof PARTIES)[number];

export const MOTION_PAGE_SIZE = 50;

/**
 * How the Riksdag answers a motion as a whole: every yrkande rejected, every one adopted, at least
 * one adopted in whole or part. With none adopted: still to be decided if any yrkande is, otherwise
 * some answer is missing from the Riksdag's open data.
 */
export const MOTION_RESULTS = ['avslas', 'bifalls', 'delvis', 'oavgjort', 'saknas'] as const;
export type MotionResult = (typeof MOTION_RESULTS)[number];

export const MOTION_RESULT_LABELS: Record<MotionResult, string> = {
  avslas: 'Avslås',
  bifalls: 'Bifalls',
  delvis: 'Bifalls delvis',
  oavgjort: 'Svar återstår',
  saknas: 'Svar saknas',
};

export const MOTION_RESULT_TONES: Record<MotionResult, ResultTone> = {
  avslas: 'no',
  bifalls: 'yes',
  delvis: 'mixed',
  oavgjort: 'neutral',
  saknas: 'neutral',
};

/** One motion in the list, as served in `<term>/motioner.json`. */
export interface MotionRowData {
  id: string;
  title: string;
  /** `<rm>:<number>`. */
  designation: string;
  /** The Riksdag's title, when `title` is our "Följdmotion från …". */
  formal?: string;
  parties: Party[];
  /** The day the motion was filed. */
  filed: string;
  result: MotionResult;
  /** What the row says of the answer. */
  label: string;
  /** Yrkanden per answer, when they do not all have the same. */
  counts?: [label: string, count: number][];
  /** Number of yrkanden. */
  yrkanden: number;
  /** The decision that answers it, or how many do. */
  decision?: string;
  /** Number of linked promises. */
  promises: number;
  /** Searchable text that is not shown in the list. */
  text: string;
}

export const motionCount = (n: number) =>
  `${n.toLocaleString('sv-SE')} ${n === 1 ? 'motion' : 'motioner'}`;

/** Chosen list order; '' is the default (best match while searching, otherwise newest first). */
export const MOTION_SORTS = ['senaste', 'aldst', 'loften'] as const;
export type MotionSort = '' | (typeof MOTION_SORTS)[number];

export interface MotionFilters {
  q: string;
  /** Party code in lower case. */
  party: '' | Lowercase<Party>;
  result: '' | MotionResult;
  sort: MotionSort;
}

export const EMPTY_FILTERS: MotionFilters = { q: '', party: '', result: '', sort: '' };

export const partyParam = (party: Party) => party.toLowerCase() as Lowercase<Party>;

/** Parse a query string; unknown or invalid values are ignored so stale links still work. */
export function parseFilters(search: string): MotionFilters {
  const p = new URLSearchParams(search);
  return {
    q: p.get('q') ?? '',
    party: PARTIES.map(partyParam).find((v) => v === p.get('parti')) ?? '',
    result: MOTION_RESULTS.find((v) => v === p.get('svar')) ?? '',
    sort: MOTION_SORTS.find((v) => v === p.get('sortera')) ?? '',
  };
}

/** Serialise to a query string (with leading `?`, or empty when nothing is set). */
export function serializeFilters(f: MotionFilters): string {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.party) p.set('parti', f.party);
  if (f.result) p.set('svar', f.result);
  if (f.sort) p.set('sortera', f.sort);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function hasActiveFilters(f: MotionFilters): boolean {
  return f.q.trim() !== '' || f.party !== '' || f.result !== '';
}

export function matchesFilters(row: MotionRowData, f: MotionFilters): boolean {
  return (
    (f.party === '' || row.parties.some((p) => partyParam(p) === f.party)) &&
    (f.result === '' || row.result === f.result)
  );
}

/** Newest first; the motion number orders the motions of one day. */
export function newestFirst(a: MotionRowData, b: MotionRowData): number {
  return b.filed.localeCompare(a.filed) || a.id.localeCompare(b.id, 'sv', { numeric: true });
}

const compare: Record<Exclude<MotionSort, ''>, (a: MotionRowData, b: MotionRowData) => number> = {
  senaste: newestFirst,
  aldst: (a, b) => newestFirst(b, a),
  loften: (a, b) => b.promises - a.promises || newestFirst(a, b),
};

export function searchText(row: MotionRowData): string {
  return [row.title, row.formal ?? '', row.designation, row.decision ?? '', row.text]
    .join(' ')
    .toLocaleLowerCase('sv');
}

/**
 * Does the text hold the word? A number must not be cut out of a longer one: "276" is not in
 * "2023/24:2761", and "2:1" is not in "12:10".
 */
function wordTest(word: string): (text: string) => boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const before = /^\d/.test(word) ? '(?<!\\d)' : '';
  const after = /\d$/.test(word) ? '(?!\\d)' : '';
  const re = new RegExp(before + escaped + after);
  return (text) => re.test(text);
}

/**
 * Rows matching the query and the filters. Every word of the query must be in the row, letter for
 * letter, as on the decision list, but a number only as a whole number. Without a chosen sort: rows
 * with every word in the title first when there is a query, otherwise row order (newest first).
 * `haystack` is `rows.map(searchText)`, passed in so the caller can memoise it.
 */
export function searchRows(
  rows: readonly MotionRowData[],
  haystack: readonly string[],
  f: MotionFilters,
): MotionRowData[] {
  // "Mot. 2023/24:2761" and "prop. 2023/24:28" are how the site writes the designations.
  const q = f.q.toLocaleLowerCase('sv').replace(/^\s*(mot|prop)\./, '');
  const words = q.split(/\s+/).filter(Boolean);
  const tests = words.map(wordTest);
  const found = rows.filter(
    (r, i) => tests.every((has) => has(haystack[i]!)) && matchesFilters(r, f),
  );
  if (f.sort) return found.sort(compare[f.sort]);
  if (words.length === 0) return found;
  const rank = (r: MotionRowData) => {
    const title = `${r.title} ${r.formal ?? ''}`.toLocaleLowerCase('sv');
    return tests.every((has) => has(title)) ? 0 : 1;
  };
  return found.sort((a, b) => rank(a) - rank(b));
}

export interface MotionListCounts {
  total: number;
  withPromises: number;
}

export function countRows(rows: readonly Pick<MotionRowData, 'promises'>[]): MotionListCounts {
  return { total: rows.length, withPromises: rows.filter((r) => r.promises > 0).length };
}

/** The parties with a motion in the list, in the canonical party order. */
export function partiesIn(rows: readonly Pick<MotionRowData, 'parties'>[]): Party[] {
  const found = new Set(rows.flatMap((r) => r.parties));
  return PARTIES.filter((p) => found.has(p));
}

/** The answers that occur in the list, in the order of the filter. */
export function resultsIn(rows: readonly Pick<MotionRowData, 'result'>[]): MotionResult[] {
  const found = new Set(rows.map((r) => r.result));
  return MOTION_RESULTS.filter((r) => found.has(r));
}
