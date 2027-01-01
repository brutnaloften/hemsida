/** View logic and Swedish strings of /motion/<id>/, pure so it can be tested without Astro. */
import { MOTION_RESULT_LABELS, MOTION_RESULT_TONES, type MotionResult } from '@/lib/motion-filter';
import { isRiksdagEvidence } from '@/schema/promise';
import type { RiksdagEvidence } from '@/schema/promise';
import type { Decision, DecisionPoint, DecisionVote } from '@/schema/decision';
import type { Motion, Yrkande, YrkandePoint } from '@/schema/motion';
import type { LinkedPromiseData } from '@/lib/decision-page';
import { countWord, joinNames, winnerNote } from '@/lib/decision-text';
import { motionVote } from '@/lib/motion-vote';
import { partyName } from '@/lib/promise-labels';

/** `2023/24:MJU5` to the decision; a yrkande's `report` can name several, comma-separated. */
export type DecisionsByReport = ReadonlyMap<string, Decision>;

export function byReport(decisions: readonly Decision[]): Map<string, Decision> {
  return new Map(decisions.map((d) => [`${d.rm}:${d.beteckning}`, d]));
}

const reportsOf = (y: Pick<Yrkande, 'report'>) => y.report?.split(',') ?? [];

/** The decisions that answer the motion's yrkanden, earliest first. */
export function motionDecisions(m: Motion, decisions: DecisionsByReport): Decision[] {
  const found = new Set(
    m.yrkanden.flatMap((y) => reportsOf(y).flatMap((r) => decisions.get(r) ?? [])),
  );
  return [...found].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

// --- the answers --------------------------------------------------------------------------------

export type Answer = 'rejected' | 'adopted' | 'partly' | 'pending' | 'missing';

export const ANSWERS: Record<Answer, { label: string; tone: 'yes' | 'no' | 'mixed' | 'neutral' }> =
  {
    rejected: { label: 'Avslås', tone: 'no' },
    adopted: { label: 'Bifalls', tone: 'yes' },
    partly: { label: 'Bifalls delvis', tone: 'mixed' },
    pending: { label: 'Svar återstår', tone: 'neutral' },
    missing: { label: 'Svar saknas', tone: 'neutral' },
  };

/** How the Riksdag answers a motion as a whole, from the answers to its yrkanden. */
export function motionResult(answers: readonly Answer[]): MotionResult {
  const all = (a: Answer) => answers.every((x) => x === a);
  if (all('rejected')) return 'avslas';
  if (all('adopted')) return 'bifalls';
  if (answers.some((a) => a === 'adopted' || a === 'partly')) return 'delvis';
  return answers.includes('pending') ? 'oavgjort' : 'saknas';
}

const todayDate = () => new Date().toISOString().slice(0, 10);

/** A term's last Riksdag business is in September of its end year, as in `termHasEnded` in tools. */
const termEnded = (term: string, today: string) => today >= `${term.split('-')[1]}-10-01`;

/**
 * The chamber's answer. Without one, it is missing from the data when the betänkande is decided or
 * the term is over; else the yrkande is not decided yet.
 */
export function answerOf(
  y: Yrkande,
  decisions: DecisionsByReport,
  term: string,
  today = todayDate(),
): Answer {
  switch (y.chamber) {
    case 'Avslag':
      return 'rejected';
    case 'Bifall':
      return 'adopted';
    case 'Bifall delvis':
    case 'BifallDelvis':
      return 'partly';
    case null:
      return termEnded(term, today) || reportsOf(y).some((r) => decisions.has(r))
        ? 'missing'
        : 'pending';
    default:
      return 'missing';
  }
}

/** The one answer every yrkande has, or null when they differ. */
export function commonAnswer(
  m: Motion,
  decisions: DecisionsByReport,
  today = todayDate(),
): Answer | null {
  // The Riksdag can publish a motion before it has registered its yrkanden.
  if (m.yrkanden.length === 0) return termEnded(m.term, today) ? 'missing' : 'pending';
  const answers = new Set(m.yrkanden.map((y) => answerOf(y, decisions, m.term, today)));
  return answers.size === 1 ? [...answers][0]! : null;
}

/** The badge for a motion as a whole: the one answer to all yrkanden, or their summary. */
export function answerBadge(
  m: Motion,
  decisions: DecisionsByReport,
  today = todayDate(),
): { label: string; tone: 'yes' | 'no' | 'mixed' | 'neutral' } {
  const common = commonAnswer(m, decisions, today);
  if (common) return ANSWERS[common];
  const result = motionResult(m.yrkanden.map((y) => answerOf(y, decisions, m.term, today)));
  return { label: MOTION_RESULT_LABELS[result], tone: MOTION_RESULT_TONES[result] };
}

const yrkanden = (n: number) => `${countWord(n, true)} yrkande${n === 1 ? '' : 'n'}`;

const allOf = (n: number) =>
  n === 1 ? 'yrkandet' : n === 2 ? 'båda yrkandena' : `alla ${countWord(n)} yrkanden`;

/**
 * What the Riksdag does with the yrkanden, without the full stop: the page may add the date and
 * the decision after it. One answer for all, or each answer with its count.
 */
export function answerSentence(
  m: Motion,
  decisions: DecisionsByReport,
  today = todayDate(),
): string {
  return answerSentences(m, decisions, today).join('. ');
}

/** `answerSentence` as its sentences: the answers given, then those still open or without data. */
export function answerSentences(
  m: Motion,
  decisions: DecisionsByReport,
  today = todayDate(),
): string[] {
  const n = m.yrkanden.length;
  switch (commonAnswer(m, decisions, today)) {
    case 'rejected':
      return [`Riksdagen avslår ${allOf(n)}`];
    case 'adopted':
      return [`Riksdagen bifaller ${allOf(n)}`];
    case 'partly':
      return [`Riksdagen bifaller ${allOf(n)} delvis`];
    case 'pending':
      return ['Riksdagen har inte avgjort motionen än'];
    case 'missing':
      return [`Riksdagens öppna data visar inget svar på ${n === 1 ? 'yrkandet' : 'yrkandena'}`];
  }
  const count = (a: Answer) =>
    m.yrkanden.filter((y) => answerOf(y, decisions, m.term, today) === a).length;
  const [rejected, adopted, partly] = [count('rejected'), count('adopted'), count('partly')];
  const said: string[] = [];
  if (rejected > 0) said.push(`avslår ${yrkanden(rejected)}`);
  if (adopted > 0 && partly > 0) {
    said.push(`bifaller ${yrkanden(adopted)} helt och ${countWord(partly, true)} delvis`);
  } else if (adopted > 0) {
    said.push(`bifaller ${yrkanden(adopted)}`);
  } else if (partly > 0) {
    said.push(`bifaller ${yrkanden(partly)} delvis`);
  }
  const parts = said.length > 0 ? [`Riksdagen ${joinNames(said)}`] : [];
  const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const pending = count('pending');
  if (pending > 0) {
    parts.push(
      pending === 1
        ? capital(`${yrkanden(pending)} är inte avgjort`)
        : `Av yrkandena är ${countWord(pending)} inte avgjorda`,
    );
  }
  const missing = count('missing');
  if (missing > 0) {
    parts.push(`Riksdagens öppna data visar inget svar på ${yrkanden(missing)}`);
  }
  return parts;
}

/** Said after the sentence when the answers come in several decisions. */
export const inDecisions = (n: number) => ` i ${countWord(n, true)} beslut`;

// --- yrkanden and their votes -------------------------------------------------------------------

type Tally = Pick<DecisionVote, 'parties' | 'other' | 'totals'>;

export interface YrkandeVote {
  decision: Decision;
  point: DecisionPoint;
  ref: YrkandePoint;
  /** The vote seen from the yrkande (för/emot); null when it only says something of the point. */
  motion: Tally | null;
}

export function yrkandeVotes(y: Yrkande, decisions: DecisionsByReport): YrkandeVote[] {
  const decision = y.report ? decisions.get(y.report) : undefined;
  if (!decision) return [];
  return (y.points ?? []).flatMap((ref) => {
    const point = decision.points.find((p) => p.punkt === ref.punkt);
    if (!point) return [];
    const motion = point.vote?.about === 'decision' ? motionVote(ref, point.vote) : null;
    return [{ decision, point, ref, motion }];
  });
}

export interface YrkandeGroup {
  yrkanden: Yrkande[];
  answer: Answer;
  votes: YrkandeVote[];
}

/** Yrkanden that follow each other and share the answer and the points, so also the votes. */
export function groupYrkanden(
  m: Motion,
  decisions: DecisionsByReport,
  today = todayDate(),
): YrkandeGroup[] {
  const groups: (YrkandeGroup & { key: string })[] = [];
  for (const y of m.yrkanden) {
    const answer = answerOf(y, decisions, m.term, today);
    const key = JSON.stringify([answer, y.report, y.points ?? null]);
    const last = groups.at(-1);
    if (last?.key === key) last.yrkanden.push(y);
    else groups.push({ key, yrkanden: [y], answer, votes: yrkandeVotes(y, decisions) });
  }
  return groups.map(({ key: _, ...g }) => g);
}

/** "2", "2 och 4", "2–4, 7". */
export function numberList(numbers: readonly string[]): string {
  const runs: string[][] = [];
  for (const n of numbers) {
    const run = runs.at(-1);
    if (run && Number(n) === Number(run.at(-1)) + 1) run.push(n);
    else runs.push([n]);
  }
  const parts = runs.flatMap((r) => (r.length > 2 ? [`${r[0]}–${r.at(-1)}`] : r));
  return joinNames(parts);
}

export const yrkandeLabel = (numbers: readonly string[]) =>
  `${numbers.length === 1 ? 'Yrkande' : 'Yrkandena'} ${numberList(numbers)}`;

export interface MotionTable {
  decision: Decision;
  point: DecisionPoint;
  vote: Tally;
  numbers: string[];
  /** Those of `numbers` of which the point handles only a part. */
  partNumbers: string[];
}

/** One table per vote seen from the motion's side; the one on the most yrkanden first. */
export function motionTables(groups: readonly YrkandeGroup[]): MotionTable[] {
  const tables = new Map<string, MotionTable>();
  for (const g of groups) {
    for (const v of g.votes) {
      if (!v.motion) continue;
      const key = `${v.decision.id} ${v.point.punkt} ${v.ref.support}`;
      let table = tables.get(key);
      if (!table) {
        table = {
          decision: v.decision,
          point: v.point,
          vote: v.motion,
          numbers: [],
          partNumbers: [],
        };
        tables.set(key, table);
      }
      const numbers = g.yrkanden.map((y) => y.number);
      table.numbers.push(...numbers);
      if (v.ref.part) table.partNumbers.push(...numbers);
    }
  }
  const list = [...tables.values()];
  const most = list.reduce((a, b) => (b.numbers.length > a.numbers.length ? b : a), list[0]!);
  return list.length === 0 ? [] : [most, ...list.filter((t) => t !== most)];
}

export function tableCaption({ numbers, partNumbers, point }: MotionTable): string {
  const caption = `${yrkandeLabel(numbers)} · punkt ${point.punkt}, ${point.rubrik}`;
  if (partNumbers.length === 0) return caption;
  const part =
    numbers.length === 1
      ? PART_NOTE
      : `gäller en del av ${yrkandeLabel(partNumbers).toLowerCase()}`;
  return `${caption} · ${part}`;
}

/**
 * What wins when the committee's proposal loses the vote on the point, and for a rejected yrkande
 * that a winning reservation rejects it too. Said only beside a vote that is not for or against the yrkande.
 */
export function lostPointNote(
  { point, motion }: Pick<YrkandeVote, 'point' | 'motion'>,
  answer: Answer,
  count: number,
): string | undefined {
  if (motion || !point.vote || point.winner === 'committee') return undefined;
  const from = point.vote.against.map(partyName);
  const said =
    point.winner === 'reservation'
      ? `Riksdagen går emot utskottet och säger ja till en reservation${from.length > 0 ? ` från ${joinNames(from)}` : ''}.`
      : winnerNote(point);
  if (point.winner !== 'reservation' || answer !== 'rejected') return said;
  return `${said} Även reservationen säger nej till ${count === 1 ? 'yrkandet' : 'yrkandena'}.`;
}

/** What is said of a vote that cannot be shown as for or against the yrkande, or of no vote. */
export function pointVoteText({ point }: Pick<YrkandeVote, 'point'>): string {
  const { vote } = point;
  if (vote) {
    const what = vote.about === 'reasoning' ? 'utskottets motivering' : 'utskottets förslag';
    return `Omröstning om ${what} i punkt ${point.punkt}`;
  }
  if (point.method === 'acclamation') return 'utan omröstning';
  if (point.method === 'vote') return 'rösterna saknas i riksdagens öppna data';
  return '';
}

export const MOTION_VOTE_LABELS = { yes: 'För', no: 'Emot', abstain: 'Avstår' } as const;
export const PART_NOTE = 'gäller en del av yrkandet';

export function moreTablesSummary(n: number): string {
  const word = countWord(n);
  return `${word.charAt(0).toUpperCase()}${word.slice(1)} ${n === 1 ? 'omröstning' : 'omröstningar'} till`;
}

// --- head and side column -----------------------------------------------------------------------

export function motionParties(m: Motion) {
  return [...new Set(m.signers.flatMap((s) => (s.party ? [s.party] : [])))];
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * "Följdmotion från Socialdemokraterna" for one party's answer to a proposal of the government,
 * with the formal title under it; any other motion goes by its title.
 */
export function motionHeading(m: Motion): { title: string; formal: string | undefined } {
  const [party, ...others] = motionParties(m);
  const formal = capital(m.title);
  return m.answers && party && others.length === 0
    ? { title: `Följdmotion från ${partyName(party)}`, formal }
    : { title: formal, formal: undefined };
}

export const KIND_LABELS: Record<Motion['kind'], string> = {
  party: 'Partimotion',
  committee: 'Kommittémotion',
};

/** "Proposition 2023/24:28" to "Prop. 2023/24:28". */
export const answersShort = (answers: string) =>
  answers.replace(/^Proposition /, 'Prop. ').replace(/^Skrivelse /, 'Skr. ');

export function metaDescription(
  m: Motion,
  decisions: DecisionsByReport,
  today = todayDate(),
): string {
  const names = motionParties(m).map(partyName);
  const from = names.length > 0 ? ` från ${joinNames(names)}` : '';
  return `${answerSentence(m, decisions, today)}. Motion ${m.rm}:${m.number}${from}.`;
}

// --- the motion list ----------------------------------------------------------------------------

export const LIST_TITLE = 'Motioner';

export const LIST_INTRO =
  'Här ser du partiernas egna förslag till riksdagen under mandatperioden och hur riksdagen svarar på dem.';

/** Which motions have a page, as `tools/ingest-motions.ts` selects them. */
export const LIST_SCOPE =
  'Listan visar parti- och kommittémotioner som är kopplade till ett löfte eller som riksdagen tar ställning till i en omröstning. Andra motioner, till exempel enskilda ledamöters, finns';
export const RIKSDAG_MOTIONS_LINK = 'hos riksdagen';
export const RIKSDAG_MOTIONS_URL = 'https://www.riksdagen.se/sv/dokument-och-lagar/?doktyp=mot';

/** Said on the decision list, before the link. */
export const FROM_LIST_TEXT = 'Partiernas egna förslag finns under';

export const listLink = (years: string) => `Se motionerna ${years}`;

export const noMotions = (years: string) =>
  `Vi har inte lagt in några motioner från mandatperioden ${years} ännu.`;

const num = (n: number) => n.toLocaleString('sv-SE');

/** How many of the list's motions are tied to a promise; the list has at least one motion. */
export function listCountSentence(total: number, withPromises: number): string {
  if (total === 1) {
    return withPromises === 0
      ? 'Motionen har inget kopplat löfte.'
      : 'Motionen hör ihop med minst ett löfte.';
  }
  if (withPromises === 0) return `Ingen av de ${num(total)} motionerna har ett kopplat löfte.`;
  if (withPromises === 1) return `En av ${num(total)} motioner hör ihop med minst ett löfte.`;
  return `Av ${num(total)} motioner hör ${num(withPromises)} ihop med minst ett löfte.`;
}

export const listDescription = (years: string, total: number) =>
  total === 0
    ? noMotions(years)
    : `Se vad partierna föreslår i riksdagen ${years} och hur riksdagen svarar.`;

// --- linked promises ----------------------------------------------------------------------------

export interface MotionPromise {
  promise: LinkedPromiseData;
  relevance: RiksdagEvidence['relevance'];
  note: string | undefined;
}

/** A motion's dok_id to the promises that cite it as `mot` evidence. Built once for all pages. */
export function buildMotionPromiseIndex(
  promises: readonly LinkedPromiseData[],
): Map<string, MotionPromise[]> {
  const index = new Map<string, MotionPromise[]>();
  for (const promise of promises) {
    for (const e of promise.evidence) {
      if (!isRiksdagEvidence(e) || e.kind !== 'mot') continue;
      let list = index.get(e.dok_id);
      if (!list) index.set(e.dok_id, (list = []));
      if (list.some((l) => l.promise.id === promise.id)) continue;
      list.push({ promise, relevance: e.relevance, note: e.note ?? undefined });
    }
  }
  for (const list of index.values()) list.sort((a, b) => a.promise.id.localeCompare(b.promise.id));
  return index;
}

export const PROMISES_TITLE = 'Löften som motionen hör ihop med';
export const NO_PROMISE_TEXT = 'Vi har inte kopplat något löfte till motionen.';

export const SECTION_TITLES = {
  answer: 'Riksdagens svar',
  proposes: 'Vad motionen föreslår',
  votes: 'Så röstar partierna',
  next: 'Vad händer sedan?',
  about: 'Om motionen',
  sources: 'Källor hos riksdagen',
} as const;
