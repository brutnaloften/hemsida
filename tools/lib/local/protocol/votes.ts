/** Vote appendices (who voted what, summed by party) and the totals the items state. */
import type { LocalVote, LocalVoteRow } from '../../schema.ts';
import { safeMeaning } from './names.ts';
import { partyCode, partyMarks, squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';
import type { ParseWarning } from './types.ts';

type Answer = 0 | 1 | 2 | 3;

export interface VoteList {
  /** From the list's own heading; else the item it is printed in. */
  paragraph?: string;
  /** Line number where it was found, plain or layout text. */
  line: number;
  /** One entry per member: the party as written, and the answer. Names are not kept. */
  rows: { party: string; answer: Answer }[];
  /** The result the list itself states: yes, no, abstain, absent. */
  stated?: Figures;
}

export type Figures = [number, number, number | null, number | null];

const ANSWERS: Record<string, Answer> = { ja: 0, nej: 1, avstår: 2, avst: 2, frånvarande: 3 };

const LIST_START = /^\s*Voteringslista:?\s*§\s*(\d+[a-z]?)/;
const RESULT = /^\s*Resultat\s+(\d+)\s+(\d+)(?:\s+(\d+))?(?:\s+(\d+))?\s*$/;

const resultFigures = (m: RegExpExecArray): Figures => [
  Number(m[1]),
  Number(m[2]),
  m[3] === undefined ? null : Number(m[3]),
  m[4] === undefined ? null : Number(m[4]),
];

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

/** A table with an X per member: the column nearest the X is the answer. */
function columnRows(lines: readonly string[]): VoteList['rows'] {
  let columns: { at: number; answer: Answer }[] = [];
  let tolerance = 0;
  let buffer = '';
  let mark: number | undefined;
  const rows: VoteList['rows'] = [];
  for (const line of lines) {
    if (COLUMN_HEADER.test(line)) {
      columns = [...line.matchAll(/(?<!\p{L})(Ja|Nej|Avstår|Avst|Frånv\p{L}*)/gu)].map((m) => ({
        at: m.index,
        answer: m[1]!.startsWith('Frånv') ? 3 : ANSWERS[m[1]!.toLowerCase()]!,
      }));
      const gaps = columns.slice(1).map((c, i) => c.at - columns[i]!.at);
      tolerance = Math.floor(Math.min(...gaps) * 0.6);
      buffer = '';
      mark = undefined;
      continue;
    }
    const x = /\sX\s*$/.exec(line);
    if (x) mark = x.index + 1;
    buffer += ` ${x ? line.slice(0, x.index) : line}`;
    const party = partyMarks().exec(buffer);
    // A wrapped name may put the X on either of its lines.
    if (mark === undefined || !party) continue;
    const nearest = [...columns].sort((a, b) => Math.abs(a.at - mark!) - Math.abs(b.at - mark!))[0];
    // A row that fits no column is left out, and the sums then do not match the totals.
    if (nearest && Math.abs(nearest.at - mark) <= tolerance) {
      rows.push({ party: party[1]!, answer: nearest.answer });
    }
    buffer = '';
    mark = undefined;
  }
  return rows;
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
    if (COLUMN_HEADER.test(line)) header = line;
    const result = RESULT.exec(line);
    if (!result) {
      block.push(line);
      return;
    }
    const rows =
      format === 'columns'
        ? columnRows(header && !block.includes(header) ? [header, ...block] : block)
        : namedRows(block.join('\n'));
    lists.push({ paragraph, line: start, rows, stated: resultFigures(result) });
    block = [];
    start = i;
  });
  return lists;
}

const GROUP = /^\s*(?:Röstat\s+(JA|NEJ|Avstår)|(Frånvarande))\s*$/i;
const GROUP_END = /^\s*(§|Reservationslista|Voteringsbilaga|Beslutsunderlag)/;
const COUNTS =
  /Antal Ja:\s*(\d+)\s*Antal Nej:\s*(\d+)\s*Antal Avstår:\s*(\d+)(?:\s*Antal Frånvarande:\s*(\d+))?/;

/** A heading per answer followed by "Name (P), Name (P), …". */
export function groupedLists(lines: readonly string[]): VoteList[] {
  const lists: VoteList[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^\s*Voteringsbilaga\s*$/.test(lines[i]!)) {
      i++;
      continue;
    }
    const start = i++;
    const groups: Record<number, string> = {};
    let current: Answer | undefined;
    let preamble = '';
    for (; i < lines.length && !GROUP_END.test(lines[i]!); i++) {
      const group = GROUP.exec(lines[i]!);
      if (group) current = ANSWERS[(group[1] ?? group[2])!.toLowerCase()];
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
    lists.push({ line: start, rows, ...(counts ? { stated: resultFigures(counts) } : {}) });
  }
  return lists;
}

const STATEMENTS = [
  /(\d+)\s*ja[- ]?röster\s+(?:mot|och)\s+(\d+)\s*nej[- ]?röster/gi,
  /(\d+)\s+ledamöter\s+(?:har\s+)?röstat\s+ja\s+och\s+(\d+)\s+(?:ledamöter\s+)?(?:har\s+)?(?:röstat\s+)?nej/gi,
  /(?<!\d)(\d+)\s+ja\s+mot\s+(\d+)\s+nej/gi,
];

const NUMBER_WORDS: Record<string, number> = {
  inga: 0,
  ingen: 0,
  en: 1,
  ett: 1,
  två: 2,
  tre: 3,
  fyra: 4,
  fem: 5,
  sex: 6,
  sju: 7,
  åtta: 8,
  nio: 9,
  tio: 10,
};

function countBefore(text: string, word: string): number | null {
  const pattern = new RegExp(
    `(?<!\\p{L})(\\d+|${Object.keys(NUMBER_WORDS).join('|')})\\s+(?:ledamot\\s+|ledamöter\\s+|ersättare\\s+)?(?:är\\s+|var\\s+)?${word}`,
    'iu',
  );
  const found = pattern.exec(text)?.[1]?.toLowerCase();
  if (found === undefined) return null;
  return NUMBER_WORDS[found] ?? Number(found);
}

export interface Statement {
  totals: Figures;
  meaning: LocalVote['meaning'];
}

type Side = 'yes' | 'no';
const side = (answer: string): Side => (answer.toLowerCase() === 'ja' ? 'yes' : 'no');

/** Phrasings of "who votes yes". Each gives (side, what it stands for). */
const MEANINGS: { pattern: RegExp; pick: (m: RegExpExecArray) => [Side, string][] }[] = [
  {
    pattern: /\bröstar\s+(ja|nej)\s+som\s+vill\s+(.+?)(?=\.|,? (?:och )?den som\b|$)/gi,
    pick: (m) => [[side(m[1]!), m[2]!]],
  },
  {
    pattern: /\bsom\s+(?:vill|stöder)\s+((?:(?!\bsom\b|\. ).)+?)\s+röstar\s+(ja|nej)\b/gi,
    pick: (m) => [[side(m[2]!), m[1]!]],
  },
  {
    pattern: /\bJa för (?:att )?(.+?)(?:,| och) Nej för (?:att )?(.+?)(?=\.|$)/g,
    pick: (m) => [
      ['yes', m[1]!],
      ['no', m[2]!],
    ],
  },
];

function meaningIn(text: string, profile: MinutesProfile): LocalVote['meaning'] {
  const meaning: LocalVote['meaning'] = { yes: null, no: null };
  for (const { pattern, pick } of MEANINGS) {
    for (const match of text.matchAll(pattern)) {
      for (const [key, raw] of pick(match)) meaning[key] ??= safeMeaning(raw, profile);
    }
  }
  return meaning;
}

/** The votes an item's text reports, in order, each with the wording that preceded it. */
export function statements(text: string, profile: MinutesProfile): Statement[] {
  const flat = squash(text);
  const found = STATEMENTS.flatMap((p) => [...flat.matchAll(p)])
    .sort((a, b) => a.index - b.index)
    .filter((m, i, all) => i === 0 || m.index >= all[i - 1]!.index + all[i - 1]![0].length);
  return found.map((m, i) => {
    const previousEnd = i === 0 ? 0 : found[i - 1]!.index + found[i - 1]![0].length;
    const end = m.index + m[0].length;
    const after = flat.slice(end, Math.min(found[i + 1]?.index ?? flat.length, end + 200));
    return {
      totals: [
        Number(m[1]),
        Number(m[2]),
        countBefore(after, 'avst(?:år|od)'),
        countBefore(after, 'frånvarande'),
      ],
      meaning: meaningIn(flat.slice(previousEnd, m.index), profile),
    };
  });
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
  const paired: (VoteList | undefined)[] = stated.map((s) =>
    take(rest.findIndex((l) => l.stated?.[0] === s.totals[0] && l.stated[1] === s.totals[1])),
  );
  // What is left is paired in order, and then shows up as a mismatch below.
  for (let i = 0; i < paired.length; i++) paired[i] ??= take(rest.length ? 0 : -1);

  const build = (
    list: VoteList | undefined,
    totals: Figures | undefined,
    fallback: Figures,
    meaning: LocalVote['meaning'],
  ): LocalVote => {
    const only: LocalVote = { detail: 'totals', meaning, totals: fallback };
    if (!list) return only;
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
