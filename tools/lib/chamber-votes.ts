/**
 * Votes the chamber holds without a betänkande: the prime minister votes and the declarations of no
 * confidence (docs/data-model.md, "Chamber votes"). Pure: the caller fetches the vote rows and the
 * protocol. The open data files such a vote under the beteckning `MMDD-n`; what it was about is only
 * in the protocol of that day, so the protocol's own words decide the kind, the person and the
 * result, and its tally must equal the member rows.
 */
import { termOfRm } from './decisions.ts';
import { decodeEntities } from './riksdag-text.ts';
import {
  CHAMBER_COMMITTEE,
  CHAMBER_MAJORITY,
  decisionSchema,
  PARTIES,
  type ChamberVoteKind,
  type Decision,
  type VoteRow,
} from './schema.ts';

type Party = (typeof PARTIES)[number];

/** A beteckning of a vote outside the betänkanden: the date as `MMDD`, then a number. */
export const CHAMBER_BETECKNING = /^(\d{2})(\d{2})-\d+$/;

/** The day such a vote was held: September to December fall in the riksmöte's first year. */
export function chamberVoteDate(rm: string, beteckning: string): string | undefined {
  const m = CHAMBER_BETECKNING.exec(beteckning);
  if (!m) return undefined;
  const year = Number(rm.slice(0, 4)) + (Number(m[1]) >= 9 ? 0 : 1);
  return `${year}-${m[1]}-${m[2]}`;
}

const NAMED_ENTITIES: Record<string, string> = {
  aring: 'å',
  auml: 'ä',
  ouml: 'ö',
  Aring: 'Å',
  Auml: 'Ä',
  Ouml: 'Ö',
  eacute: 'é',
  Eacute: 'É',
  uuml: 'ü',
  nbsp: ' ',
  shy: '',
  ndash: '–',
  mdash: '—',
  rdquo: '”',
  ldquo: '“',
  rsquo: '’',
  sect: '§',
  hellip: '…',
};

/** The protocol's HTML as plain-text paragraphs, one per line. */
export function protocolParagraphs(html: string): string[] {
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(?:p|h\d|div|tr|li)>|<br[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&([a-zA-Z]+);/g, (whole, name: string) => NAMED_ENTITIES[name] ?? whole);
  return decodeEntities(text)
    .normalize('NFC')
    .replace(/\u00ad/g, '')
    .split('\n')
    .map((p) => p.replace(/[\s\u00a0]+/g, ' ').trim())
    .filter((p) => p !== '');
}

const HEADINGS: [RegExp, ChamberVoteKind][] = [
  [/^§ ?\d+ Statsministeromröstning$/, 'prime_minister_support'],
  [/^§ ?\d+ Prövning av (talmannens )?förslag(et)? till statsminister/, 'prime_minister'],
  [/^§ ?\d+ Prövning av yrkande om misstroendeförklaring/, 'no_confidence'],
];

export interface ChamberSection {
  kind: ChamberVoteKind;
  /** The heading and everything under it: the debate, the decision and the party lists. */
  paragraphs: string[];
  /** Index in `paragraphs` of the "Votering:" line. */
  vote_at: number;
  /** `ja, nej, avstår, frånvarande` as the protocol prints them. */
  tally: VoteRow;
}

const TALLY_LINE = /^(\d+) (?:för )?(godkännande|bifall|ja|avslag|nej|avstod|frånvarande)$/;
const TALLY_INDEX: Record<string, number> = {
  godkännande: 0,
  bifall: 0,
  ja: 0,
  avslag: 1,
  nej: 1,
  avstod: 2,
  frånvarande: 3,
};

/** The agenda items of a protocol that ask one of the three questions and hold a vote on it. */
export function chamberSections(paragraphs: readonly string[]): ChamberSection[] {
  const out: ChamberSection[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const kind = HEADINGS.find(([re]) => re.test(paragraphs[i]!))?.[1];
    if (!kind) continue;
    let end = i + 1;
    while (end < paragraphs.length && !/^§ ?\d+ /.test(paragraphs[end]!)) end++;
    const section = paragraphs.slice(i, end);
    const voteAt = section.findIndex((p) => /^Votering:$/.test(p));
    if (voteAt === -1) continue;
    const tally: VoteRow = [0, 0, 0, 0];
    let lines = 0;
    // A page's running head can stand between the lines.
    for (const p of section.slice(voteAt + 1, voteAt + 8)) {
      const m = TALLY_LINE.exec(p);
      if (m) {
        tally[TALLY_INDEX[m[2]!]!] = Number(m[1]);
        lines++;
      }
      if (/konstaterade|hälften/.test(p)) break;
    }
    if (lines >= 2) out.push({ kind, paragraphs: section, vote_at: voteAt, tally });
  }
  return out;
}

const NAME = String.raw`[A-ZÅÄÖÉ][\p{L}-]+(?: [A-ZÅÄÖÉ][\p{L}-]+){1,2}`;

function subject(kind: ChamberVoteKind, section: ChamberSection): string {
  const decided = section.paragraphs.slice(section.vote_at).join('\n');
  let m: RegExpExecArray | null;
  if (kind === 'prime_minister') {
    m = new RegExp(`(?:utse|utsett) (${NAME})(?: \\([A-ZÅÄÖ]+\\))? till statsminister`, 'u').exec(
      decided,
    );
  } else if (kind === 'no_confidence') {
    m = new RegExp(
      `misstroendeförklaring mot [\\p{Ll} -]*?(${NAME})(?: \\([A-Z]+\\))?\\.`,
      'u',
    ).exec(decided);
  } else {
    // The decision paragraph only says "statsministern"; the debate names the person.
    m = new RegExp(`förtroende för (${NAME}) som statsminister`, 'u').exec(
      section.paragraphs.join('\n'),
    );
  }
  if (!m) throw new Error(`no person found in the ${kind} section`);
  return m[1]!;
}

/**
 * People whose party some of the protocols of their votes do not print (a minister is not among the
 * voting members either).
 */
const PARTY_OF: Record<string, Party> = {
  'Stefan Löfven': 'S',
  'Magdalena Andersson': 'S',
  'Ulf Kristersson': 'M',
};

/** The party the protocol prints after the name, as in "Stefan Löfven (S)". */
function partyOf(person: string, paragraphs: readonly string[]): Party | undefined {
  const re = new RegExp(`${person} \\((${PARTIES.join('|')})\\)`, 'i');
  for (const p of paragraphs) {
    const m = re.exec(p);
    if (m) return m[1]!.toUpperCase() as Party;
  }
  return PARTY_OF[person];
}

export interface MemberRow {
  votering_id: string;
  parti: string;
  rost: string;
}

const VOTE_INDEX: Record<string, number> = { Ja: 0, Nej: 1, Avstår: 2, Frånvarande: 3 };

export function tallyRows(rows: readonly MemberRow[]) {
  const parties: Partial<Record<Party, VoteRow>> = {};
  let other: VoteRow | undefined;
  const totals: VoteRow = [0, 0, 0, 0];
  for (const row of rows) {
    const i = VOTE_INDEX[row.rost];
    if (i === undefined) throw new Error(`unknown vote "${row.rost}"`);
    const party = PARTIES.find((p) => p === row.parti.toUpperCase());
    if (!party && row.parti !== '-') throw new Error(`unknown party "${row.parti}"`);
    const target = party ? (parties[party] ??= [0, 0, 0, 0]) : (other ??= [0, 0, 0, 0]);
    target[i]!++;
    totals[i]!++;
  }
  return { parties, other, totals };
}

const TITLES: Record<ChamberVoteKind, (who: string) => string> = {
  prime_minister: (who) => `Omröstning om ${who} som statsminister`,
  prime_minister_support: (who) => `Omröstning efter valet om ${who} som statsminister`,
  no_confidence: (who) => `Omröstning om misstroendeförklaring mot ${who}`,
};
const RUBRIKS: Record<ChamberVoteKind, string> = {
  prime_minister: 'Förslaget till statsminister',
  prime_minister_support: 'Statsministerns stöd i riksdagen',
  no_confidence: 'Yrkandet om misstroendeförklaring',
};
const SLUGS: Record<ChamberVoteKind, string> = {
  prime_minister: 'statsminister',
  prime_minister_support: 'statsminister',
  no_confidence: 'misstroende',
};

/** The rule the Speaker reads out and what the Speaker then states, verbatim. */
export function protocolStatements(section: ChamberSection): string[] {
  const from = section.paragraphs.findIndex((p) => p === 'Beslut');
  const rule = section.paragraphs
    .slice(Math.max(0, from), section.vote_at)
    .filter((p) => /Om mer än hälften|Om minst 175|För bifall .* krävdes|regeringsformen/.test(p));
  const result = section.paragraphs
    .slice(section.vote_at + 1)
    .find((p) => /(mer|mindre) än hälften av riksdagens ledamöter/i.test(p));
  if (rule.length === 0 || !result) throw new Error('no rule or result paragraph in the protocol');
  return [...rule, result];
}

export interface ChamberVoteInput {
  rm: string;
  beteckning: string;
  /** Every member row of the vote. */
  rows: readonly MemberRow[];
  protocol: { dok_id: string; number: string; html: string };
}

/**
 * The decision of one vote, or undefined when the protocol holds no vote on one of the three
 * questions with this tally (a Speaker election, a procedural vote). Throws when it does but the
 * documents disagree.
 */
export function chamberDecisionFile(input: ChamberVoteInput): Decision | undefined {
  const { rm, beteckning, rows, protocol } = input;
  const date = chamberVoteDate(rm, beteckning);
  if (!date) return undefined;
  const { parties, other, totals } = tallyRows(rows);
  const paragraphs = protocolParagraphs(protocol.html);
  const [section, ...same] = chamberSections(paragraphs).filter((s) =>
    // Yes, no and abstentions: a protocol can leave out the line for the absent.
    s.tally.slice(0, 3).every((n, i) => n === totals[i]),
  );
  if (!section) return undefined;
  // The tally is all that ties a section to its vote.
  if (same.length > 0) {
    throw new Error(`${rm} ${beteckning}: ${same.length + 1} protocol items have this tally`);
  }
  const { kind } = section;
  const person = subject(kind, section);
  const party = partyOf(person, paragraphs);
  const [yes, no] = totals;
  const carried = kind === 'no_confidence' ? yes >= CHAMBER_MAJORITY : no < CHAMBER_MAJORITY;
  const summary = protocolStatements(section);
  const stated = summary.at(-1)!;
  const says =
    kind === 'no_confidence'
      ? /hade (således )?bifallit/.test(stated)
      : kind === 'prime_minister'
        ? /hade (således|alltså) utsett/.test(stated)
        : !/skulle entledigas/.test(stated);
  if (says !== carried) {
    throw new Error(`${rm} ${beteckning}: the protocol and the 175 rule disagree`);
  }
  const ids = new Set(rows.map((r) => r.votering_id));
  if (ids.size !== 1) throw new Error(`${rm} ${beteckning}: ${ids.size} vote ids`);
  // A day's first vote is named by its date alone, a later one also by its number.
  const number = Number(beteckning.slice(5));
  const slug = `${SLUGS[kind]}${beteckning.slice(0, 4)}${number > 1 ? `n${number}` : ''}`;
  return decisionSchema.parse({
    id: `${rm.replace('/', '-')}-${slug}`,
    term: termOfRm(rm),
    dok_id: protocol.dok_id,
    rm,
    beteckning: slug,
    title: TITLES[kind](party ? `${person} (${party})` : person),
    committee: CHAMBER_COMMITTEE,
    date,
    published: date,
    chamber_vote: {
      kind,
      person,
      ...(party && { party }),
      ...(kind === 'no_confidence' &&
        /mot statsminister /.test(stated) && { prime_minister: true as const }),
      protocol: `${rm}:${protocol.number}`,
    },
    outcome: carried ? 'adopted' : 'rejected',
    summary,
    proposals: [],
    laws: [],
    points: [
      {
        punkt: 1,
        rubrik: RUBRIKS[kind],
        kind: 'proposal',
        winner: 'chamber',
        method: 'vote',
        vote: {
          id: [...ids][0],
          about: 'decision',
          against: [],
          parties,
          ...(other && { other }),
          totals,
        },
      },
    ],
    main_point: 1,
    motions: [],
  });
}
