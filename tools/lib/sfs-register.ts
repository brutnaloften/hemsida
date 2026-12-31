/**
 * Parsers and store schema for Regeringskansliets SFS-register (rkrattsbaser.gov.se/sfsr).
 *
 * The register is plain server-rendered HTML with no JSON API. Each base act (grundförfattning)
 * page lists its amendments with Rubrik, Omfattning, Ikraft and Förarbeten; that last field is the
 * only machine-readable link from a proposition to the law it produced. See docs/riksdag-api.md
 * ("SFS register").
 */

import { z } from 'zod/v4';
import { decodeEntities } from './riksdag-text.ts';

export const SFSR_BASE_URL = 'https://rkrattsbaser.gov.se';

export function searchUrl(rm: string, nr: string): string {
  return `${SFSR_BASE_URL}/sfsr/adv?fritext=${rm}:${nr}`;
}

export function registerUrl(sfs: string): string {
  return `${SFSR_BASE_URL}/sfsr?bet=${sfs}`;
}

/** Official per-act page, `2025:625` -> `.../doc/2025625.html`. Covers 2018 and later. */
export function sfsDocUrl(sfs: string): string {
  return `https://svenskforfattningssamling.se/doc/${sfs.replace(':', '')}.html`;
}

/** `2025:625` -> `sfs-2025-625`, the dok_id pattern data.riksdagen.se uses for sfs documents. */
export function sfsKey(sfs: string): string {
  return `sfs-${sfs.replace(':', '-')}`;
}

export interface Forarbeten {
  props: string[];
  bets: string[];
  rskr: string[];
  other: string[];
}

export interface RegisterEntry {
  sfs: string;
  title: string;
  /** Only amendments have an Omfattning (which provisions change). */
  omfattning: string | null;
  /** Earliest in-force date as YYYY-MM-DD; null when none is given. */
  ikraft: string | null;
  forarbeten: Forarbeten;
  /** The day the act stops applying ("Upphävd:"), only on a page's base act; may be in the future. */
  repealed?: string;
  /**
   * The act that only repeals this one ("Lag om upphävande av lagen (N) ..."), when the register
   * lists one. Absent when a new act does the repealing: its content may live on there.
   */
  repealedBy?: string;
}

export interface RegisterPage {
  base: RegisterEntry;
  amendments: RegisterEntry[];
}

function clean(s: string): string {
  const named = s
    .replace(/&eacute;/g, 'é')
    .replace(/&aring;/g, 'å')
    .replace(/&auml;/g, 'ä')
    .replace(/&ouml;/g, 'ö');
  return decodeEntities(named).replace(/\s+/g, ' ').trim();
}

/** Old acts share a number and are told apart by a page: `1904:26 s.1`. */
const SFS_NUMBER = String.raw`\d{4}:\d+(?:\s+s\.\s?\d+)?`;

/** Base act SFS numbers of an advanced-search result page (`SFS-nummer: 2010:800`). */
export function parseSearchResults(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(new RegExp(`SFS-nummer:\\s*(${SFS_NUMBER})`, 'g'))) {
    if (!out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

/** Hits per page of `/sfsr/adv`. */
export const SEARCH_PAGE_SIZE = 30;

export type SearchPage =
  | { kind: 'none' }
  /** Exactly one hit: the register redirects straight to that act's register page. */
  | { kind: 'direct' }
  | { kind: 'list'; total: number; bases: string[] };

/**
 * Classify the first page of an advanced search: no hits, a single hit shown as the register page
 * itself (marker `SFS-nummer ·`, no `Totalt`), or a list with `Totalt N träffar` (30 per page, the
 * rest behind `&page=N`). Anything else throws, so a markup change never silently loses hits.
 */
export function classifySearchPage(html: string): SearchPage {
  if (html.includes('Inga träffar')) return { kind: 'none' };
  const total = /Totalt\s*<strong>(\d+)<\/strong>\s*tr/.exec(html)?.[1];
  if (total) {
    const bases = parseSearchResults(html);
    if (bases.length === 0 || bases.length > SEARCH_PAGE_SIZE) {
      throw new Error(`search page lists ${bases.length} hits for a total of ${total}`);
    }
    return { kind: 'list', total: Number(total), bases };
  }
  if (/SFS-nummer\s*·/.test(html.replace(/<[^>]+>/g, ' '))) return { kind: 'direct' };
  throw new Error('unrecognised SFS register search page (no Totalt, no register page, no hits)');
}

export interface SearchHits {
  /** Base acts to fetch a register page for. */
  bases: string[];
  /** Register pages the search itself returned (a single hit, alone or as the last page). */
  direct: RegisterPage[];
  total: number;
}

/**
 * All hits of a search given its first page and a way to fetch page `n`. A search with one hit,
 * and a last page with one remaining hit, come back as that act's register page and not as a list.
 * Throws when the listed hits do not add up to the reported total.
 */
export async function collectSearchHits(
  firstHtml: string,
  fetchPage: (n: number) => Promise<string>,
): Promise<SearchHits> {
  const first = classifySearchPage(firstHtml);
  if (first.kind === 'none') return { bases: [], direct: [], total: 0 };
  if (first.kind === 'direct')
    return { bases: [], direct: [parseRegisterPage(firstHtml)], total: 1 };
  const bases = [...first.bases];
  const direct: RegisterPage[] = [];
  const pageCount = Math.ceil(first.total / SEARCH_PAGE_SIZE);
  for (let n = 2; n <= pageCount; n++) {
    const html = await fetchPage(n);
    const more = classifySearchPage(html);
    if (more.kind === 'direct') direct.push(parseRegisterPage(html));
    else if (more.kind === 'list') {
      for (const b of more.bases) if (!bases.includes(b)) bases.push(b);
    } else throw new Error(`page ${n} of ${pageCount} has no hits`);
  }
  if (bases.length + direct.length !== first.total) {
    throw new Error(
      `search reports ${first.total} hits but ${bases.length + direct.length} were listed`,
    );
  }
  return { bases, direct, total: first.total };
}

/** URL of result page `page` (1-based) of a search. */
export function searchPageUrl(rm: string, nr: string, page: number): string {
  return page <= 1 ? searchUrl(rm, nr) : `${searchUrl(rm, nr)}&page=${page}`;
}

const REF =
  /\b([Pp]rop|[Bb]et|[Rr]skr)\b\.?|(\d{4}\/\d{2})(?::\s*|(?=[A-ZÅÄÖ]))([A-Za-zÅÄÖåäö]*\d+)|(?<=(?:\d{4}\/\d{2}:|\boch\s+|,\s*)[A-Za-zÅÄÖåäö]*\d+\s*)(?:\boch|,)\s+((?:[A-ZÅÄÖ][A-Za-zåäö]*)?\d+)\b(?![/:])/g;

/**
 * Split a Förarbeten line into propositions, betänkanden and riksdagsskrivelser. Each reference
 * belongs to the keyword in front of it, so `Prop. 2024/25:143 och prop. 2024/25:160` yields two
 * props and `rskr. 2024/25:160` is never a prop. The register is hand-typed, so the parser also
 * accepts a keyword without a dot (`bet 2024/25:NU6`), the typo `rop.`, a shorthand continuation
 * in the same riksmöte (`Prop. 2004/05:170 och 172`, also as a list `Prop. 2023/24:99, 100 och 101`), and a leading reference with no keyword
 * (`2023/24:164 och prop. 2023/24:166`), which is the proposition whose `Prop.` was dropped.
 * Everything that is not such a reference (EU directives, `utg.omr.` notes) goes to `other`.
 */
export function parseForarbeten(raw: string): Forarbeten {
  const text = clean(raw).replace(/\brop\./g, 'Prop.');
  const result: Forarbeten = { props: [], bets: [], rskr: [], other: [] };
  const target = { prop: result.props, bet: result.bets, rskr: result.rskr } as const;
  let current: keyof typeof target | null = null;
  let rm: string | null = null;
  const add = (kind: keyof typeof target, ref: string) => {
    if (!target[kind].includes(ref)) target[kind].push(ref);
  };
  for (const m of text.matchAll(REF)) {
    if (m[1]) {
      current = m[1].toLowerCase() as keyof typeof target;
    } else if (m[2]) {
      rm = m[2];
      add(current ?? 'prop', `${m[2]}:${m[3]}`);
    } else if (m[4] && current && rm) {
      add(current, `${rm}:${m[4]}`);
    }
  }
  result.other = text
    .split(/,| och /)
    .map((s) => s.trim().replace(/\.$/, ''))
    .filter(
      (s) =>
        s &&
        !/^(prop|bet|rskr)\b\.?\s*([A-Za-zÅÄÖ]*\d|\d{4}\/\d{2})/i.test(s) &&
        !/^\d{4}\/\d{2}[:A-ZÅÄÖ]/.test(s) &&
        !/^(?:[A-ZÅÄÖ][A-Za-zåäö]*)?\d+$/.test(s) &&
        !/^(prop|bet|rskr)\.?$/i.test(s),
    );
  return result;
}

/** Earliest YYYY-MM-DD in an Ikraft value (`2026-01-15 överg.best.`), or null. */
export function parseIkraft(raw: string): string | null {
  const dates = [...raw.matchAll(/\d{4}-\d{2}-\d{2}/g)].map((m) => m[0]).sort();
  return dates[0] ?? null;
}

function fields(block: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of block.matchAll(/<span class="bold">([^<:]+):<\/span>([\s\S]*?)<\/div>/g)) {
    const key = clean(m[1]!);
    if (!out.has(key)) out.set(key, clean(m[2]!.replace(/<[^>]+>/g, ' ')));
  }
  return out;
}

function entry(sfs: string, title: string, block: string): RegisterEntry {
  const f = fields(block);
  const repealed = parseIkraft(f.get('Upphävd') ?? '');
  return {
    ...(repealed ? { repealed } : {}),
    sfs,
    title,
    omfattning: f.get('Omfattning') ?? null,
    ikraft: parseIkraft(f.get('Ikraft') ?? ''),
    forarbeten: parseForarbeten(f.get('Förarbeten') ?? ''),
  };
}

/** Parse a `/sfsr?bet=<sfs>` page: the base act header plus every amendment box. */
export function parseRegisterPage(html: string): RegisterPage {
  const start = html.indexOf('search-results-content');
  if (start < 0) throw new Error('not an SFS register page (no search-results-content)');
  const body = html.slice(start);
  const parts = body.split('result-inner-sub-box-container');
  const head = parts[0]!;
  const sfsMatch = new RegExp(`SFS-nummer\\s*·\\s*(${SFS_NUMBER})`).exec(
    clean(head.replace(/<[^>]+>/g, ' ')),
  );
  const titleMatch = new RegExp(`<span class="bold">([^<]*\\(${SFS_NUMBER}\\)[^<]*)</span>`).exec(
    head,
  );
  if (!sfsMatch || !titleMatch) throw new Error('SFS register page without a base act header');
  // Only the header part says anything about the base act as a whole.
  const base = entry(sfsMatch[1]!, clean(titleMatch[1]!), head);
  const amendments: RegisterEntry[] = [];
  for (const part of parts.slice(1)) {
    const header =
      /result-inner-sub-box-header">\s*(?:Ändring|&#196;ndring|[^,<]*),\s*SFS\s*(\d{4}:\d+)/.exec(
        part,
      );
    if (!header) continue;
    const f = fields(part);
    const { repealed: _repealed, ...amendment } = entry(header[1]!, f.get('Rubrik') ?? '', part);
    amendments.push(amendment);
  }
  const repealer = base.repealed
    ? amendments.find(
        (a) =>
          /^upph\.?$/.test(a.omfattning ?? '') &&
          /om upphävande av/i.test(a.title) &&
          a.title.includes(`(${base.sfs})`) &&
          (a.ikraft === null || a.ikraft === base.repealed),
      )
    : undefined;
  if (repealer) base.repealedBy = repealer.sfs;
  return { base, amendments };
}

// ---- store ----

export const sfsLawSchema = z.object({
  sfs: z.string().regex(/^\d{4}:\d+$/),
  title: z.string(),
  /** The base act this law amends; its own number when the law is a base act. */
  base_sfs: z.string(),
  omfattning: z.string().nullable(),
  ikraft: z.string().nullable(),
  /** Store dok_ids of the propositions cited in Förarbeten that exist in the riksdag store. */
  props: z.array(z.string()),
  bets: z.array(z.string()),
  rskr: z.array(z.string()),
  url: z.string(),
  /** The day the base act (`base_sfs`) stops applying, from its register page. */
  repealed: z.string().optional(),
  /** `RegisterEntry.repealedBy` of the base act. */
  repealed_by: z.string().optional(),
  /**
   * Ikraftträdandeförordningar that set this law's start (`startOrdinances`): the register lists
   * such an ordinance as its own entry and never fills in the law's Ikraft. Recorded only for a law
   * with no Ikraft of its own; `ikraft` then holds the ordinance's date when it covers the whole law.
   */
  start_set_by: z.array(z.string()).optional(),
});
export type SfsLaw = z.infer<typeof sfsLawSchema>;

export const sfsStoreSchema = z.object({
  version: z.literal(1),
  term: z.string(),
  fetchedAt: z.string(),
  laws: z.record(z.string(), sfsLawSchema),
  byProp: z.record(z.string(), z.array(z.string())),
});
export type SfsStore = z.infer<typeof sfsStoreSchema>;

/**
 * Committed corrections for laws whose Förarbeten cite the wrong proposition (in the register and in
 * the SFS print itself), keyed by `sfs-YYYY-N`: `prop` is the store dok_id of the proposition the
 * deciding betänkande actually treated. `tools/sfs-prop-corrections.json`, read by apply-links.
 */
export const sfsPropCorrectionsSchema = z.record(
  z.string().regex(/^sfs-\d{4}-\d+$/),
  z.object({ prop: z.string().min(1), reason: z.string().min(1) }),
);
export type SfsPropCorrections = z.infer<typeof sfsPropCorrectionsSchema>;

/**
 * Make each corrected law reachable from its real proposition (and every document sharing that
 * proposition's laws). The law stays reachable from the cited one too. Laws not in the store are
 * skipped, so a correction for another term is harmless. Returns a new `byProp`.
 */
export function applySfsPropCorrections(
  store: {
    laws: Readonly<Record<string, unknown>>;
    byProp: Readonly<Record<string, readonly string[]>>;
  },
  corrections: SfsPropCorrections,
): Record<string, string[]> {
  const byProp: Record<string, string[]> = Object.fromEntries(
    Object.entries(store.byProp).map(([k, v]) => [k, [...v]]),
  );
  for (const [key, { prop }] of Object.entries(corrections)) {
    if (!store.laws[key]) continue;
    const list = (byProp[prop] ??= []);
    if (!list.includes(key)) list.push(key);
    list.sort();
  }
  return byProp;
}

/**
 * Committed supplement for laws the register gives no Förarbeten at all (or that could not be
 * read from it), so that `matchingLaws`
 * never links them (SFS 2026:253, the new 33 kap. brottsbalken), or no in-force date, so that
 * apply-links never shows them (SFS 2023:866, a repeal-only act: `mergeLaw` fills the register's
 * empty Ikraft from the supplement). Keyed `sfs-YYYY-N`; `props` are riksdag store dok_ids.
 * A law of a committee bill (no proposition) has empty `props` and names its betänkande in `bets`;
 * only build-decisions uses it. `tools/sfs-supplements.json`, read by ingest-sfs, judge-sfs,
 * apply-links and build-decisions.
 */
export const sfsSupplementsSchema = z.record(
  z.string().regex(/^sfs-\d{4}-\d+$/),
  sfsLawSchema
    .omit({ url: true })
    .extend({ reason: z.string().min(1) })
    .refine((e) => e.props.length > 0 || e.bets.length > 0, 'needs props or bets'),
);
export type SfsSupplements = z.infer<typeof sfsSupplementsSchema>;

/**
 * Add the supplemented laws to a store and make each reachable from its propositions (and every
 * document sharing a proposition's `rm:beteckning`, as in a budget bill). A supplement with no
 * proposition in `docs` belongs to another term and is skipped. If the register has since linked the
 * law, its record wins and the lists are unioned. Returns new `laws` and `byProp`.
 */
export function applySfsSupplements(
  store: Pick<SfsStore, 'laws' | 'byProp'>,
  supplements: SfsSupplements,
  docs: ReadonlyMap<string, { rm: string; beteckning: string; doktyp: string }>,
): Pick<SfsStore, 'laws' | 'byProp'> {
  const laws = { ...store.laws };
  const byProp: Record<string, string[]> = Object.fromEntries(
    Object.entries(store.byProp).map(([k, v]) => [k, [...v]]),
  );
  for (const [key, { reason: _reason, ...entry }] of Object.entries(supplements)) {
    const refs = new Set(
      entry.props.flatMap((id) => {
        const d = docs.get(id);
        return d ? [`${d.rm}:${d.beteckning}`] : [];
      }),
    );
    if (refs.size === 0) continue;
    const law: SfsLaw = { ...entry, url: sfsDocUrl(entry.sfs) };
    laws[key] = laws[key] ? mergeLaw(laws[key], law) : law;
    for (const [id, d] of docs) {
      if (d.doktyp !== 'prop' || !refs.has(`${d.rm}:${d.beteckning}`)) continue;
      const list = (byProp[id] ??= []);
      if (!list.includes(key)) list.push(key);
      list.sort();
    }
  }
  return { laws, byProp };
}

/**
 * Add every supplemented law to `laws` (keyed by SFS number), for build-decisions, which matches a
 * law to a decision by `bets` alone and so needs no proposition. A law a store also has is merged.
 */
export function addSupplementLaws(laws: Map<string, SfsLaw>, supplements: SfsSupplements): void {
  for (const { reason: _reason, ...entry } of Object.values(supplements)) {
    const law: SfsLaw = { ...entry, url: sfsDocUrl(entry.sfs) };
    const have = laws.get(law.sfs);
    laws.set(law.sfs, have ? mergeLaw(have, law) : law);
  }
}

/** A register entry and the base act whose page it was read from. */
export type BasedEntry = RegisterEntry & { base_sfs: string };

/** How far apart two SFS numbers of the same year may be to count as issued together. */
export const SFS_NEIGHBOUR_RANGE = 5;

/**
 * Candidates for `tools/sfs-supplements.json`: amending acts with no Förarbeten that are numbered
 * close to a law of a proposition and enter into force the same day, as acts of one bill do.
 * `laws` are the linked laws; entries already among them are not listed. A hint to read, not a link.
 */
export function unsourcedNeighbours(
  entries: readonly BasedEntry[],
  laws: Readonly<Record<string, SfsLaw>>,
): { entry: BasedEntry; near: SfsLaw[] }[] {
  const number = (sfs: string) => sfs.split(':').map(Number) as [number, number];
  const seen = new Set<string>();
  const out: { entry: BasedEntry; near: SfsLaw[] }[] = [];
  for (const entry of entries) {
    const { props, bets, rskr } = entry.forarbeten;
    if (props.length || bets.length || rskr.length) continue;
    if (!entry.title.startsWith('Lag (') || !entry.ikraft) continue;
    if (laws[sfsKey(entry.sfs)] || seen.has(entry.sfs)) continue;
    const [year, n] = number(entry.sfs);
    const near = Object.values(laws).filter((l) => {
      const [y, m] = number(l.sfs);
      return y === year && Math.abs(m - n) <= SFS_NEIGHBOUR_RANGE && l.ikraft === entry.ikraft;
    });
    if (near.length === 0) continue;
    seen.add(entry.sfs);
    out.push({ entry, near: near.sort((a, b) => number(a.sfs)[1] - number(b.sfs)[1]) });
  }
  return out.sort((a, b) => a.entry.sfs.localeCompare(b.entry.sfs, 'sv', { numeric: true }));
}

/**
 * Keep the entries of a register page that cite exactly `prop` (e.g. `2024/25:160`) as a
 * proposition, as law records. `resolveProp` maps a `rm:nr` reference to a store dok_id.
 */
export function matchingLaws(
  page: RegisterPage,
  prop: string,
  resolveProp: (ref: string) => string | undefined,
): SfsLaw[] {
  const out: SfsLaw[] = [];
  for (const e of [page.base, ...page.amendments]) {
    if (!e.forarbeten.props.includes(prop)) continue;
    out.push({
      sfs: e.sfs,
      title: e.title,
      base_sfs: page.base.sfs,
      omfattning: e.omfattning,
      ikraft: e.ikraft,
      props: e.forarbeten.props.map(resolveProp).filter((x): x is string => !!x),
      bets: e.forarbeten.bets,
      rskr: e.forarbeten.rskr,
      url: sfsDocUrl(e.sfs),
      ...(page.base.repealed ? { repealed: page.base.repealed } : {}),
      ...(page.base.repealedBy ? { repealed_by: page.base.repealedBy } : {}),
    });
  }
  return out;
}

/**
 * Merge two records of the same law (an act can appear on several register pages: its own, and
 * the "upph." entry on the page of the act it replaced). The record where the act is its own base
 * wins; empty fields (title, in-force date) are filled from the other, and the
 * proposition, bet and rskr lists are unioned.
 */
export function mergeLaw(a: SfsLaw, b: SfsLaw): SfsLaw {
  const [main, other] = b.sfs === b.base_sfs && a.sfs !== a.base_sfs ? [b, a] : [a, b];
  const union = (x: string[], y: string[]) => [...new Set([...x, ...y])];
  return {
    ...main,
    title: main.title || other.title,
    omfattning: main.omfattning,
    ikraft: main.ikraft ?? other.ikraft,
    props: union(main.props, other.props),
    bets: union(main.bets, other.bets),
    rskr: union(main.rskr, other.rskr),
    ...(main.start_set_by || other.start_set_by
      ? { start_set_by: union(main.start_set_by ?? [], other.start_set_by ?? []) }
      : {}),
  };
}

/** An ikraftträdandeförordning: the act that sets another act's start, and the date it gives. */
export interface StartOrdinance {
  sfs: string;
  ikraft: string | null;
  /** False when it starts only part of the law, or only towards some states ("såvitt avser ..."). */
  whole: boolean;
}

const ORDINANCE_OMFATTNING = /^ikraf+t*r/i;

/**
 * The laws whose start the government has set by an ikraftträdandeförordning, from register
 * entries (`Förordning (2025:54) om ikraftträdande av lagen (2024:1313) ...`, Omfattning
 * `ikrafttr.` or `ikrafttr. av 2024:1313`; the register's spelling varies, `ikraftr.`, `ikrafftr.`).
 * The target is every SFS number in the Omfattning, else the first in the title after
 * "ikraftträdande", else the page's base act. An ordinance amending another ordinance ("ändr. av")
 * or cancelled ("utgår") sets nothing. Keyed by the target's SFS number.
 */
export function startOrdinances(entries: readonly BasedEntry[]): Map<string, StartOrdinance[]> {
  const out = new Map<string, StartOrdinance[]>();
  for (const e of entries) {
    const om = e.omfattning ?? '';
    const byTitle = /^Förordning \(\d{4}:\d+\) om ikraf+t?trädande/i.test(e.title);
    if (!ORDINANCE_OMFATTNING.test(om) && !(byTitle && !om)) continue;
    if (/utgår/i.test(om)) continue;
    let targets = [...om.matchAll(/\d{4}:\d+/g)].map((m) => m[0]);
    if (targets.length === 0) {
      const after = e.title.slice(e.title.search(/ikraf+t?trädande/i));
      const first = /\((\d{4}:\d+)\)/.exec(after)?.[1];
      targets = [first ?? e.base_sfs];
    }
    const rest = om.replace(ORDINANCE_OMFATTNING, '').replace(/^\S*/, '').trim();
    const whole =
      /^(?:av\s+)?(?:\d{4}:\d+(?:\s*(?:,|och)\s*)?)*$/i.test(rest) &&
      !/i förhållande till|såvitt avser/i.test(e.title);
    for (const t of targets) {
      if (t === e.sfs) continue;
      const list = out.get(t) ?? [];
      if (!list.some((o) => o.sfs === e.sfs)) list.push({ sfs: e.sfs, ikraft: e.ikraft, whole });
      out.set(t, list);
    }
  }
  return out;
}

/**
 * Record the ikraftträdandeförordningar on the laws with no Ikraft (`start_set_by`), and date such a
 * law from the earliest dated ordinance that covers all of it. A law whose start is set only in part,
 * or by an ordinance the register gives no date, keeps `ikraft: null` but has `start_set_by`, so
 * nothing calls its in-force date unset (hemsida-29jr). Returns new laws.
 */
export function applyStartOrdinances(
  laws: Readonly<Record<string, SfsLaw>>,
  ordinances: ReadonlyMap<string, readonly StartOrdinance[]>,
): Record<string, SfsLaw> {
  const out: Record<string, SfsLaw> = { ...laws };
  for (const [key, law] of Object.entries(laws)) {
    if (law.ikraft) continue;
    const found = ordinances.get(law.sfs);
    if (!found?.length) continue;
    const dated = found
      .filter((o) => o.whole && o.ikraft)
      .map((o) => o.ikraft!)
      .sort();
    out[key] = {
      ...law,
      ikraft: dated[0] ?? null,
      start_set_by: [...new Set([...(law.start_set_by ?? []), ...found.map((o) => o.sfs)])],
    };
  }
  return out;
}
