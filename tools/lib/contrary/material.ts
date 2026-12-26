/**
 * What the contrary judge reads about a decision (hemsida-fu6g): the passages of the document that
 * concern the promise, the committee's proposals with the recorded party votes, and every
 * reservation and special statement with its parties, so it can see how the promise's party acted.
 *
 * Pure: the caller reads the text files (`tools/out/riksdag-text/<dok_id>.xml` for a betänkande,
 * `tools/out/sfs-text/<sfs-key>.txt` for a law) and fetches the votes.
 */
import type { RiksdagEvidence } from '../schema.ts';
import { annotateParagraphs, parseRiksdagText } from '../riksdag-text.ts';
import type { PartyVoteMap, VoteKind } from '../votes.ts';

/** One committee point of a betänkande, with its recorded party votes when there are any. */
export interface DecisionPoint {
  punkt: string;
  rubrik: string;
  /** The committee's proposal text ("Riksdagen antar ..."). */
  forslag: string;
  votering_id: string;
  /** Party votes on the point (sakfrågan); absent for acklamation or an unclear vote. */
  votes?: PartyVoteMap;
  kind?: VoteKind;
}

export interface Dissent {
  kind: 'reservation' | 'special_statement';
  parties: string[];
  heading: string;
  text: string;
}

export interface DecisionMaterial {
  entry: RiksdagEvidence;
  sourceIds: string[];
  /** The whole document as plain text, for checking quotes verbatim. */
  fullText: string;
  /** The passages the judge is shown. */
  excerpt: string;
  points: DecisionPoint[];
  dissents: Dissent[];
  /** A law's issue date ("Utfärdad den 19 november 2026" -> 2026-11-19), when its text has one. */
  issued?: string;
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

/** The issue date of a law from its text ("Utfärdad den 19 november 2026"), ISO, or undefined. */
export function issuedOn(text: string): string | undefined {
  const m = /Utfärdad\s+den\s+(\d{1,2})\s+(\p{L}+)\s+(\d{4})/iu.exec(text);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[2]!.toLocaleLowerCase('sv'));
  const day = Number(m[1]);
  if (month < 0 || day < 1 || day > 31) return undefined;
  return `${m[3]}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const MAX_EXCERPT_CHARS = 9000;
const MAX_DISSENT_CHARS = 1500;
const WINDOW_CHARS = 700;

const fold = (s: string) => s.toLocaleLowerCase('sv');

/** Keyword stems used to pick passages: the promise keywords, folded, at least 4 characters. */
function stems(keywords: readonly string[]): string[] {
  return [...new Set(keywords.map((k) => fold(k.trim())))].filter((k) => k.length >= 4);
}

/** A betänkande's text as the judge sees it, from the raw `.text` XML. */
export function betMaterial(
  entry: RiksdagEvidence,
  sourceIds: string[],
  raw: string,
  keywords: readonly string[],
  points: DecisionPoint[],
): DecisionMaterial {
  const paras = annotateParagraphs(parseRiksdagText(raw), 'bet');
  const fullText = paras.map((p) => p.text).join('\n');
  const keys = stems(keywords);
  const dissents: Dissent[] = [];
  for (const p of paras) {
    if (p.speaker.kind !== 'reservation' && p.speaker.kind !== 'special_statement') continue;
    if (p.heading && p.speaker.parties.length > 0) {
      dissents.push({
        kind: p.speaker.kind,
        parties: p.speaker.parties,
        heading: p.text,
        text: '',
      });
      continue;
    }
    const last = dissents.at(-1);
    if (!last || last.text.length >= MAX_DISSENT_CHARS) continue;
    last.text = `${last.text}${last.text ? ' ' : ''}${p.text}`.slice(0, MAX_DISSENT_CHARS);
  }
  // Committee text: the proposal section first, then paragraphs that mention a keyword.
  const chosen: string[] = [];
  let used = 0;
  const take = (text: string) => {
    if (used >= MAX_EXCERPT_CHARS || chosen.includes(text)) return;
    const t = text.slice(0, MAX_EXCERPT_CHARS - used);
    chosen.push(t);
    used += t.length;
  };
  for (const p of paras) {
    if (/^Utskottets förslag till riksdagsbeslut/i.test(p.section) && !p.heading) take(p.text);
  }
  for (const p of paras) {
    if (p.speaker.kind === 'reservation' || p.speaker.kind === 'special_statement') continue;
    if (!p.heading && keys.some((k) => fold(p.text).includes(k))) {
      take(p.section ? `[${p.section}] ${p.text}` : p.text);
    }
  }
  return { entry, sourceIds, fullText, excerpt: chosen.join('\n\n'), points, dissents };
}

/** A law's text as the judge sees it: windows around keyword hits, merged, from the start if none. */
export function lawMaterial(
  entry: RiksdagEvidence,
  sourceIds: string[],
  text: string,
  keywords: readonly string[],
): DecisionMaterial {
  const fullText = text.replace(/\s+/g, ' ').trim();
  const lower = fold(fullText);
  const ranges: [number, number][] = [];
  for (const k of stems(keywords)) {
    for (let i = lower.indexOf(k); i !== -1; i = lower.indexOf(k, i + k.length)) {
      ranges.push([Math.max(0, i - WINDOW_CHARS), Math.min(fullText.length, i + WINDOW_CHARS)]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  let excerpt = '';
  for (const [a, b] of merged.length > 0 ? merged : [[0, MAX_EXCERPT_CHARS] as [number, number]]) {
    if (excerpt.length >= MAX_EXCERPT_CHARS) break;
    excerpt += `${excerpt ? '\n…\n' : ''}${fullText.slice(a, b)}`;
  }
  return {
    entry,
    sourceIds,
    fullText,
    excerpt: excerpt.slice(0, MAX_EXCERPT_CHARS),
    points: [],
    dissents: [],
    issued: issuedOn(fullText),
  };
}

/** Whitespace-insensitive verbatim check of a quote against a document's text. */
export function quoteInText(quote: string, text: string): boolean {
  const norm = (s: string) => s.replace(/[\s\u00ad]+/g, ' ').trim();
  const q = norm(quote);
  return q.length >= 30 && norm(text).includes(q);
}
