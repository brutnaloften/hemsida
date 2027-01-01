/** Page furniture, paragraph headings and the headed sections inside an item. */
import { squash } from './parties.ts';

export const SECTION_HEADINGS = [
  'Ärendet',
  'Ärendet i korthet',
  'Sammanfattning',
  'Interpellationen',
  'Förslag till beslut',
  'Yttranden',
  'Yrkanden',
  'Yrkanden m.m.',
  'Propositionsordning',
  'Beslutsordning',
  'Beslutsgång',
  'Votering',
  'Omröstning',
  'Beslut',
  'Reservation',
  'Reservationer',
  'Reservationer och särskilda yttranden',
  'Reservationslista',
  'Anteckning',
  'Beslutsunderlag',
  'Expedieras till',
] as const;

const isHeading = (line: string) => (SECTION_HEADINGS as readonly string[]).includes(squash(line));

/** Non-blank lines at the top and the bottom of a page that can be a header or a footer. */
const HEADER_LINES = 15;
const FOOTER_LINES = 6;

/**
 * All pages as lines, without the headers and footers that at least half of the pages repeat.
 * `keep` protects lines that look alike with their digits blanked, such as case numbers.
 */
export function documentLines(pages: readonly string[], keep: RegExp): string[] {
  const shape = (line: string) => squash(line).replace(/\d+/g, '#');
  const perPage = pages.map((page) => {
    const lines = page.split('\n').map((line) => line.replace(/\s+$/, ''));
    const filled = lines.flatMap((line, i) => (line.trim() ? [i] : []));
    const edge = new Set([...filled.slice(0, HEADER_LINES), ...filled.slice(-FOOTER_LINES)]);
    return lines.map((line, i) => ({ line, edge: edge.has(i) }));
  });
  const seen = new Map<string, number>();
  for (const lines of perPage) {
    for (const key of new Set(lines.filter((l) => l.edge).map((l) => shape(l.line)))) {
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  const threshold = Math.max(3, Math.ceil(pages.length / 2));
  return perPage.flat().flatMap(({ line, edge }) => {
    const text = squash(line);
    const content = !edge || !text || isHeading(text) || /^(§|•|Voteringslista)/.test(text);
    return content || keep.test(text) || (seen.get(shape(line)) ?? 0) < threshold ? [line] : [];
  });
}

export interface ItemBlock {
  paragraph: string;
  /** Text after the number on the heading line, possibly empty. */
  head: string;
  /** Index of the heading line. */
  start: number;
  lines: string[];
}

const HEADING = /^\s*§\s*(\d{1,4})(?:\s?([a-z])(?![\p{L}]))?(?:\s+(\p{Lu}.*))?\s*$/u;

/**
 * One block per agenda item. The paragraph numbers of a meeting are consecutive, so the agenda is
 * the longest such run; a table of contents repeats it, so each number's heading is the last one
 * before the next item's.
 */
export function splitItems(lines: readonly string[]): { items: ItemBlock[]; missing: string[] } {
  const found: { n: number; suffix: string; head: string; start: number }[] = [];
  lines.forEach((line, start) => {
    const match = HEADING.exec(line);
    if (match) {
      found.push({ n: Number(match[1]), suffix: match[2] ?? '', head: match[3] ?? '', start });
    }
  });
  const numbers = [...new Set(found.map((f) => f.n))].sort((a, b) => a - b);
  let best: number[] = [];
  let run: number[] = [];
  for (const n of numbers) {
    // One or two headings that could not be read do not end the agenda.
    run = run.length && n - run.at(-1)! <= 3 ? [...run, n] : [n];
    if (run.length > best.length) best = run;
  }
  const chosen: typeof found = [];
  let before = lines.length;
  for (const n of [...best].reverse()) {
    const candidates = found.filter((f) => f.n === n && f.start < before);
    const last = candidates.at(-1);
    if (!last) continue;
    // "§ 12 a" and "§ 12 b" share the number.
    const group = [...new Set(candidates.map((c) => c.suffix))].map((suffix) =>
      candidates.filter((c) => c.suffix === suffix).at(-1)!,
    );
    chosen.push(...group.sort((a, b) => b.start - a.start));
    before = Math.min(...group.map((g) => g.start));
  }
  chosen.reverse();
  const items = chosen.map((c, i) => ({
    paragraph: `${c.n}${c.suffix}`,
    head: c.head,
    start: c.start,
    lines: lines.slice(c.start + 1, chosen[i + 1]?.start ?? lines.length),
  }));
  const missing: string[] = [];
  for (let n = best[0] ?? 0; n <= (best.at(-1) ?? -1); n++) {
    if (!chosen.some((c) => c.n === n)) missing.push(String(n));
  }
  return { items, missing };
}

/**
 * Whether a title line runs on into the next. A short line ends the title, so that the text under a
 * heading (which may name people) is not taken for part of it.
 */
const wraps = (line: string) =>
  line.length >= 40 || /(-|,|\s(och|av|för|om|i|på|till|med|samt|den|det|en|ett))$/.test(line);

const NEW_LINE =
  /^(Motion av|Motion från|Interpellation av|Hemställan|Framställan|Rekommendation från|Svarstid|Dnr)(?!\p{L})/u;

/** The title: the heading line and what follows, up to the case number, a heading or a blank. */
export function itemTitle(block: ItemBlock, diarienummer: RegExp): string {
  const parts: string[] = block.head ? [block.head.trim()] : [];
  for (const line of block.lines) {
    const text = squash(line);
    if (!text) {
      if (parts.length) break;
      continue;
    }
    if (isHeading(text) || diarienummer.test(text) || /^[•§]/.test(text)) break;
    if (parts.length && (!wraps(parts.at(-1)!) || NEW_LINE.test(text))) break;
    parts.push(text);
    if (parts.length === 5) break;
  }
  return squash(
    parts.reduce((title, part) => {
      // "Hyppinge-\nRisinge" joins; "social- och" keeps its space.
      if (/\p{L}-$/u.test(title) && /^\p{Lu}/u.test(part)) return title + part;
      return title ? `${title} ${part}` : part;
    }, ''),
  );
}

export interface Section {
  heading: string;
  text: string;
}

/** The item's lines cut at the section headings; the first section has no heading. */
export function sections(lines: readonly string[]): Section[] {
  const out: { heading: string; lines: string[] }[] = [{ heading: '', lines: [] }];
  for (const line of lines) {
    if (isHeading(line)) out.push({ heading: squash(line), lines: [] });
    else out.at(-1)!.lines.push(line);
  }
  return out.map((s) => ({ heading: s.heading, text: s.lines.join('\n') }));
}

/** Swedish sentences of a text; "m.m." and case numbers do not end one. */
export const sentences = (text: string) => squash(text).split(/(?<=[\p{Ll})]\.)\s+(?=\p{Lu})/u);
