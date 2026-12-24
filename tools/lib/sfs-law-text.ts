/**
 * Laws the link-driven SFS step never reaches (hemsida-nha5): the laws of budget and
 * ändringsbudget bills, and the laws of propositions no promise links. `judge-sfs` only plans
 * (promise, law) pairs for propositions already in a promise's evidence, and a budget bill is rarely
 * linked (the store's text of its main document is an errata sheet or a chapter list with no law
 * text). This module picks those laws out of the SFS store, finds the law's own PDF on
 * svenskforfattningssamling.se, and proposes (promise, law) candidates from the law text by keyword,
 * for `judge-sfs --outside-laws` to judge on the law's own text. Free of I/O so it is testable.
 * See docs/riksdag-linking.md, "Laws outside linked propositions".
 */

import type { SfsLaw, SfsStore } from './sfs-register.ts';

/** The store fields this module needs from a riksdag store document. */
export interface PropDoc {
  dok_id: string;
  doktyp: string;
  rm: string;
  beteckning: string;
  titel?: string | null | undefined;
}

/**
 * A budget bill (`Prop. rm:1`, every utgiftsområde document of it), an ändringsbudget, or the
 * ekonomiska vårpropositionen. Their laws are the ones the link step misses most.
 */
export function isBudgetBill(d: PropDoc): boolean {
  if (d.doktyp !== 'prop') return false;
  if (d.beteckning === '1' && /budgetproposition/i.test(d.titel ?? '')) return true;
  return /ändringsbudget|ekonomiska vårproposition/i.test(d.titel ?? '');
}

export type LawScope = 'budget' | 'unlinked' | 'all-outside' | 'all';
export const LAW_SCOPES: readonly LawScope[] = ['budget', 'unlinked', 'all-outside', 'all'];

/** The first calendar year of a term id such as `2018-2022`. */
export function termStartYear(term: string): number {
  const m = /^(\d{4})-\d{4}$/.exec(term);
  if (!m) throw new Error(`not a term id: ${term}`);
  return Number(m[1]);
}

/**
 * True when the act's SFS number is from a year before the term began, so it was issued before
 * the term and cannot deliver a promise of it. The SFS register lists such acts under a term's
 * propositions when a law of the term repeals them (e.g. the old coin ordinances that Prop.
 * 2020/21:127 repealed); svenskforfattningssamling.se has no page for most of them.
 */
export function predatesTerm(law: Pick<SfsLaw, 'sfs'>, startYear: number): boolean {
  return Number(law.sfs.split(':')[0]) < startYear;
}

/**
 * Keys of the laws in scope: `budget` = every law of a budget bill; `unlinked` = every law none of
 * whose propositions is evidence on any promise of the term; `all-outside` = both; `all` = every law
 * of the term (a whole-corpus recall screen, hemsida-sxt4.29). Acts whose SFS
 * year is before `termStartYear` (`termStartYear(term)`) are never in scope (`predatesTerm`). Sorted.
 */
export function lawsInScope(
  sfs: Pick<SfsStore, 'laws'>,
  props: readonly PropDoc[],
  linkedProps: ReadonlySet<string>,
  scope: LawScope,
  startYear: number,
): string[] {
  const budget = new Set(props.filter(isBudgetBill).map((d) => d.dok_id));
  const out: string[] = [];
  for (const [key, law] of Object.entries(sfs.laws)) {
    if (predatesTerm(law, startYear)) continue;
    const isBudget = law.props.some((p) => budget.has(p));
    const isUnlinked = !law.props.some((p) => linkedProps.has(p));
    if (
      (scope === 'budget' && isBudget) ||
      (scope === 'unlinked' && isUnlinked) ||
      (scope === 'all-outside' && (isBudget || isUnlinked)) ||
      scope === 'all'
    ) {
      out.push(key);
    }
  }
  return out.sort();
}

/**
 * The PDF of the act from its svenskforfattningssamling.se page (`/doc/<nr>.html` links
 * `../sites/default/files/sfs/<yyyy-mm>/SFS<yyyy>-<nr>.pdf`, or for some acts republished in 2024
 * `../sites/default/files/regulations/<yyyy-mm>/SFS<yyyy>-<nr>.pdf`), as an absolute URL; null when
 * the page has no such link.
 */
export function sfsPdfUrl(html: string, pageUrl: string): string | null {
  const m = /href="([^"]*\/(?:sfs|regulations)\/[^"]*\.pdf)"/i.exec(html);
  return m ? new URL(m[1]!, pageUrl).toString() : null;
}

/**
 * The law's own text from the per-page PDF text: pages joined, whitespace collapsed, the
 * repeated page furniture ("SFS 2024:1234 Publicerad den ...") kept as it is (short and harmless).
 */
export function lawTextFromPages(pages: readonly string[]): string {
  return pages
    .map((p) => p.normalize('NFKC').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** A crude Swedish stem: the word lower-cased, cut to at most `len - 2` letters but never under 5. */
function stem(word: string): string {
  const w = word.toLowerCase();
  return w.length <= 6 ? w : w.slice(0, Math.max(5, w.length - 2));
}

/** Words of a keyword phrase that carry meaning (four letters or more, not a stop word). */
const STOP = new Set(['inom', 'samt', 'eller', 'för', 'från', 'till', 'över', 'under', 'genom']);
function contentWords(phrase: string): string[] {
  return (phrase.toLowerCase().match(/[a-zåäöéü]+/g) ?? []).filter(
    (w) => w.length >= 4 && !STOP.has(w),
  );
}

/**
 * Keywords that are too generic to propose a law (every tax law mentions skatt): a
 * hit on one of these never counts, alone or next to other hits (`lawCandidates`).
 */
const GENERIC = new Set(
  [
    'skatt',
    'skatter',
    'lag',
    'lagen',
    'lagstiftning',
    'ändring',
    'regler',
    'kommun',
    'kommuner',
  ].map(stem),
);

/**
 * Does `text` (lower-cased) contain every content word of the keyword phrase, each as a word start
 * with the word's stem (so "befogenheter" also matches "befogenhet")?
 */
export function keywordHits(lowerText: string, phrase: string): boolean {
  const words = contentWords(phrase);
  if (words.length === 0) return false;
  return words.every((w) => {
    const s = stem(w);
    const re = new RegExp(`(^|[^a-zåäöéü])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    return re.test(lowerText);
  });
}

export interface CandidatePromise {
  id: string;
  keywords: readonly string[];
}

export interface LawCandidate {
  promise_id: string;
  /** `sfs-2024-1234`. */
  law: string;
  /** The promise keywords found in the law's text (title, omfattning and the PDF text). */
  hits: string[];
}

/** A (promise, document) keyword pair from `keywordCandidates`. */
export interface KeywordCandidate {
  promise_id: string;
  /** The key of the matched text in the map given. */
  key: string;
  /** The promise keywords found in that text. */
  hits: string[];
}

/**
 * (promise, text) candidates by keyword over any set of lower-cased texts (laws, directives): a pair
 * is proposed when at least `minHits` of the promise's keywords occur in the text and are rare in
 * the texts given, so a word that most of them contain never proposes a pair. A keyword is rare
 * when at most `maxShare` of the texts (but never fewer than three) contain it; generic keywords
 * (skatt, lag, ...) never count. `skip` holds `<promise>::<key>` ids already judged or evidence.
 */
export function keywordCandidates(
  promises: readonly CandidatePromise[],
  lowered: ReadonlyMap<string, string>,
  skip: ReadonlySet<string> = new Set(),
  minHits = 1,
  maxShare = 0.05,
): KeywordCandidate[] {
  const entries = [...lowered];
  const maxDf = Math.max(3, Math.ceil(entries.length * maxShare));
  const hitsOf = new Map<string, Set<string>>();
  const textsWith = (k: string): Set<string> => {
    let set = hitsOf.get(k);
    if (!set) {
      set = new Set(entries.filter(([, lower]) => keywordHits(lower, k)).map(([key]) => key));
      hitsOf.set(k, set);
    }
    return set;
  };
  const rare = (k: string): boolean => {
    const words = contentWords(k);
    if (words.length === 1 && GENERIC.has(stem(words[0]!))) return false;
    return textsWith(k).size <= maxDf;
  };
  const out: KeywordCandidate[] = [];
  for (const p of promises) {
    const keywords = p.keywords.filter((k) => contentWords(k).length > 0 && rare(k));
    for (const [key] of entries) {
      if (skip.has(`${p.id}::${key}`)) continue;
      const hits = keywords.filter((k) => textsWith(k).has(key));
      if (hits.length === 0 || hits.length < minHits) continue;
      out.push({ promise_id: p.id, key, hits });
    }
  }
  return out;
}

/**
 * (promise, law) candidates by keyword (`keywordCandidates` over each law's title, omfattning and
 * PDF text). `skip` holds `<promise>::<law>` ids already judged or already evidence.
 */
export function lawCandidates(
  promises: readonly CandidatePromise[],
  laws: ReadonlyMap<string, { law: SfsLaw; text: string }>,
  skip: ReadonlySet<string> = new Set(),
  minHits = 1,
  maxShare = 0.05,
): LawCandidate[] {
  const lowered = new Map(
    [...laws].map(
      ([key, { law, text }]) =>
        [key, `${law.title}\n${law.omfattning ?? ''}\n${text}`.toLowerCase()] as const,
    ),
  );
  return keywordCandidates(promises, lowered, skip, minHits, maxShare).map((c) => ({
    promise_id: c.promise_id,
    law: c.key,
    hits: c.hits,
  }));
}
