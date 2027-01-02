/** Vote appendices (who voted what, summed by party) and the totals the items state. */
import type { LocalVote, LocalVoteRow } from '../../schema.ts';
import { safeMeaning } from './names.ts';
import { escapeRegExp, hasPartyMark, partyCode, partyMarks, squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';
import {
  ABSTAINED,
  ABSTAINED_ABSENT,
  BEFORE_FIGURES,
  FIGURES,
  NUMBERED_FIGURES,
  NUMBERED_NO,
  NUMBERED_YES,
  WORDING_BOTH,
  WORDING_NO,
  WORDING_YES,
  NO_PLACE_SHAPES,
  type PlaceShapes,
} from './shapes.ts';
import { sentences, type Section } from './text.ts';
import type { ParseWarning } from './types.ts';

type Answer = 0 | 1 | 2 | 3;

export interface VoteList {
  /** From the list's own heading; else the item it is printed in. */
  paragraph?: string;
  /** The appendix's number, where the text cites it for each vote. */
  number?: string;
  /** Line number where it was found, plain or layout text. */
  line: number;
  /** One entry per member: the party as written, and the answer. Names are not kept. */
  rows: { party: string; answer: Answer }[];
  /** A mark could not be tied to one member: the rows are not used. */
  unclear?: boolean;
  /** The result the list itself states: yes, no, abstain, absent. */
  stated?: Figures;
}

export type Figures = [number, number, number | null, number | null];

const ANSWERS: Record<string, Answer> = { ja: 0, nej: 1, avstår: 2, avst: 2, frånvarande: 3 };

const LIST_START = /^\s*Voteringslista:?\s*§\s*(\d+[a-z]?)/;
const RESULT = /^\s*Resultat\s+(\d+)\s+(\d+)(?:\s+(\d+))?(?:\s+(\d+))?\s*$/;

const columnAnswers = (header: string) =>
  [...header.matchAll(/(?<!\p{L})(Ja|Nej|Avstår|Avst|Frånv\p{L}*)/gu)].map((m) => ({
    at: m.index,
    answer: m[1]!.startsWith('Frånv') ? 3 : ANSWERS[m[1]!.toLowerCase()]!,
  }));

/**
 * A result line's figures by the header's columns. Undefined when they cannot be told apart: fewer
 * or more figures than columns, or a third figure without a header.
 */
function resultFigures(m: RegExpExecArray, header: string): Figures | undefined {
  const values = m
    .slice(1)
    .filter((v) => v !== undefined)
    .map(Number);
  const answers = header ? columnAnswers(header).map((c) => c.answer) : [0, 1];
  if (values.length !== answers.length || !answers.includes(0) || !answers.includes(1)) return;
  const of = (answer: number) => {
    const at = answers.indexOf(answer as Answer);
    return at < 0 ? null : values[at]!;
  };
  return [of(0)!, of(1)!, of(2), of(3)];
}

/** "Name (P), Ledamot Ja", one per line with wrapping or several in a line. */
function namedRows(block: string): VoteList['rows'] {
  const pattern = new RegExp(
    String.raw`${partyMarks().source}([^()]{0,60}?)\s(Ja|Nej|Avstår|Frånvarande)(?=\s|[,;.]|$)`,
    'gu',
  );
  return [...squash(block).matchAll(pattern)].map((m) => ({
    party: m[1]!,
    answer: ANSWERS[m[3]!.toLowerCase()]!,
  }));
}

const COLUMN_HEADER = /\bLedamot\b.*\bJa\b.*\bNej\b/;

/**
 * A table with an X per member: the column nearest the X is the answer. A member's row without an X
 * is closed when the next member starts; `unclear` when an X cannot be tied to one member.
 */
function columnRows(lines: readonly string[]): { rows: VoteList['rows']; unclear: boolean } {
  let columns: { at: number; answer: Answer }[] = [];
  let tolerance = 0;
  let buffer = '';
  let mark: number | undefined;
  let unclear = false;
  const rows: VoteList['rows'] = [];
  for (const line of lines) {
    if (COLUMN_HEADER.test(line)) {
      columns = columnAnswers(line);
      const gaps = columns.slice(1).map((c, i) => c.at - columns[i]!.at);
      tolerance = Math.floor(Math.min(...gaps) * 0.6);
      buffer = '';
      mark = undefined;
      continue;
    }
    const x = /\sX\s*$/.exec(line);
    const named = hasPartyMark(line);
    // The member before had no X.
    if (named && mark === undefined && hasPartyMark(buffer)) buffer = '';
    // An X below a member who had none may be the next one's, whose name has wrapped.
    if (x && !named && hasPartyMark(buffer)) unclear = true;
    if (x) mark = x.index + 1;
    buffer += ` ${x ? line.slice(0, x.index) : line}`;
    const party = partyMarks().exec(buffer);
    // A wrapped name may put the X on its first line.
    if (mark === undefined || !party) continue;
    const nearest = [...columns].sort((a, b) => Math.abs(a.at - mark!) - Math.abs(b.at - mark!))[0];
    // A row that fits no column is left out, and the sums then do not match the totals.
    if (nearest && Math.abs(nearest.at - mark) <= tolerance) {
      rows.push({ party: party[1]!, answer: nearest.answer });
    }
    buffer = '';
    mark = undefined;
  }
  return { rows, unclear };
}

/** Lists that start at "Voteringslista: § n" and end at "Resultat a b c", one per vote. */
export function resultLists(lines: readonly string[], format: 'named' | 'columns'): VoteList[] {
  const lists: VoteList[] = [];
  let paragraph: string | undefined;
  let block: string[] = [];
  let header = '';
  let start = 0;
  lines.forEach((line, i) => {
    const heading = LIST_START.exec(line);
    if (heading) {
      paragraph = heading[1];
      block = [];
      header = '';
      start = i;
      return;
    }
    if (paragraph === undefined) return;
    if (COLUMN_HEADER.test(line) && !hasPartyMark(line)) header = line;
    const result = RESULT.exec(line);
    if (!result) {
      block.push(line);
      return;
    }
    const table =
      format === 'columns'
        ? columnRows(header && !block.includes(header) ? [header, ...block] : block)
        : { rows: namedRows(block.join('\n')), unclear: false };
    const stated = resultFigures(result, header);
    lists.push({ paragraph, line: start, ...table, ...(stated ? { stated } : {}) });
    block = [];
    start = i;
  });
  return lists;
}

const SUMMED_HEADING = /Voteringslista nr\. (\d+)\s*$/u;
const SUMMED_COLUMNS = /^\s*Ledamöter\s+Parti(?!\p{L}).*\sJa\s+Nej\s+Avst\s+Frånv\s+Kvitt/u;
const SUMMED_RESULT = /^\s*SUMMA:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/u;

/**
 * A party mark that a narrow column wrapped around its member's line ("(SV", the name and the X,
 * "G)"), put on the line after it.
 */
function joinWrappedMarks(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const start = /^\s*\((\p{Lu}{1,3})\s*$/u.exec(lines[i]!)?.[1];
    const end = /^\s*(\p{Lu}{1,3})\)\s*$/u.exec(lines[i + 2] ?? '')?.[1];
    if (start && end) {
      out.push(lines[i + 1]!, `(${start}${end})`);
      i += 2;
    } else out.push(lines[i]!);
  }
  return out;
}

/**
 * Lists headed "Voteringslista nr. 2": a table with an X per member, its header repeated on each
 * page after the "Transport:" sums, and "SUMMA:" with yes, no, abstain, absent and paired. Read from
 * the grid layout. A list with paired members, who have no column in the stored figures, keeps
 * totals only; a table without its sums is no list.
 */
export function summedLists(
  lines: readonly string[],
): (VoteList & { number: string; nth: number })[] {
  const lists: (VoteList & { number: string; nth: number })[] = [];
  // The second day of a meeting numbers its lists from 1 again.
  const seen = new Map<string, number>();
  let open: { number: string; nth: number; line: number; lines: string[] } | undefined;
  lines.forEach((line, i) => {
    const heading = SUMMED_HEADING.exec(line);
    if (heading) {
      const nth = seen.get(heading[1]!) ?? 0;
      seen.set(heading[1]!, nth + 1);
      open = { number: heading[1]!, nth, line: i, lines: [] };
      return;
    }
    if (!open) return;
    const result = SUMMED_RESULT.exec(line);
    if (!result) {
      // The column reader knows the header by "Ledamot".
      open.lines.push(SUMMED_COLUMNS.test(line) ? line.replace('Ledamöter', 'Ledamot  ') : line);
      return;
    }
    const [yes, no, abstain, absent, paired] = result.slice(1).map(Number);
    const table = columnRows(
      joinWrappedMarks(open.lines).filter((l) => !/^\s*Transport:/u.test(l)),
    );
    lists.push({
      number: open.number,
      nth: open.nth,
      line: open.line,
      ...table,
      stated: [yes!, no!, abstain!, absent!],
      ...(paired ? { unclear: true } : {}),
    });
    open = undefined;
  });
  return lists;
}

const GROUP =
  /^\s*(?:(?:Röstat\s+(JA|NEJ|Avstår)|(Frånvarande))|(Ja|Nej)-röst(?:er)? avger:|(Avstår) gör:)\s*$/i;
/** Stockholm's appendix names the agenda item and the vote. */
const NUMBERED_LIST = /Voteringsbeskrivning:\s*Ärende (\d+) votering \d+/;
/** Paired members, who neither vote nor count as absent; the stored figures have no column. */
const PAIRED = /^\s*Kvittade\s*$/;

const GROUP_END = /^\s*(§|Reservationslista|Voteringsbilaga|Beslutsunderlag)/;
const COUNTS =
  /Antal Ja:\s*(\d+)\s*Antal Nej:\s*(\d+)\s*Antal Avstår:\s*(\d+)(?:\s*Antal Frånvarande:\s*(\d+))?/;

/** A heading per answer followed by "Name (P), Name (P), …". */
export function groupedLists(lines: readonly string[]): VoteList[] {
  const lists: VoteList[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^\s*(?:Voteringsbilaga|Omröstningsdetaljer)\s*$/.test(lines[i]!)) {
      i++;
      continue;
    }
    const start = i++;
    const groups: Record<number, string> = {};
    let current: Answer | undefined;
    let preamble = '';
    let paired = false;
    let pairedMembers = false;
    for (; i < lines.length && !GROUP_END.test(lines[i]!); i++) {
      const group = GROUP.exec(lines[i]!);
      if (PAIRED.test(lines[i]!)) paired = true;
      else if (group) {
        paired = false;
        current = ANSWERS[(group[1] ?? group[2] ?? group[3] ?? group[4])!.toLowerCase()];
      } else if (paired) pairedMembers ||= hasPartyMark(lines[i]!);
      else if (current === undefined) preamble += ` ${lines[i]}`;
      else groups[current] = `${groups[current] ?? ''} ${lines[i]}`;
    }
    const counts = COUNTS.exec(squash(preamble));
    const rows = Object.entries(groups).flatMap(([answer, text]) =>
      [...squash(text).matchAll(partyMarks())].map((m) => ({
        party: m[1]!,
        answer: Number(answer) as Answer,
      })),
    );
    const stated = counts
      ? ([
          Number(counts[1]),
          Number(counts[2]),
          Number(counts[3]),
          counts[4] === undefined ? null : Number(counts[4]),
        ] satisfies Figures)
      : undefined;
    const paragraph = NUMBERED_LIST.exec(squash(preamble))?.[1];
    lists.push({
      line: start,
      rows,
      ...(paragraph ? { paragraph } : {}),
      ...(pairedMembers ? { unclear: true } : {}),
      ...(stated ? { stated } : {}),
    });
  }
  return lists;
}

const SHEET_CHAIR = /^\s*Ordförande:\s/;
const SHEET_FIGURE = /^\s*(Ja|Nej|Avstår|Frånvarande|Totalt)(?: - [\p{L} ]{1,20}?)? (\d+)\s*$/u;
const SHEET_GROUP = /^\s*Följande personer har röstat: (Ja|Nej|Avstår|Frånvarande)(?![\p{L}])/u;
// The attendance table ("Namn Titel …") names members with their parties too.
const SHEET_END =
  /^\s*(?:§\s*\d|Ordförande:|Namn\s+Titel\s|(?:Underbilaga|Voteringsbilaga)(?![\p{L}]))/u;

/**
 * A sheet per vote: "Ordförande: …", "Starttid …", the figures and the names per answer. A sheet
 * whose figures do not add up to its own total keeps totals only.
 */
export function sheetLists(lines: readonly string[]): VoteList[] {
  const lists: VoteList[] = [];
  for (let i = 0; i < lines.length; i++) {
    const next = lines.slice(i + 1, i + 4).find((l) => l.trim());
    if (!SHEET_CHAIR.test(lines[i]!) || !/^\s*Starttid\s/.test(next ?? '')) continue;
    const start = i;
    const figures: Record<string, number> = {};
    const groups: Record<number, string> = {};
    let current: Answer | undefined;
    for (i++; i < lines.length && !SHEET_END.test(lines[i]!); i++) {
      const group = SHEET_GROUP.exec(lines[i]!);
      const figure = current === undefined ? SHEET_FIGURE.exec(lines[i]!) : null;
      if (group) current = ANSWERS[group[1]!.toLowerCase()];
      else if (figure) figures[figure[1]!] = Number(figure[2]);
      else if (current !== undefined) groups[current] = `${groups[current] ?? ''} ${lines[i]}`;
    }
    // The line that ended the sheet may start the next one.
    i--;
    const rows = Object.entries(groups).flatMap(([answer, text]) =>
      [...squash(text).matchAll(partyMarks())].map((m) => ({
        party: m[1]!,
        answer: Number(answer) as Answer,
      })),
    );
    const { Ja: yes, Nej: no, Avstår: abstain, Frånvarande: absent, Totalt: total } = figures;
    if (yes === undefined || no === undefined) {
      lists.push({ line: start, rows, unclear: true });
      continue;
    }
    const stated: Figures = [yes, no, abstain ?? null, absent ?? null];
    const sum = yes + no + (abstain ?? 0) + (absent ?? 0);
    lists.push({
      line: start,
      rows,
      stated,
      ...(total !== undefined && total !== sum ? { unclear: true } : {}),
    });
  }
  return lists;
}

const NUMBERED_HEADING = /^\s*Voteringslista (\d+), [Bb]ilaga \d+\s*$/u;
const NUMBERED_FIGURE =
  /^\s*(?:\d{1,2}:\d\d\s+)?(Ja|Nej|Avstår|Frånvarande)(?:\s*-\s*|\s+)(\d+)\s*$/u;

/**
 * Lists headed "Voteringslista 2, bilaga 3" (the heading repeated on later pages): "Ja - 67" figures,
 * then "Name (P) Ja" rows. A list without figures for yes and no, such as a secret ballot's, is
 * none. The paragraph is that of the item that cites the list's number.
 */
export function numberedLists(lines: readonly string[]): (VoteList & { number: string })[] {
  const blocks = new Map<string, { line: number; lines: string[] }>();
  let current: string | undefined;
  lines.forEach((line, i) => {
    const heading = NUMBERED_HEADING.exec(line);
    if (heading) {
      current = heading[1]!;
      if (!blocks.has(current)) blocks.set(current, { line: i, lines: [] });
    } else if (current !== undefined) blocks.get(current)!.lines.push(line);
  });
  return [...blocks].flatMap(([number, block]) => {
    const figures: Record<string, number> = {};
    const rows: string[] = [];
    for (const line of block.lines) {
      const figure = NUMBERED_FIGURE.exec(line);
      if (figure) figures[figure[1]!] = Number(figure[2]);
      else rows.push(line);
    }
    const { Ja: yes, Nej: no, Avstår: abstain, Frånvarande: absent } = figures;
    if (yes === undefined || no === undefined) return [];
    const stated: Figures = [yes, no, abstain ?? null, absent ?? null];
    return [{ number, line: block.line, rows: namedRows(rows.join('\n')), stated }];
  });
}

const ATTACHED_HEADING = /^\s*Protokollsbilaga (\d+)\s*$/u;
const ATTACHED_COLUMNS = /^\s*Ledamot\s+Ja\s+Nej\s+Avstår/u;
const ATTACHED_RESULT = /(?:^|\s)Resultat((?:\s+\d+){2,3})\s*$/u;
const ATTACHED_CELL = /\s*(\p{Lu}[^\d]*?)\s+(Ja|Nej|Avstår|Frånvarande|Deltar inte\.?)(?=\s|$)/gu;

/** The party the document writes after a name, when it writes only one. */
function partyElsewhere(document: string, name: string): string {
  const pattern = new RegExp(`(?<![\\p{L}-])${escapeRegExp(name)} ${partyMarks().source}`, 'gu');
  const found = new Set([...document.matchAll(pattern)].map((m) => m[1]!));
  return found.size === 1 ? [...found][0]! : '';
}

/**
 * Lists headed "Protokollsbilaga 58": after the column header, rows of "Name (P) Ja", two to a
 * line, and "Resultat 34 31". A line with anything else makes the list unclear. A member printed
 * without a party is given the one the document writes after the same name elsewhere. The longer of
 * the two columns is read on below the result. The same appendix printed again is passed over.
 */
export function attachedLists(
  lines: readonly string[],
  document: string,
): (VoteList & { number: string })[] {
  const text = squash(document);
  const lists: (VoteList & { number: string })[] = [];
  let heading: { number: string; line: number } | undefined;
  let open: (VoteList & { number: string }) | undefined;
  // A table without a result is none.
  function close() {
    if (open?.stated && !lists.some((l) => l.number === open!.number)) lists.push(open);
    open = undefined;
  }
  lines.forEach((line, i) => {
    const found = ATTACHED_HEADING.exec(line);
    if (found) {
      close();
      heading = { number: found[1]!, line: i };
      return;
    }
    if (heading && ATTACHED_COLUMNS.test(line)) {
      open = { ...heading, rows: [] };
      heading = undefined;
      return;
    }
    if (!open) return;
    const result = ATTACHED_RESULT.exec(line);
    let rest = squash(result ? line.slice(0, result.index) : line);
    const cells = [...rest.matchAll(ATTACHED_CELL)];
    for (const [cell] of cells) rest = rest.replace(cell.trim(), '');
    // The longer column goes on below the result; anything else there ends the table.
    if (open.stated && squash(rest)) return close();
    for (const [, who, answer] of cells) {
      // Taking no part is no answer, and the result does not count it.
      if (answer!.startsWith('Deltar')) continue;
      const mark = [...who!.matchAll(partyMarks())].at(-1)?.[1];
      open.rows.push({
        party: mark ?? partyElsewhere(text, who!),
        answer: ANSWERS[answer!.toLowerCase()]!,
      });
    }
    if (squash(rest)) open.unclear = true;
    if (!result) return;
    const [yes, no, abstain] = result[1]!.trim().split(/\s+/).map(Number);
    open.stated = [yes!, no!, abstain ?? null, null];
  });
  close();
  return lists;
}

const SEATED_HEADING = /^\s*bilaga (\d+)\s*$/iu;
const SEATED_FIGURE = /^\s*Antal (Ja|Nej|Avstår|Frånvarande|Frånv)(?: \([^)]*\))?:\s*(\d+)\s*$/u;
const SEATED_ROW =
  /(?<!\p{L})(\p{Lu}{1,3}) \d{1,3} (?:Ordförande|\d:e v(?:ice)? [Oo]rd(?:f|förande)|Ledamot|Ersättare) (Ja|Nej|Avstår|Frånvarande)(?!\p{L})/gu;

/**
 * Appendices headed "Bilaga 2": "Antal Ja: 42" figures, then a table of "Name Party Seat Function
 * Answer". Only the party and the answer are taken, and a name may wrap. An appendix without
 * figures for yes and no (the attendance list) is none.
 */
export function seatedLists(lines: readonly string[]): (VoteList & { number: string })[] {
  const blocks: { number: string; line: number; lines: string[] }[] = [];
  lines.forEach((line, i) => {
    const heading = SEATED_HEADING.exec(line);
    if (heading) blocks.push({ number: heading[1]!, line: i, lines: [] });
    else blocks.at(-1)?.lines.push(line);
  });
  return blocks.flatMap(({ number, line, lines: own }) => {
    const figures: Record<string, number> = {};
    for (const l of own) {
      const figure = SEATED_FIGURE.exec(l);
      if (figure) figures[figure[1] === 'Frånv' ? 'Frånvarande' : figure[1]!] = Number(figure[2]);
    }
    const { Ja: yes, Nej: no, Avstår: abstain, Frånvarande: absent } = figures;
    if (yes === undefined || no === undefined) return [];
    const rows = [...squash(own.join('\n')).matchAll(SEATED_ROW)].map(([, party, answer]) => ({
      party: party!,
      answer: ANSWERS[answer!.toLowerCase()]!,
    }));
    const stated: Figures = [yes, no, abstain ?? null, absent ?? null];
    return [{ number, line, rows, stated }];
  });
}

/** "Bilaga § 100 Votering.", "Bilaga 1 § 230 Votering." or "Bilaga § 205:2 Votering." */
const APPENDED_HEADING = /^\s*Bilaga(?:\s+\d+)?\s*§\s*(\d+)(?::\d+)?\s+Votering\./u;
const APPENDED_FIGURE = /^\s*(Ja|Nej|Avstår|Frånvarande):?\s+(\d+)\s*$/u;
/** A seat number, a name, the party and the answer. */
const APPENDED_ROW =
  /^\s*\d{1,3}\s+\D+?\(([^()]{1,30})\)\s+(Ja|Nej|Avstår|Frånvarande|Ej röstat)\s*$/u;

/**
 * Appendices headed by their paragraph: "Ja: 55" figures and one "seat name (P) Ja" row per member.
 * A member who did not vote has no answer and is in no figure. Where a figure for the absent has no
 * rows, the list states none. A heading without figures for yes and no (the list of appendices) is
 * none.
 */
export function appendedLists(lines: readonly string[]): VoteList[] {
  const blocks: { paragraph?: string; line: number; lines: string[] }[] = [];
  lines.forEach((line, i) => {
    // Any other appendix ends the list before it.
    if (/^\s*Bilaga(?!\p{L})/u.test(line)) {
      blocks.push({ paragraph: APPENDED_HEADING.exec(line)?.[1], line: i, lines: [] });
    } else blocks.at(-1)?.lines.push(line);
  });
  return blocks.flatMap(({ paragraph, line, lines: own }) => {
    if (paragraph === undefined) return [];
    const figures: Record<string, number> = {};
    const rows: VoteList['rows'] = [];
    for (const l of own) {
      const figure = APPENDED_FIGURE.exec(l);
      if (figure) figures[figure[1]!] = Number(figure[2]);
      const row = APPENDED_ROW.exec(l);
      if (row && row[2] !== 'Ej röstat') {
        rows.push({ party: row[1]!, answer: ANSWERS[row[2]!.toLowerCase()]! });
      }
    }
    const { Ja: yes, Nej: no, Avstår: abstain, Frånvarande: absent } = figures;
    if (yes === undefined || no === undefined) return [];
    // Older minutes state the absent and list none of them.
    const listed = rows.some((r) => r.answer === ANSWERS.frånvarande);
    const stated: Figures = [yes, no, abstain ?? null, listed ? (absent ?? null) : null];
    return [{ paragraph, line, rows, stated }];
  });
}

export interface Statement {
  totals: Figures;
  /** The number of the appendix with this vote's list, where the next sentence cites it. */
  list?: string;
  meaning: LocalVote['meaning'];
}

const noMeaning = (): LocalVote['meaning'] => ({ yes: null, no: null });
const matches = (shapes: readonly RegExp[], s: string) => shapes.some((shape) => shape.test(s));
const count = (word: string) => (/^inga$/i.test(word) ? 0 : Number(word));

/** The wording in the sentences right before figures, if it is complete and nothing intervenes. */
function wordingBefore(said: readonly string[], at: number, profile: MinutesProfile) {
  const place = profile.shapes ?? NO_PLACE_SHAPES;
  let i = at - 1;
  while (i >= 0 && matches(BEFORE_FIGURES, said[i]!)) i--;
  const both =
    i >= 0
      ? [...WORDING_BOTH, ...(place.wordingBoth ?? [])]
          .map((shape) => shape.exec(said[i]!))
          .find(Boolean)
      : undefined;
  const first = (shapes: readonly RegExp[], s: string) =>
    shapes.map((shape) => shape.exec(s)).find(Boolean) ?? null;
  const no = i >= 0 ? first([WORDING_NO, ...(place.wordingNo ?? [])], said[i]!) : null;
  const yes = no && i > 0 ? first([WORDING_YES, ...(place.wordingYes ?? [])], said[i - 1]!) : null;
  const found = both?.groups ?? (yes && no ? { ...yes.groups, ...no.groups } : undefined);
  if (!found) return undefined;
  return { yes: safeMeaning(found.yes!, profile), no: safeMeaning(found.no!, profile) };
}

/** The wording of the vote with this number in a section that words several before their figures. */
function wordingNumbered(said: readonly string[], n: string, profile: MinutesProfile) {
  const at = said.findIndex((s) => NUMBERED_YES.exec(s)?.groups?.n === n);
  const yes = at < 0 ? undefined : NUMBERED_YES.exec(said[at]!)!.groups!.yes;
  const no = at < 0 ? undefined : NUMBERED_NO.exec(said[at + 1] ?? '')?.groups?.no;
  if (!yes || !no) return undefined;
  return { yes: safeMeaning(yes, profile), no: safeMeaning(no, profile) };
}

const figuresOf = (sentence: string, place: PlaceShapes) =>
  [...FIGURES, ...(place.figures ?? [])].map((shape) => shape.exec(sentence)).find(Boolean) ??
  undefined;

const CITES_APPENDIX = /(?<!\p{L})redovisas i protokollsbilaga (\d+)/u;

const splitAgain = (said: string[], { resplit }: PlaceShapes) =>
  resplit ? said.flatMap((s) => s.split(resplit)) : said;

/** What the sentences after the figures at `at` say, where a place words it in several. */
function figureTail(said: readonly string[], at: number, { figureTail: shapes }: PlaceShapes) {
  let abstained: number | undefined;
  let absent: number | undefined;
  let list: string | undefined;
  for (let i = at + 1; shapes && i < said.length; i++) {
    const s = said[i]!;
    const a = shapes.abstained.exec(s)?.groups?.n;
    const b = shapes.absent.exec(s)?.groups?.n;
    const c = shapes.list.exec(s)?.groups?.list;
    if (a !== undefined) abstained = Number(a);
    else if (b !== undefined) absent = Number(b);
    else if (c !== undefined) list = c;
    else break;
  }
  return { abstained, absent, list };
}

/** A wording of `unnamedProposal`, named by the heading above the figures at `at`, or none. */
function namedProposal(
  meaning: LocalVote['meaning'],
  said: readonly string[],
  at: number,
  profile: MinutesProfile,
): LocalVote['meaning'] {
  const unnamed = profile.shapes?.unnamedProposal;
  if (!unnamed || meaning.yes !== unnamed.yes || meaning.no !== unnamed.no) return meaning;
  let i = at - 1;
  // Never past the figures of the vote before.
  while (i >= 0 && !unnamed.put.test(said[i]!) && !figuresOf(said[i]!, profile.shapes!)) i--;
  const subject = i < 0 ? undefined : unnamed.heading.exec(said[i]!)?.groups?.subject;
  if (!subject) return noMeaning();
  const about = ` om ${subject[0]!.toLowerCase()}${subject.slice(1)}`;
  const yes = safeMeaning(unnamed.yes + about, profile);
  const no = safeMeaning(unnamed.no + about, profile);
  return yes && no ? { yes, no } : noMeaning();
}

/** The votes one section reports in known sentences. */
export function statements(text: string, profile: MinutesProfile): Statement[] {
  const place = profile.shapes ?? NO_PLACE_SHAPES;
  const said = splitAgain(sentences(text), place);
  const votes = said.flatMap((sentence, i) => {
    const m = figuresOf(sentence, place);
    if (!m) return [];
    const next = said[i + 1] ?? '';
    const abstained = ABSTAINED.exec(next);
    const both = ABSTAINED_ABSENT.exec(next);
    // A sentence that words the vote and gives its figures names them.
    const { yes, no, for: ayes, against: noes } = m.groups ?? {};
    const third = ayes === undefined ? m[3] : undefined;
    const tail = figureTail(said, i, place);
    const totals: Figures = [
      Number(ayes ?? m[1]),
      Number(noes ?? m[2]),
      // Some places give the abstentions in the sentence of the figures.
      third
        ? Number(third)
        : abstained
          ? Number(abstained[1])
          : both
            ? count(both[1]!)
            : (tail.abstained ?? null),
      both ? count(both[2]!) : (tail.absent ?? null),
    ];
    const n = NUMBERED_FIGURES.exec(sentence)?.[1];
    const own =
      yes !== undefined && no !== undefined
        ? { yes: safeMeaning(yes, profile), no: safeMeaning(no, profile) }
        : undefined;
    const meaning =
      own ?? (n ? wordingNumbered(said, n, profile) : wordingBefore(said, i, profile));
    const list = tail.list ?? m.groups?.list ?? CITES_APPENDIX.exec(next)?.[1];
    return [
      {
        at: i,
        totals,
        meaning,
        numbered: own !== undefined || (n !== undefined && meaning !== undefined),
        ...(list ? { list } : {}),
      },
    ];
  });
  if (place.figurePair) {
    const [forYes, forNo] = place.figurePair;
    said.forEach((sentence, i) => {
      const yes = forYes.exec(sentence)?.groups;
      const no = yes && forNo.exec(said[i + 1] ?? '')?.groups;
      if (!yes || !no) return;
      const meaning = { yes: safeMeaning(yes.yes!, profile), no: safeMeaning(no.no!, profile) };
      // Each vote has its own wording, so it counts as tied like a numbered one.
      const abstained =
        no.abstained ?? place.pairAbstained?.exec(said[i + 2] ?? '')?.groups?.abstained;
      const abstain = abstained === undefined ? null : abstained === 'En' ? 1 : Number(abstained);
      votes.push({
        at: i,
        totals: [Number(yes.n), Number(no.n), abstain, null],
        meaning,
        numbered: true,
      });
    });
  }
  // With several votes every one needs its own wording, and none may be left over.
  const wordings = said.filter((s) =>
    matches(
      [...WORDING_BOTH, ...(place.wordingBoth ?? []), WORDING_NO, ...(place.wordingNo ?? [])],
      s,
    ),
  ).length;
  const tied =
    votes.length < 2 ||
    votes.every((v) => v.numbered) ||
    (wordings === votes.length && votes.every((v) => v.meaning !== undefined));
  return votes.map((v) => ({
    ...('list' in v ? { list: v.list } : {}),
    totals: v.totals,
    meaning: namedProposal((tied ? v.meaning : undefined) ?? noMeaning(), said, v.at, profile),
  }));
}

/** Looks like figures or a wording of a vote. */
const SPEAKS_OF_FIGURES =
  /\d+[^.]{0,40}röst|röst[^.]{0,40}\d|\d+ (ja|nej)(?!\p{L})|(?<!\p{L})röstar(?!\p{L})/iu;

/**
 * The votes of one item, from its voting sections. The same figures under two headings are one
 * vote restated. `unread`: a sentence about figures or answers was not understood, and then no
 * wording is tied to any vote.
 */
export function itemStatements(
  parts: readonly Section[],
  profile: MinutesProfile,
): { votes: Statement[]; repeated: boolean; unread: boolean } {
  const read = parts.flatMap((p) =>
    statements(p.text, profile).map((s) => ({ heading: p.heading, s })),
  );
  const votes: Statement[] = [];
  const from: string[] = [];
  let repeated = false;
  for (const { heading, s } of read) {
    const same = votes.findIndex(
      (v, i) => from[i] !== heading && v.totals[0] === s.totals[0] && v.totals[1] === s.totals[1],
    );
    if (same >= 0) {
      repeated = true;
      continue;
    }
    votes.push(s);
    from.push(heading);
  }
  const place = profile.shapes ?? NO_PLACE_SHAPES;
  const known = (s: string) =>
    figuresOf(s, place) !== undefined ||
    matches(
      [
        ...WORDING_BOTH,
        ...(place.wordingBoth ?? []),
        WORDING_YES,
        WORDING_NO,
        ...(place.wordingYes ?? []),
        ...(place.wordingNo ?? []),
        ...(place.besideVote ?? []),
        NUMBERED_YES,
        NUMBERED_NO,
        ...BEFORE_FIGURES,
        ...(place.figurePair ?? []),
        ...(place.pairAbstained ? [place.pairAbstained] : []),
        ...Object.values(place.figureTail ?? {}),
        ABSTAINED,
        ABSTAINED_ABSENT,
      ],
      s,
    );
  const unread = parts
    .flatMap((p) => splitAgain(sentences(p.text), place))
    .some((s) => SPEAKS_OF_FIGURES.test(s) && !known(s));
  if (unread) for (const v of votes) v.meaning = noMeaning();
  return { votes, repeated, unread };
}

/** The list summed by party, or undefined with the reason when it does not add up. */
function perParty(
  list: VoteList,
  totals: Figures,
  meaning: LocalVote['meaning'],
  profile: MinutesProfile,
): LocalVote | 'vote_unknown_party' | 'vote_sum_mismatch' {
  const blank = (): LocalVoteRow => [
    0,
    0,
    totals[2] === null ? null : 0,
    totals[3] === null ? null : 0,
  ];
  const sums = new Map<string, LocalVoteRow>();
  const count: number[] = [0, 0, 0, 0];
  for (const { party, answer } of list.rows) {
    const code = partyCode(party, profile, true);
    if (!code) return 'vote_unknown_party';
    const row = sums.get(code) ?? blank();
    sums.set(code, row);
    if (row[answer] !== null) row[answer]++;
    count[answer]!++;
  }
  // A column without a stated total must have no members in it either.
  if (totals.some((total, i) => count[i] !== (total ?? 0))) return 'vote_sum_mismatch';
  const other = sums.get('other');
  sums.delete('other');
  return {
    detail: 'per_party',
    meaning,
    totals,
    parties: Object.fromEntries(sums),
    ...(other ? { other } : {}),
  };
}

/** The text's and the list's figures for one vote together, or undefined when they differ. */
function combine(text: Figures, list: Figures | undefined): Figures | undefined {
  if (!list) return text;
  const out = text.map((v, i) => v ?? list[i]!) as Figures;
  return out.every((v, i) => list[i] === null || list[i] === v) ? out : undefined;
}

/** One item's votes from what its text states and the lists printed for it. */
export function itemVotes(
  stated: readonly Statement[],
  lists: readonly VoteList[],
  profile: MinutesProfile,
): { votes: LocalVote[]; warnings: ParseWarning['code'][] } {
  const warnings: ParseWarning['code'][] = [];
  const rest = [...lists];
  const take = (index: number) => (index < 0 ? undefined : rest.splice(index, 1)[0]);
  // A vote that cites its list takes that one and no other: several often have the same figures.
  const cited = (s: Statement) => s.list !== undefined && lists.some((l) => l.number === s.list);
  const paired: (VoteList | undefined)[] = stated.map((s) =>
    cited(s) ? take(rest.findIndex((l) => l.number === s.list)) : undefined,
  );
  stated.forEach((s, i) => {
    if (cited(s)) return;
    paired[i] = take(
      rest.findIndex((l) => l.stated?.[0] === s.totals[0] && l.stated[1] === s.totals[1]),
    );
  });
  // What is left is paired in order, and then shows up as a mismatch below.
  stated.forEach((s, i) => {
    if (!cited(s)) paired[i] ??= take(rest.length ? 0 : -1);
  });

  const build = (
    list: VoteList | undefined,
    totals: Figures | undefined,
    fallback: Figures,
    meaning: LocalVote['meaning'],
  ): LocalVote => {
    const only: LocalVote = { detail: 'totals', meaning, totals: fallback };
    if (!list) return only;
    if (list.unclear) {
      warnings.push('vote_rows_unclear');
      return { ...only, totals: totals ?? fallback };
    }
    if (!totals) {
      warnings.push('vote_sum_mismatch');
      return only;
    }
    const summed = perParty(list, totals, meaning, profile);
    if (typeof summed !== 'string') return summed;
    warnings.push(summed);
    return { ...only, totals };
  };

  const votes = stated.map((s, i) => {
    const list = paired[i];
    return build(list, list && combine(s.totals, list.stated), s.totals, s.meaning);
  });
  for (const list of rest) {
    if (!list.stated) {
      warnings.push('vote_list_without_totals');
      continue;
    }
    votes.push(build(list, list.stated, list.stated, { yes: null, no: null }));
  }
  return { votes, warnings };
}

const RESULTED_HEADING = /^\s*Voteringsresultat\s*$/u;
const RESULTED_NUMBER = /Omröstningslista(?: nr\.?)?\s*(\d+)\s*$/u;
const RESULTED_ITEM = /^\s*Ärende:\s*§\s*(\d+[a-z]?)(?!\d)/u;
const RESULTED_FIGURES =
  /^\s*Antal Ja:\s*(\d+)\s+Antal Nej:\s*(\d+)\s+Antal Avstår:\s*(\d+)\s+Antal Frånvarande:\s*(\d+)\s*$/u;
const RESULTED_ROW =
  /^\s*\d{1,3}\s+\((\p{Lu}{1,3}|[-–])\)\s+\p{Lu}.*\s(Ja|Nej|Avstår|Frånvarande)\s*$/u;

/**
 * Pages headed "Voteringsresultat": the item's paragraph, "Antal Ja: 43 Antal Nej: 38 …" and one
 * "2 (M) Name Ledamot Ja" row per member. The rows run on over the next pages of the list, up to
 * the next list or paragraph. "Omröstningslista nr 3" is the number the item's text cites.
 */
export function headedResultLists(lines: readonly string[]): VoteList[] {
  const lists: VoteList[] = [];
  let current: VoteList | undefined;
  lines.forEach((line, i) => {
    if (RESULTED_HEADING.test(line)) {
      current = { line: i, rows: [] };
      lists.push(current);
      return;
    }
    if (/^\s*§\s*\d+/u.test(line)) current = undefined;
    if (!current) return;
    const item = RESULTED_ITEM.exec(line);
    if (item) current.paragraph = item[1];
    const number = RESULTED_NUMBER.exec(line);
    if (number) current.number = number[1];
    const figures = RESULTED_FIGURES.exec(line);
    if (figures) current.stated = figures.slice(1).map(Number) as Figures;
    const row = RESULTED_ROW.exec(line);
    if (row) current.rows.push({ party: row[1]!, answer: ANSWERS[row[2]!.toLowerCase()]! });
  });
  return lists.filter((l) => l.stated);
}
