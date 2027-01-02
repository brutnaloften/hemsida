/** Page furniture, paragraph headings and the headed sections inside an item. */
import { squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';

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
  'Protokollsanteckning',
  'Särskilt yttrande',
  'Särskilda yttranden',
  'Omröstningsdetaljer',
  'Jäv',
  'Deltar inte i beslutet',
  'Beslutet skickas till',
  'Beslutsunderlag',
  'Expedieras till',
  'Handlingar i ärendet',
] as const;

export const isHeading = (line: string) =>
  (SECTION_HEADINGS as readonly string[]).includes(squash(line));

/** Non-blank lines at the top and the bottom of a page that can be a header or a footer. */
const HEADER_LINES = 15;
const FOOTER_LINES = 6;

const BEFORE_YEAR =
  /(?:[-–]|(?<!\p{L})(?:januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december))$/iu;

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
  let previous = '';
  return perPage.flat().flatMap(({ line, edge }) => {
    const text = squash(line);
    // A year that a title or a sentence wrapped onto its own line is not a page number.
    const wrappedYear = /^20\d\d[,.]?$/.test(text) && BEFORE_YEAR.test(previous);
    if (text) previous = text;
    if (wrappedYear) return [line];
    const content = !edge || !text || isHeading(text) || /^(§|•|Voteringslista)/.test(text);
    return content || keep.test(text) || (seen.get(shape(line)) ?? 0) < threshold ? [line] : [];
  });
}

/** A page without the header and footer lines that `furniture` matches, and the blanks among them. */
export function stripFurniture(page: string, furniture: RegExp): string {
  const lines = page.split('\n');
  const outside = (line: string) => !line.trim() || furniture.test(line);
  let from = 0;
  let to = lines.length;
  while (from < to && outside(lines[from]!)) from++;
  while (to > from && outside(lines[to - 1]!)) to--;
  return lines.slice(from, to).join('\n');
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

/** Headings that show a paragraph heading is followed by the item itself, not by a list of it. */
const SUBSTANCE = [
  'Ärendet',
  'Ärendet i korthet',
  'Sammanfattning',
  'Förslag till beslut',
  'Beslut',
  'Beslutsunderlag',
];

/** A heading line where a document's appendices begin; running text ends in a full stop. */
const APPENDIX =
  /^\s*(Bilaga|BILAGA|Reservation|Reservationslista|Voteringsbilaga|Voteringslista|Närvarolista)(?![\p{L}])(.{0,70}[^.\s])?\s*$/u;

interface Heading {
  key: string;
  n: number;
  head: string;
  start: number;
  /** A section of the item follows before the next paragraph heading. */
  substance: boolean;
  /** The line that leads into a decision follows before the next paragraph heading. */
  led: boolean;
}

/** A line that only says that an appendix begins; a list of appendices names what each one is. */
const APPENDIX_ALONE =
  /^\s*(Bilaga|BILAGA|Voteringsbilaga|Voteringslista|Närvarolista)(\s+\d{1,3})?\s*$/u;

/** From one occurrence of the first number, each next item's heading in document order. */
function chainFrom(found: readonly Heading[], keys: readonly string[], first: Heading): Heading[] {
  const chain = [first];
  for (const key of keys.slice(1)) {
    const after = found.filter((f) => f.key === key && f.start > chain.at(-1)!.start);
    const earliest = after[0];
    if (!earliest) continue;
    // A heading without sections of its own may be a reference: take a later one with sections,
    // but never one beyond the next item.
    const next = keys[keys.indexOf(key) + 1];
    const limit = found.find((f) => f.key === next && f.start > earliest.start)?.start ?? Infinity;
    chain.push(after.find((f) => f.substance && f.start < limit) ?? earliest);
  }
  return chain;
}

/**
 * The paragraphs the table of contents lists, and the headings after it: the list ends where a
 * number does not rise, which is the first item itself.
 */
function contentsOf(lines: readonly string[], found: readonly Heading[]) {
  const at = lines.findIndex((l) => squash(l) === 'Innehållsförteckning');
  const after = at < 0 ? [] : found.filter((f) => f.start > at);
  let end = after.findIndex((f, i) => i > 0 && f.n <= after[i - 1]!.n);
  if (end < 0) end = 0;
  return { keys: after.slice(0, end).map((f) => f.key), body: after.slice(end) };
}

/**
 * One block per agenda item. The paragraph numbers of a meeting are consecutive, so the agenda is
 * the longest such run. A table of contents and appendices repeat numbers: the items are the chain
 * with the most headings that are followed by sections, and the last one ends where an appendix or
 * a repeated number begins.
 *
 * With `gaps`, a number outside the run is an item only where its heading has a title, the decision's
 * lead-in follows and no appendix has begun: an appended extract of another body has numbers of its
 * own. A heading with sections that is left out is reported in `missing`, and no item runs into it.
 */
export function splitItems(
  lines: readonly string[],
  {
    gaps = false,
    decisionLead,
    reservationSection = false,
    contents = false,
    headingHead,
    bareHeadings = false,
    appendixStart,
    appendixStartOnly = false,
  }: {
    /** Take numbers outside the run too: minutes of paragraphs adjusted apart skip numbers. */
    gaps?: boolean;
    /** The line that a decision begins with; without it no number outside the run is taken. */
    decisionLead?: RegExp;
    /** "Reservation" heads a section of every item here, so it begins no appendix. */
    reservationSection?: boolean;
    /** The items are the paragraphs of the table of contents; without one there are none. */
    contents?: boolean;
    /** What must follow the number on a heading line. */
    headingHead?: RegExp;
    /** Nothing may follow it. */
    bareHeadings?: boolean;
    /** A line where the appendices begin. */
    appendixStart?: RegExp;
    /** Only `appendixStart` begins them: the text of an item names appendices of its own. */
    appendixStartOnly?: boolean;
  } = {},
): {
  items: ItemBlock[];
  missing: string[];
  /** Text after the last item that was left out mentions a reservation. */
  appendix: boolean;
} {
  const found: Heading[] = [];
  lines.forEach((line, start) => {
    const match = HEADING.exec(line);
    if (!match || (headingHead && !headingHead.test(match[3] ?? ''))) return;
    if (bareHeadings && match[3]) return;
    const n = Number(match[1]);
    found.push({
      key: `${n}${match[2] ?? ''}`,
      n,
      head: match[3] ?? '',
      start,
      substance: false,
      led: false,
    });
  });
  found.forEach((f, i) => {
    const end = found[i + 1]?.start ?? lines.length;
    const own = lines.slice(f.start + 1, end);
    f.substance = own.some((l) => SUBSTANCE.includes(squash(l)));
    f.led = decisionLead !== undefined && own.some((l) => decisionLead.test(l));
  });
  // No item comes after the appendices, so nothing there counts towards the run either.
  const first = gaps ? found.find((f) => f.led) : undefined;
  const appended = first
    ? lines.findIndex((l, at) => at > first.start && APPENDIX_ALONE.test(l))
    : -1;
  const toc = contents ? contentsOf(lines, found) : undefined;
  const before = toc ? toc.body : appended < 0 ? found : found.filter((f) => f.start < appended);
  const numbers = [...new Set(before.map((f) => f.n))].sort((a, b) => a - b);
  let best: number[] = [];
  let run: number[] = [];
  for (const n of numbers) {
    // One or two headings that could not be read do not end the agenda.
    // Where a heading is told by what follows its number, every one of them is an item, also in a
    // file of the paragraphs adjusted at once, whose numbers are far apart.
    run = headingHead || (run.length && n - run.at(-1)! <= 3) ? [...run, n] : [n];
    if (run.length > best.length) best = run;
  }
  const apart = gaps
    ? numbers.filter(
        (n) => !best.includes(n) && before.some((f) => f.n === n && f.head && f.substance && f.led),
      )
    : [];
  const keys = toc
    ? toc.keys.filter((key) => before.some((f) => f.key === key))
    : [...best, ...apart]
        .sort((a, b) => a - b)
        .flatMap((n) => [...new Set(before.filter((f) => f.n === n).map((f) => f.key))]);
  const score = (chain: Heading[]) => chain.filter((f) => f.substance).length * 1000 + chain.length;
  let chosen: Heading[] = [];
  for (const first of before.filter((f) => f.key === keys[0])) {
    const chain = chainFrom(before, keys, first);
    // On a tie the later one: a table of contents comes first.
    if (score(chain) >= score(chosen)) chosen = chain;
  }

  const leftOut = toc
    ? // A decision under a number the contents do not list.
      toc.body.filter((f) => f.led && !toc.keys.includes(f.key))
    : gaps
      ? found.filter((f) => f.head && f.substance && !chosen.some((c) => c.n === f.n))
      : [];
  let appendix = false;
  const items = chosen.map((c, i) => {
    let end = chosen[i + 1]?.start ?? lines.length;
    if (i === chosen.length - 1) {
      let stop = lines.findIndex(
        (l, at) =>
          at > c.start &&
          (appendixStart?.test(l) ||
            (!appendixStartOnly &&
              APPENDIX.test(l) &&
              !(reservationSection && /^\s*Reservation(er)?\s*$/.test(l))) ||
            found.some((f) => f.start === at && f.n <= c.n)),
      );
      if (stop >= 0) {
        appendix = lines.slice(stop).some((l) => /reserv|röst/i.test(l));
        // The date printed at the top of the appendix's page is not the item's.
        while (stop > c.start + 1 && /^\s*(20\d\d-\d\d-\d\d)?\s*$/.test(lines[stop - 1]!)) stop--;
        end = stop;
      }
    }
    // A heading that was left out ends the item before it.
    end = Math.min(end, leftOut.find((f) => f.start > c.start)?.start ?? end);
    return { paragraph: c.key, head: c.head, start: c.start, lines: lines.slice(c.start + 1, end) };
  });
  const missing: string[] = toc ? toc.keys.filter((key) => !chosen.some((c) => c.key === key)) : [];
  for (let n = best[0] ?? 0; !toc && n <= (best.at(-1) ?? -1); n++) {
    if (!chosen.some((c) => c.n === n)) missing.push(String(n));
  }
  for (const { n } of leftOut) {
    if (!missing.includes(String(n))) missing.push(String(n));
  }
  return { items, missing, appendix };
}

/**
 * Whether a title line runs on into the next. A short line ends the title, so that the text under a
 * heading (which may name people) is not taken for part of it.
 */
const wraps = (line: string) =>
  line.length >= 40 ||
  /(-|,|\s(och|av|för|om|i|på|till|med|samt|den|det|en|ett|enligt))$/.test(line);

const NEW_LINE =
  /^(Motion av|Motion från|Interpellation av|Hemställan|Framställan|Rekommendation från|Svarstid|Dnr)(?!\p{L})/u;

/** More lines than a title takes; one that still runs on here is marked as cut. */
const TITLE_LINES = 10;

/** Whether a case number line ends the text that starts at the first line, with no gap between. */
function endsAtCaseNumber(lines: readonly string[], diarienummer: RegExp): boolean {
  const first = lines.findIndex((l) => l.trim());
  for (const line of lines.slice(first, first + TITLE_LINES + 1)) {
    const text = squash(line);
    if (diarienummer.test(text)) return true;
    if (!text || isHeading(text) || /^[•§]/.test(text)) return false;
  }
  return false;
}

/** The title: the heading line and what follows, up to the case number, a heading or a blank. */
export function itemTitle(
  block: ItemBlock,
  diarienummer: RegExp,
  untilBreak = false,
  stop?: RegExp,
  runsToCaseNumber = false,
): string {
  // Where the case number closes the title, every line before it is part of it.
  const closed = runsToCaseNumber && endsAtCaseNumber(block.lines, diarienummer);
  const parts: string[] = block.head ? [block.head.trim()] : [];
  let cut = false;
  for (const line of block.lines) {
    const text = squash(line);
    if (!text) {
      if (parts.length) break;
      continue;
    }
    if (isHeading(text) || diarienummer.test(text) || /^[•§]/.test(text)) break;
    if (stop?.test(text)) break;
    if (!closed && parts.length && ((!untilBreak && !wraps(parts.at(-1)!)) || NEW_LINE.test(text)))
      break;
    if (parts.length === TITLE_LINES) {
      cut = true;
      break;
    }
    parts.push(text);
  }
  const title = squash(
    parts.reduce((title, part) => {
      // "Hyppinge-\nRisinge" and "Hudiksvall–\nNordanstig" join; "social- och" keeps its space.
      if (/(?:\p{L}-|\p{Ll}–)$/u.test(title) && /^\p{Lu}/u.test(part)) return title + part;
      return title ? `${title} ${part}` : part;
    }, ''),
  );
  return cut ? `${title} …` : title;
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

/** The sections where the council's own handling is recorded; the others retell other bodies'. */
const VOTING = [
  'Beslut',
  'Beslutsgång',
  'Beslutsordning',
  'Propositionsordning',
  'Votering',
  'Omröstning',
];

const LIST_HEADING = /^\s*(Voteringsbilaga|Voteringslista(:?\s*§.*)?)\s*$/;

/**
 * An item's lines without the vote appendices printed in it: each runs from its heading to its
 * result line or the next section. Running text that only mentions a list is kept.
 */
export function withoutVoteLists(lines: readonly string[]): string[] {
  let inside = false;
  return lines.filter((line) => {
    if (LIST_HEADING.test(line)) inside = true;
    else if (inside && isHeading(line)) inside = false;
    if (!inside) return true;
    if (/^\s*Resultat(\s+\d+){2,4}\s*$/.test(line)) inside = false;
    return false;
  });
}

export const votingSections = (parts: readonly Section[]): Section[] =>
  parts.filter((p) => VOTING.includes(p.heading));

/**
 * Swedish sentences of a text. "m.fl.", "m.m." and "inkl." do not end one, and neither does a case number.
 */
export const sentences = (text: string): string[] =>
  squash(text)
    .split(
      /(?<=[\p{L}\d)”"]\.)(?<!m\.fl\.)(?<!m\.m\.)(?<!godkänd\.)(?<!inkl\.) (?=[\p{Lu}(]|\d+ ledamöter)/u,
    )
    .filter(Boolean);
