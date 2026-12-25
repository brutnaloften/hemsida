/**
 * Tier-1 extraction of Riksdag documents (hemsida-3fu): the part of a document that can show a promise
 * being acted on, as opposed to the 300k-token body of an inquiry. Works on the raw `.text` response
 * cached by `riksdag-text.ts`.
 *
 * - dir: everything (short).
 * - bet: the decision outcome from the XML plus the committee's own sections (förslag till riksdagsbeslut,
 *   ställningstagande, pågående arbete, ...). Opposition text and annexes are dropped.
 * - sou / ds / prop: sections picked from the table of contents (sammanfattning, förslag till
 *   riksdagsbeslut). Those documents are PDF conversions whose headings carry only font classes, so the
 *   structure comes from the ToC rows that link to `#page_N` (hemsida-z47). Without a usable ToC the
 *   start of the document is kept and `structure` says `none`.
 */
import {
  decodeEntities,
  annotateParagraphs,
  pageLinkCount,
  parseRiksdagText,
  TOC_PAGE_LINKS,
  type Paragraph,
} from './riksdag-text.ts';

export type Tier1Stage = 'definitive' | 'preparatory' | 'background';
export type BetOutcome = 'bifall' | 'avslag' | 'noted' | 'other' | 'unknown';
export type Structure = 'toc' | 'headings' | 'none';

export interface Tier1Section {
  heading: string;
  text: string;
  est_tokens: number;
}

export interface Tier1Doc {
  dok_id: string;
  doktyp: string;
  stage: Tier1Stage;
  /** Only for bet. */
  outcome?: BetOutcome;
  /** Only for a decided bet: what the chamber actually decided, see `chamberDecision`. */
  chamber?: ChamberDecision;
  structure: Structure;
  sections: Tier1Section[];
  est_tokens: number;
}

const CHARS_PER_TOKEN = 3;
/** Fallback when a sou/ds/prop has no usable ToC: this much of the start of the body, after the front matter. */
export const FALLBACK_TOKENS = 6000;
/**
 * Upper bound on one ToC section of a sou/ds/prop. A range runs to the next ToC entry, so appended matter
 * that the ToC does not list (a Riksrevisionen report behind a skrivelse's Sammanfattning) ends up in it.
 * Keep this well above the per-document cuts of the judges (the largest is link-pairs', 36 000
 * characters: max_tokens times chars_per_token in the link configs): a lower value changes their input
 * and with it their cache keys.
 */
export const SECTION_CAP_TOKENS = 30_000;

export const tokensOf = (s: string): number => Math.round(s.length / CHARS_PER_TOKEN);

/** Decision text of a betänkande (`beslutssammanfattningusk`), or null when the response has none. */
export function betDecisionText(raw: string): string | null {
  const m =
    /<kod>beslutssammanfattningusk<\/kod>\s*<namn>[^<]*<\/namn>\s*<text>([\s\S]*?)<\/text>/.exec(
      raw,
    );
  return m ? decodeEntities(m[1]!).replace(/\s+/g, ' ').trim() || null : null;
}

/** A committee point (`utskottsforslag`) where the chamber did not adopt the committee's proposal. */
export interface ChamberOverride {
  punkt: string;
  rubrik: string;
  /** The point's `vinnare` as the API gives it: `reservation 2`, `ovrigtyrkande`, `Avslagen`. */
  winner: string;
}
export interface ChamberDecision {
  /** The chamber's decision (`rdbeslut`), e.g. "Kammaren biföll dels reservation 2 under punkt 3, ...". */
  text: string;
  overrides: ChamberOverride[];
  /**
   * Points the `rdbeslut` text says a reservation won ("reservation 3 under punkt 3") where the
   * per-point data (`vinnare`) says otherwise, e.g. H901JuU35: the two sources disagree, so neither
   * is trusted for that point. Absent when they agree.
   */
  conflicts?: string[];
}

/** `vinnare` values meaning the committee's proposal under that point was not what the chamber decided. */
const OVERRIDING_WINNER = /^(reservation \d+|ovrigtyrkande|avslagen)$/i;
/** The plain decision: the chamber followed the committee on every point. */
const PLAIN_DECISION = /^Kammaren biföll utskottets förslag\.?$/;

/**
 * What the chamber actually decided on a betänkande (hemsida-x1oh), or null before a decision. The
 * committee's proposal (`förslag till riksdagsbeslut`) is only a proposal: under a point where a
 * reservation won ("Kammaren biföll dels reservation 2 under punkt 3, dels i övrigt utskottets
 * förslag"), the committee's text under that point is NOT the Riksdag's decision -- a tillkännagivande
 * the committee proposed fell, or one it rejected was made. The structured signal is each
 * `utskottsforslag`'s `vinnare` (`utskottet` when the committee won); the `rdbeslut` text is kept
 * as well because it also carries decisions with no point of their own (a bill sent back to rest
 * as vilande, "Kammaren beslutade att återförvisa ..."). Point 0 is a procedural motion (e.g. an
 * återförvisning yrkande), not a committee proposal, and is skipped.
 */
export function chamberDecision(raw: string): ChamberDecision | null {
  let text = '';
  for (const block of raw.split('<uppgift>').slice(1)) {
    const body = block.split('</uppgift>')[0] ?? '';
    if (body.match(/<kod>([^<]*)<\/kod>/)?.[1] !== 'rdbeslut') continue;
    text = decodeEntities(body.match(/<text>([^<]*)<\/text>/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) break;
  }
  if (!text) return null;
  const overrides: ChamberOverride[] = [];
  for (const block of raw.split('<utskottsforslag>').slice(1)) {
    const body = block.split('</utskottsforslag>')[0] ?? '';
    const field = (k: string) =>
      decodeEntities(body.match(new RegExp(`<${k}>([^<]*)</${k}>`))?.[1] ?? '')
        .replace(/\s+/g, ' ')
        .trim();
    const punkt = field('punkt');
    const winner = field('vinnare');
    if (!punkt || punkt === '0' || !OVERRIDING_WINNER.test(winner)) continue;
    overrides.push({ punkt, rubrik: field('rubrik'), winner });
  }
  const byPoint = new Map(overrides.map((o) => [o.punkt, o.winner.toLowerCase()]));
  const conflicts = [
    ...new Set(
      [...text.matchAll(/reservation (\d+) under punkt (\d+)/gi)]
        .filter((m) => byPoint.get(m[2]!) !== `reservation ${m[1]}`)
        .map((m) => m[2]!),
    ),
  ];
  return conflicts.length ? { text, overrides, conflicts } : { text, overrides };
}

/** Whether the chamber's decision departs from the committee's proposal anywhere (or says more than that). */
export function chamberDeparts(c: ChamberDecision | undefined): c is ChamberDecision {
  return !!c && (c.overrides.length > 0 || !PLAIN_DECISION.test(c.text));
}

export function classifyOutcome(decision: string | null): BetOutcome {
  if (!decision) return 'unknown';
  const d = decision.toLowerCase();
  // Any positive decision means the Riksdag decided something, even if motions were rejected or a report noted
  // in the same breath ("Bifall till framställningarna. Redogörelsen läggs till handlingarna.").
  if (
    /\b(bifall|bifaller|bifalla|antar|godkänner|tillstyrker|medger|tillkännagivande)\b|ställer sig bakom|beslutar att lämna|lämnar ett motiverat yttrande/.test(
      d,
    )
  )
    return 'bifall';
  if (/\b(avslag|avslår|avslås)\b/.test(d)) return 'avslag';
  if (/till handlingarna|\banmäler\b|\banmälan\b/.test(d)) return 'noted';
  return 'other';
}

/** A decision that moves something is definitive; everything else a committee does is background. */
export function stageOf(doktyp: string, outcome?: BetOutcome): Tier1Stage {
  if (doktyp === 'bet') return outcome === 'bifall' ? 'definitive' : 'background';
  return 'preparatory';
}

// --- bet ---------------------------------------------------------------------------------------

const BET_KEEP =
  /förslag till riksdagsbeslut|utskottets förslag|ställningstagande|pågående arbete|^(propositionen|skrivelsen|redogörelsen)$|tillkännagivanden som redovisas/i;
const BET_SPEAKERS = new Set(['committee', 'government', 'inquiry', 'other']);

function groupBySection(ps: Paragraph[]): Tier1Section[] {
  const out: Tier1Section[] = [];
  for (const p of ps) {
    const last = out.at(-1);
    if (last && last.heading === p.section) {
      last.text += `\n${p.text}`;
      last.est_tokens = tokensOf(last.text);
    } else out.push({ heading: p.section, text: p.text, est_tokens: tokensOf(p.text) });
  }
  return out;
}

/** From here on a betänkande holds only dissent and annexes: reservations, then special statements, then bilagor. */
const DISSENT_HEADING = /^(reservation(er)?\b|särskilda yttranden|särskilt yttrande)/i;

export function extractBet(raw: string): { sections: Tier1Section[]; structure: Structure } {
  const all = annotateParagraphs(parseRiksdagText(raw), 'bet');
  // The speaker detection ends a reservation at its own "Förslag till riksdagsbeslut" sub-heading, so cut by
  // position instead: nothing after the first reservation heading is the committee's.
  const cut = all.findIndex((p) => p.heading && DISSENT_HEADING.test(p.text));
  const ps = (cut >= 0 ? all.slice(0, cut) : all).filter(
    (p) => !p.heading && p.speaker.label !== 'Bilaga' && BET_SPEAKERS.has(p.speaker.kind),
  );
  // Budget bets decide per `Anslaget N:N`, so those paragraphs are kept whatever the heading says.
  const kept = ps.filter((p) => BET_KEEP.test(p.section) || p.anslag !== null);
  if (kept.length) return { sections: groupBySection(kept), structure: 'headings' };
  // No recognisable headings: the start of what the committee or government says, capped (such documents are
  // often KU granskning annexes and hearing transcripts, hundreds of thousands of tokens).
  const all2 = groupBySection(ps);
  const capped: Tier1Section[] = [];
  let used = 0;
  for (const sec of all2) {
    if (used >= FALLBACK_TOKENS) break;
    const text = sec.text.slice(0, (FALLBACK_TOKENS - used) * CHARS_PER_TOKEN);
    capped.push({ heading: sec.heading, text, est_tokens: tokensOf(text) });
    used += tokensOf(text);
  }
  return { sections: capped, structure: ps.some((p) => p.section) ? 'headings' : 'none' };
}

/** A reservation heading in a betänkande: "Digitala nationella prov, punkt 3 (S, C, V, MP)". */
const RESERVATION_HEADING = /,\s*punkt\s+(\d+)\s*\(/i;
/** Each winning reservation's text is capped to this many characters. */
export const WINNING_RESERVATION_CHARS = 2500;

/**
 * The text of each reservation the chamber adopted instead of the committee's proposal (hemsida-x1oh),
 * as tier-1 sections. The committee's sections alone say nothing of what was decided under such a
 * point, so the reservation's own "Förslag till riksdagsbeslut" and "Ställningstagande" are kept.
 * Reservations are numbered by position in the "Reservationer" chapter; a reservation whose heading
 * does not name the expected point is not used (the numbering is then not trusted).
 */
export function winningReservations(
  raw: string,
  overrides: readonly ChamberOverride[],
): Tier1Section[] {
  const wanted = overrides
    .map((o) => ({ n: Number(/^reservation (\d+)$/i.exec(o.winner)?.[1]), punkt: o.punkt }))
    .filter((w) => Number.isInteger(w.n) && w.n > 0);
  if (!wanted.length) return [];
  const all = annotateParagraphs(parseRiksdagText(raw), 'bet');
  const start = all.findIndex((p) => p.heading && /^reservation(er|en)?$/i.test(p.text));
  if (start < 0) return [];
  const end = all.findIndex(
    (p, i) => i > start && p.heading && /^särskil(da|t) yttrande/i.test(p.text),
  );
  const chapter = all.slice(start + 1, end < 0 ? undefined : end);
  // Usually a heading; some budget betänkanden give it as a numbered paragraph ("1.Riktlinjerna ..., punkt 1 (M, KD)").
  const heads = chapter.flatMap((p, i) =>
    RESERVATION_HEADING.test(p.text) && (p.heading || /^\d+\.\s*\S/.test(p.text)) ? [i] : [],
  );
  const section = (n: number, label: string, from: number, to: number): Tier1Section => {
    const text = chapter
      .slice(from, to)
      .map((p) => p.text)
      .join('\n')
      .slice(0, WINNING_RESERVATION_CHARS);
    return {
      heading: `Reservation ${n}, bifallen av kammaren i stället för utskottets förslag: ${label}`,
      text,
      est_tokens: tokensOf(text),
    };
  };
  // A betänkande with a single reservation often has no per-point heading: the chapter is the reservation.
  if (!heads.length && wanted.length === 1 && wanted[0]!.n === 1) {
    return chapter.length ? [section(1, all[start]!.text, 0, chapter.length)] : [];
  }
  const out: Tier1Section[] = [];
  for (const w of wanted) {
    const at = heads[w.n - 1];
    if (at === undefined) continue;
    const head = chapter[at]!;
    if (RESERVATION_HEADING.exec(head.text)?.[1] !== w.punkt) continue;
    out.push(section(w.n, head.text, at + 1, heads[w.n] ?? chapter.length));
  }
  return out;
}

// --- sou / ds / prop ---------------------------------------------------------------------------

export interface TocEntry {
  title: string;
  page: number;
}

const UNNUMBERED_TOP =
  /^(sammanfattning|summary|författningsförslag|förslag till|referenser|bilaga|förord|innehåll|förkortningar|beteckningar|kommittédirektiv|lagrådsremissens|betänkandets|promemorians|lagrådets|propositionens|författningskommentar|bilagor)/;

function tocTitle(t: string): string {
  return (t.split(/\s*\.{3,}/)[0] ?? '')
    .replace(/^\d+(\.\d+)*\s*/, '')
    .trim()
    .toLowerCase();
}

const NUMBER = /^(\d+(?:\.\d+)*|Bilaga\s*\d+)$/;
const NUMBER_THEN_TITLE = /^(\d+(?:\.\d+)*|Bilaga\s*\d+)\s+(\S.*)$/;

/**
 * Top-level ToC entries (chapters, plus the unnumbered front/back matter) with their page ids, in page order.
 * Rows come in several layouts: the number in its own anchor and the title in the next (with or without the
 * dotted leader in a third), the number inline in the title anchor, or an unnumbered title. Wrapped title lines
 * (no number, not a known front/back matter title) are skipped.
 */
// Kept separate from riksdag-text's extractToc on purpose: this one reads only <TR> rows with exact
// anchors and keeps the chapter title as a range key for page slicing, while extractToc also handles
// <P> rows and wrapped titles to label paragraphs. Page detection (pageLinkCount) is shared.
export function parseToc(html: string): TocEntry[] {
  const entries: TocEntry[] = [];
  for (const row of html.match(/<TR>[\s\S]*?<\/TR>/g) ?? []) {
    const anchors = [...row.matchAll(/<A href="#page_(\d+)">([^<]*)<\/A>/g)].map(
      (m) => [Number(m[1]), m[2]!.trim()] as const,
    );
    if (!anchors.length) continue;
    const [page, first] = anchors[0]!;
    let num = '';
    let rawTitle = first;
    if (NUMBER.test(first)) {
      num = first;
      rawTitle = anchors[1]?.[1] ?? '';
    } else {
      const m = NUMBER_THEN_TITLE.exec(first);
      if (m) {
        num = m[1]!;
        rawTitle = m[2]!;
      }
    }
    const title = tocTitle(rawTitle);
    const top =
      num.startsWith('Bilaga') ||
      (num !== '' && !num.includes('.')) ||
      (num === '' && UNNUMBERED_TOP.test(title));
    if (top && title && !/^\.+$/.test(title)) entries.push({ title, page });
  }
  return entries.sort((a, b) => a.page - b.page);
}

/** Paragraphs of each `<DIV id="page_N">` of the converted PDF. */
export function pagesOf(html: string): Map<number, string> {
  const parts = html.split(/<DIV id="page_(\d+)">/);
  const pages = new Map<number, string>();
  for (let i = 1; i < parts.length; i += 2) pages.set(Number(parts[i]), parts[i + 1]!);
  return pages;
}

const SUMMARY = /^(sammanfattning|propositionens huvudsakliga innehåll)$/;
const FRONT_SUMMARY = /^(propositionens|skrivelsens) huvudsakliga innehåll$/i;
// ToC page detection is shared (own-page links are ignored). Unlike riksdag-text's tocSpans, this run
// continues only while pages keep TOC_PAGE_LINKS links, not the lower continuation threshold.
// ToC page detection is shared with riksdag-text (leading run, own-page footnote links ignored).
const linkCount = (html: string, page: number): number => pageLinkCount(html, page);

/** First page after the leading run of ToC pages (0 when there is no ToC page). */
export function bodyStartPage(pages: Map<number, string>): number {
  const nums = [...pages.keys()].sort((a, b) => a - b);
  const first = nums.findIndex((n) => linkCount(pages.get(n)!, n) >= TOC_PAGE_LINKS);
  if (first < 0) return 0;
  let last = first;
  while (
    last + 1 < nums.length &&
    linkCount(pages.get(nums[last + 1]!)!, nums[last + 1]!) >= TOC_PAGE_LINKS
  )
    last++;
  return nums[last]! + 1;
}

/**
 * The "huvudsakliga innehåll" of a proposition or skrivelse sits on the first pages, before the ToC and not
 * in it.
 */
export function frontSummary(pages: Map<number, string>): string | null {
  const nums = [...pages.keys()].sort((a, b) => a - b);
  const out: string[] = [];
  let found = false;
  for (const n of nums) {
    const html = pages.get(n)!;
    if (linkCount(html, n) >= TOC_PAGE_LINKS) break;
    const paras = parseRiksdagText(html).map((p) => p.text);
    if (!found) {
      const at = paras.findIndex((t) => FRONT_SUMMARY.test(t));
      if (at < 0) continue;
      found = true;
      out.push(...paras.slice(at + 1));
    } else out.push(...paras);
  }
  // Without a ToC page to stop at, the summary would run through the whole document: cap it.
  const text = out
    .join('\n')
    .trim()
    .slice(0, FALLBACK_TOKENS * CHARS_PER_TOKEN);
  return found && text ? text : null;
}
const DECISION = /^förslag till riksdagsbeslut$/;

export function wanted(doktyp: string, title: string): boolean {
  if (SUMMARY.test(title)) return true;
  return doktyp === 'prop' && DECISION.test(title);
}

function htmlOf(raw: string): string {
  const m = /<html>([\s\S]*)<\/html>/.exec(raw);
  return m ? decodeEntities(m[1]!) : raw;
}

function capSection(s: Tier1Section): Tier1Section {
  const text = s.text.slice(0, SECTION_CAP_TOKENS * CHARS_PER_TOKEN);
  return text === s.text ? s : { ...s, text, est_tokens: tokensOf(text) };
}

export function extractConverted(
  raw: string,
  doktyp: string,
): { sections: Tier1Section[]; structure: Structure } {
  const html = htmlOf(raw);
  const toc = parseToc(html);
  const pages = pagesOf(html);
  const last = Math.max(0, ...pages.keys());
  const sections: Tier1Section[] = [];
  const frontText = doktyp === 'prop' ? frontSummary(pages) : null;
  const front: Tier1Section | null = frontText
    ? { heading: 'huvudsakliga innehåll', text: frontText, est_tokens: tokensOf(frontText) }
    : null;
  if (toc.length >= 2) {
    toc.forEach((e, i) => {
      if (!wanted(doktyp, e.title)) return;
      // Never an empty range: a following entry on the same page still leaves this section its page.
      const end = Math.max(toc[i + 1]?.page ?? last + 1, e.page + 1);
      const body = [...pages.entries()]
        .filter(([n]) => n >= e.page && n < end)
        .map(([, h]) =>
          parseRiksdagText(h)
            .map((p) => p.text)
            .join('\n'),
        )
        .join('\n')
        .trim();
      if (body) sections.push({ heading: e.title, text: body, est_tokens: tokensOf(body) });
    });
    // The front summary of a proposition or skrivelse is not in the ToC; the ToC may list "Sammanfattning" too.
    if (front) sections.unshift(front);
    const unique = sections
      .filter((x, i) => sections.findIndex((y) => y.text === x.text) === i)
      .map(capSection);
    if (unique.length) return { sections: unique, structure: 'toc' };
  }
  // No ToC or no wanted section in it: the start of the body after the front matter (title page and the
  // leading ToC pages), flagged.
  const bodyStart = bodyStartPage(pages);
  const body = pages.size
    ? [...pages]
        .filter(([n]) => n >= bodyStart)
        .map(([, h]) => h)
        .join('\n')
    : raw;
  const text = parseRiksdagText(body)
    .map((p) => p.text)
    .join('\n')
    .slice(0, FALLBACK_TOKENS * CHARS_PER_TOKEN);
  const start: Tier1Section[] = text
    ? [{ heading: '(början av dokumentet)', text, est_tokens: tokensOf(text) }]
    : [];
  return { sections: front ? [front, ...start] : start, structure: 'none' };
}

// --- entry point -------------------------------------------------------------------------------

export function extractTier1(dokId: string, doktyp: string, raw: string): Tier1Doc {
  let outcome: BetOutcome | undefined;
  let chamber: ChamberDecision | null = null;
  let r: { sections: Tier1Section[]; structure: Structure };
  if (doktyp === 'bet') {
    outcome = classifyOutcome(betDecisionText(raw));
    chamber = chamberDecision(raw);
    r = extractBet(raw);
    // What the chamber adopted instead of the committee goes first, so a token cut never drops it.
    const won = chamber ? winningReservations(raw, chamber.overrides) : [];
    if (won.length) r = { ...r, sections: [...won, ...r.sections] };
  } else if (doktyp === 'dir') {
    const text = parseRiksdagText(raw)
      .map((p) => p.text)
      .join('\n');
    r = {
      sections: text ? [{ heading: '', text, est_tokens: tokensOf(text) }] : [],
      structure: 'none',
    };
  } else r = extractConverted(raw, doktyp);
  return {
    dok_id: dokId,
    doktyp,
    stage: stageOf(doktyp, outcome),
    ...(outcome ? { outcome } : {}),
    ...(chamber ? { chamber } : {}),
    structure: r.structure,
    sections: r.sections,
    est_tokens: r.sections.reduce((n, s) => n + s.est_tokens, 0),
  };
}
