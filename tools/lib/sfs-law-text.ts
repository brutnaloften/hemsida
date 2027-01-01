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
export function stem(word: string): string {
  const w = word.toLowerCase();
  return w.length <= 6 ? w : w.slice(0, Math.max(5, w.length - 2));
}

/** Words of a keyword phrase that carry meaning (four letters or more, not a stop word). */
const STOP = new Set(['inom', 'samt', 'eller', 'för', 'från', 'till', 'över', 'under', 'genom']);
export function contentWords(phrase: string): string[] {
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

/** The cut marker a shortened law text carries (also between excerpts of a long law). */
export const CUT_MARKER = '[... avkortat ...]';

/** Chars kept from the start of a long law (title, the "dels att" list of changed paragraphs). */
const EXCERPT_HEAD_CHARS = 3000;
/** Chars kept from the end of a long law (ikraftträdande, transitional provisions). */
const EXCERPT_TAIL_CHARS = 1500;
/** Chars of context kept on each side of a promise term found in the middle of a long law. */
const EXCERPT_WINDOW_CHARS = 900;

/**
 * Stems of the content words in `phrases` (promise keywords and title), generic words left out,
 * for picking the parts of a long law that concern the promise (`excerptLawText`).
 */
export function promiseTermStems(phrases: readonly string[]): string[] {
  const out = new Set<string>();
  for (const phrase of phrases)
    for (const w of contentWords(phrase)) {
      const s = stem(w);
      if (!GENERIC.has(s)) out.add(s);
    }
  return [...out].sort();
}

/**
 * A law text cut to at most about `max` chars for a judge prompt (hemsida-m4hj). A text that fits
 * is returned unchanged. A longer one used to be cut at `max`, so a relevant paragraph far into a
 * long budget-bill law (65 kap. 5 § in a 20-page ITL amendment) was never seen and the pair was
 * judged `none`. Now the start and the end of the law are kept, and from the middle the windows
 * around the promise's terms (`stems`, `promiseTermStems`), the windows with the most distinct terms
 * first, printed in document order with the cut marker between excerpts. Without any term hit in
 * the middle the old head cut is kept, so the prompt (and its cache key) is unchanged.
 */
export function excerptLawText(text: string, stems: readonly string[], max: number): string {
  if (text.length <= max) return text;
  const headCut = text.slice(0, max) + '\n' + CUT_MARKER;
  const headEnd = Math.min(EXCERPT_HEAD_CHARS, Math.floor(max / 3));
  const tailStart = Math.max(
    headEnd,
    text.length - Math.min(EXCERPT_TAIL_CHARS, Math.floor(max / 6)),
  );
  const lower = text.toLowerCase();
  const hits: { pos: number; stem: string }[] = [];
  for (const s of stems) {
    const re = new RegExp(`(^|[^a-zåäöéü])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g');
    for (const m of lower.matchAll(re)) {
      const pos = m.index + m[1]!.length;
      if (pos >= headEnd && pos < tailStart) hits.push({ pos, stem: s });
    }
  }
  if (hits.length === 0) return headCut;
  hits.sort((a, b) => a.pos - b.pos);
  // Merge overlapping windows around the hits.
  const windows: { start: number; end: number; stems: Set<string> }[] = [];
  for (const h of hits) {
    const start = Math.max(headEnd, h.pos - EXCERPT_WINDOW_CHARS);
    const end = Math.min(tailStart, h.pos + EXCERPT_WINDOW_CHARS);
    const last = windows[windows.length - 1];
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
      last.stems.add(h.stem);
    } else windows.push({ start, end, stems: new Set([h.stem]) });
  }
  let budget = max - headEnd - (text.length - tailStart);
  const ranked = windows
    .map((w, i) => ({ ...w, i }))
    .sort((a, b) => b.stems.size - a.stems.size || a.i - b.i);
  const chosen: { start: number; end: number }[] = [];
  for (const w of ranked) {
    if (budget <= 0) break;
    const end = Math.min(w.end, w.start + budget);
    chosen.push({ start: w.start, end });
    budget -= end - w.start;
  }
  chosen.sort((a, b) => a.start - b.start);
  // What the windows leave of the budget lengthens the head (the law's first paragraphs); a window
  // the longer head then covers gives its share back, until nothing changes.
  let head = headEnd + Math.max(0, budget);
  for (;;) {
    const covered = chosen
      .filter((c) => c.start < head)
      .reduce((n, c) => n + Math.min(c.end, head) - c.start, 0);
    const next = Math.min(tailStart, headEnd + Math.max(0, budget) + covered);
    if (next <= head) break;
    head = next;
  }
  const parts: string[] = [text.slice(0, Math.min(head, tailStart))];
  let at = Math.min(head, tailStart);
  for (const c of chosen) {
    if (c.end <= at) continue;
    if (c.start > at) parts.push(CUT_MARKER);
    parts.push(text.slice(Math.max(c.start, at), c.end));
    at = c.end;
  }
  if (tailStart > at) parts.push(CUT_MARKER);
  parts.push(text.slice(Math.max(tailStart, at)));
  return parts.join('\n');
}

const MONTHS = [
  'januari',
  'februari',
  'mars',
  'april',
  'maj',
  'juni',
  'juli',
  'augusti',
  'september',
  'oktober',
  'november',
  'december',
];
const MONTH = `(${MONTHS.join('|')})`;
const iso = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/**
 * Whether a register Omfattning is a pure repeal (`upph. 17 kap. 6 a §`, `upph.`): such an act has
 * no Ikraft line in the register (hemsida-8xp4), because the date is in the act's own text as the
 * day the provisions stop applying. An act that also amends or adds (`upph. 9 kap.; ändr. 1 kap.
 * 3 §`) is not a pure repeal.
 */
export function isRepealOnly(omfattning: string | null): boolean {
  if (!omfattning || !/^upph\.(\s|$)/.test(omfattning)) return false;
  // `(?<!\p{L})`, not `\b`: an ASCII `\b` never matches before "ä".
  return !/(?<!\p{L})(ändr|nya?(?!\p{L})|betecknas|utgår|ikrafttr)/iu.test(omfattning);
}

/**
 * The day a repeal-only act takes effect, from its own text: the day after "ska upphöra att gälla vid
 * utgången av december 2023" (2024-01-01), "vid utgången av 2024" (2025-01-01) or "vid utgången av
 * den 7 november 2024" (2024-11-08), or the day itself for "ska upphöra att gälla den 1 juli 2024".
 * Null when the text gives no such date (repealed "den dag som regeringen bestämmer"). The earliest
 * date wins, as in the register's Ikraft. Only for repeal-only acts (`isRepealOnly`): in an act that
 * amends another act, "träder i kraft" and "upphöra att gälla" can be about the other act.
 */
export function repealDateFromText(text: string): string | null {
  // PDF text keeps hyphenated line breaks ("sep- tember").
  const t = text.replace(/(\p{L})- (\p{L})/gu, '$1$2').replace(/\s+/g, ' ');
  const dates: string[] = [];
  const re = new RegExp(
    `upphöra att gälla (?:vid utgången av (?:den (\\d{1,2}) ${MONTH} (\\d{4})|${MONTH} (\\d{4})|(\\d{4}))|den (\\d{1,2}) ${MONTH} (\\d{4}))`,
    'gi',
  );
  const month = (name: string) => MONTHS.indexOf(name.toLowerCase()) + 1;
  for (const m of t.matchAll(re)) {
    if (m[1]) dates.push(iso(Number(m[3]), month(m[2]!), Number(m[1]) + 1));
    else if (m[4]) dates.push(iso(Number(m[5]), month(m[4]) + 1, 1));
    else if (m[6]) dates.push(iso(Number(m[6]) + 1, 1, 1));
    else if (m[7]) dates.push(iso(Number(m[9]), month(m[8]!), Number(m[7])));
  }
  return dates.sort()[0] ?? null;
}

/** The issue date of a law from its text ("Utfärdad den 19 november 2026"), ISO, or undefined. */
export function issuedOn(text: string): string | undefined {
  const m = /Utfärdad\s+den\s+(\d{1,2})\s+(\p{L}+)\s+(\d{4})/iu.exec(text);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[2]!.toLocaleLowerCase('sv'));
  const day = Number(m[1]);
  if (month < 0 || day < 1 || day > 31) return undefined;
  return iso(Number(m[3]), month + 1, day);
}

/**
 * Whether the register says the act was cancelled before it entered into force: its Omfattning is
 * replaced by "utgår genom 2021:1245" (SFS 2020:1241). Such an act never applies, so it never
 * delivers a promise, dated or not (hemsida-29jr).
 */
export function isCancelledAct(omfattning: string | null | undefined): boolean {
  return /(?<!\p{L})utgår genom(?!\p{L})/iu.test(omfattning ?? '');
}

/**
 * Whether a law's own text leaves its start to the government: "Denna lag träder i kraft den dag som
 * regeringen bestämmer" (or, for a repeal, "ska upphöra att gälla den dag som regeringen bestämmer").
 * An undated law without it is something else: usually an amendment of a not yet applying amending
 * act ("i stället för lydelsen enligt lagen (2022:887)"), which applies with that act, or a date the
 * register missed; those are not laws whose in-force date is unset.
 */
export function startLeftToGovernment(text: string): boolean {
  const t = text.replace(/(\p{L})- (\p{L})/gu, '$1$2').replace(/\s+/g, ' ');
  return /(?:träder i kraft|upphöra att gälla) den dag (?:som )?regeringen bestämmer/i.test(t);
}

/**
 * The issue dates of the undated laws in `laws` (no Ikraft in the register) whose start the
 * government decides (`startLeftToGovernment`), read from their cached text (`readText(key)`, null
 * when not cached), keyed by store key. On an ended term such a law counts for the verdict from its
 * issue date (docs/data-model.md, "Term-end finalisation", hemsida-29jr), so the date has to be
 * known; a law with no cached text, no "Utfärdad den" in it, or another reason for having no date is
 * left out, and so is a law whose start an ikraftträdandeförordning has set (`start_set_by`), or one
 * that only rewrites another act's in-force provision.
 */
export function issuedDatesOfUndated(
  laws: Readonly<Record<string, Pick<SfsLaw, 'ikraft' | 'omfattning' | 'start_set_by'>>>,
  readText: (key: string) => string | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, law] of Object.entries(laws)) {
    if (law.ikraft || law.start_set_by?.length) continue;
    // An act that rewrites another act's in-force provision ("ändr. p 1 ikrafttr. till 2022:394")
    // quotes that act's "träder i kraft den dag som regeringen bestämmer", not its own start.
    if (/ikraf+t*r\S*\s+till\b/i.test(law.omfattning ?? '')) continue;
    const text = readText(key);
    const date = text && startLeftToGovernment(text) ? issuedOn(text) : undefined;
    if (date) out[key] = date;
  }
  return out;
}
