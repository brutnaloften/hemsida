/**
 * Every Swedish string on a decision page that says what a decision does, in the present tense
 * (owner: what is decided is in the present when it is decided). The past tense for decisions that
 * no longer apply (hemsida-5l60.14) is chosen here and nowhere else.
 */
import { partyName } from '@/lib/promise-labels';
import { decisionTextBasis } from '@/schema/basis';
import type { Decision, DecisionPoint, DecisionVote } from '@/schema/decision';
import type { DecisionText } from '@/schema/decision-text';
import type { VoteValue } from '@/schema/promise';

export const SECTION_TITLES = {
  decision: 'Beslutet',
  what: 'Vad riksdagen beslutar',
  promises: 'Löften som beslutet rör',
  votes: 'Så röstar partierna',
  counter: 'Motförslag',
  motions: 'Motioner',
  path: 'Från förslag till lag',
  pathNoLaw: 'Från förslag till beslut',
  about: 'Om beslutet',
  sources: 'Källor',
  suggest: 'Föreslå ett löfte',
} as const;

export const ANALYSIS_TAG = 'Analys';
/** The headings of the Analys sections; the first one shown titles the card. */
export const ANALYSIS_TITLES = {
  meaning: 'Vad beslutet betyder',
  votes: 'Löftena och rösterna',
  opposition: 'Vad oppositionen vill i stället',
} as const;
export const ANALYSIS_SOURCES_LEAD = 'Uppgifterna kommer från';

export const SAME_DIRECTION_TITLE = 'Beslutet går i löftets riktning';
export const AGAINST_TITLE = 'Beslutet motverkar löftet';
export const VOTE_NOTE = 'Röstmarkeringen visar hur löftets parti röstar om beslutet.';
export const NO_PROMISE_TAG = 'Inget kopplat löfte';
export const NO_PROMISE_TEXT = 'Vi har inte kopplat något löfte till beslutet.';
export const SUMMARY_LABEL = 'Ur riksdagens egen sammanfattning';
export const YES_MEANS =
  'Ett ja är ett ja till utskottets förslag, vilket kan vara att anta eller att avslå något.';

type ChamberKind = NonNullable<Decision['chamber_vote']>['kind'];

export const CHAMBER_BADGE = 'Omröstning i kammaren';
export const PROTOCOL_LABEL = 'Källa';
export const CHAMBER_INTRO =
  'För den här mandatperioden visar vi hittills bara omröstningarna om statsministern och om misstroende.';
export const chamberDescription = (years: string) =>
  `Se hur partierna röstar om statsministern och om misstroende ${years}.`;
export const protocolName = (protocol: string) => `Protokoll ${protocol}`;

const chamberPerson = (v: NonNullable<Decision['chamber_vote']>) =>
  v.party ? `${v.person} (${v.party})` : v.person;

/** What a chamber vote decides, in place of a summary: written from the figures of the vote. */
export function chamberStatement(d: Decision): string | undefined {
  const v = d.chamber_vote;
  if (!v) return undefined;
  const who = chamberPerson(v);
  const [yes, no] = d.points[0]!.vote!.totals;
  const carried = d.outcome === 'adopted';
  if (v.kind === 'prime_minister') {
    return carried
      ? `Riksdagen godkänner talmannens förslag att ${who} ska bli statsminister. I omröstningen röstar ${no} ledamöter nej, och det krävs 175 för att stoppa förslaget.`
      : `Riksdagen säger nej till talmannens förslag att ${who} ska bli statsminister. I omröstningen röstar ${no} ledamöter nej, och det räcker med 175 för att stoppa förslaget.`;
  }
  if (v.kind === 'prime_minister_support') {
    const opening = `Riksdagen prövar efter valet om ${who} har tillräckligt stöd som statsminister.`;
    return carried
      ? `${opening} I omröstningen röstar ${no} ledamöter nej, och det krävs 175 för att statsministern ska behöva avgå. Statsministern sitter kvar.`
      : `${opening} I omröstningen röstar ${no} ledamöter nej. Det krävs 175, så statsministern måste avgå.`;
  }
  if (!carried) {
    return `Riksdagen säger nej till en misstroendeförklaring mot ${who}. I omröstningen röstar ${yes} ledamöter ja, men det krävs 175.`;
  }
  const declared = `Riksdagen förklarar att ${who} inte har riksdagens förtroende. I omröstningen röstar ${yes} ledamöter ja, och det krävs 175.`;
  return v.prime_minister
    ? `${declared} Regeringen har en vecka på sig att besluta om extra val. Annars entledigar talmannen statsministern och de övriga statsråden.`
    : `${declared} Talmannen entledigar statsrådet, om inte regeringen inom en vecka beslutar om extra val.`;
}

/** What the votes of a chamber vote are about, as the object of "röstar om". */
function chamberSubject(v: NonNullable<Decision['chamber_vote']>): string {
  const who = chamberPerson(v);
  if (v.kind === 'no_confidence') return `misstroendeförklaringen mot ${who}`;
  return `${who} som statsminister${v.kind === 'prime_minister_support' ? ' efter valet' : ''}`;
}

export const NEXT_VOTE_LABEL = 'Nästa omröstning om statsminister';

/** What it takes, said above the tally: a member who abstains does not count against. */
const CHAMBER_RULES: Record<ChamberKind, string> = {
  prime_minister:
    'Det krävs minst 175 nej för att förslaget ska falla. Den som avstår röstar inte emot.',
  prime_minister_support:
    'Det krävs minst 175 nej för att statsministern ska behöva avgå. Den som avstår röstar inte emot.',
  no_confidence:
    'Det krävs minst 175 ja för att misstroendeförklaringen ska gå igenom. Att avstå har samma verkan som att rösta nej.',
};

const CHAMBER_CAPTIONS: Record<ChamberKind, string> = {
  prime_minister: 'Ja godkänner talmannens förslag och nej förkastar det.',
  prime_minister_support: 'Ett ja stöder att statsministern sitter kvar och ett nej är emot det.',
  no_confidence: 'Ett ja är ett ja till misstroendeförklaringen.',
};

export function tableCaption(point: DecisionPoint, kind?: ChamberKind): string {
  if (kind) return `${point.rubrik}. ${CHAMBER_CAPTIONS[kind]}`;
  const about = point.vote?.about === 'reasoning' ? ', motiveringen' : '';
  return `Punkt ${point.punkt}, ${point.rubrik}${about}. ${YES_MEANS}`;
}

export type ResultTone = 'yes' | 'no' | 'mixed' | 'neutral';

const RESULTS: Record<Decision['outcome'], { label: string; tone: ResultTone }> = {
  adopted: { label: 'Riksdagen säger ja', tone: 'yes' },
  rejected: { label: 'Riksdagen säger nej', tone: 'no' },
  partly: { label: 'Riksdagen säger ja till en del', tone: 'mixed' },
  motions_rejected: { label: 'Riksdagen säger nej till motionerna', tone: 'no' },
  motions_supported: { label: 'Riksdagen säger ja till förslag i motioner', tone: 'yes' },
  filed: { label: 'Riksdagen avslutar ärendet', tone: 'neutral' },
  other: { label: 'Riksdagen avgör ärendet', tone: 'neutral' },
};

const CHAMBER_RESULTS: Record<
  ChamberKind,
  Record<'adopted' | 'rejected', { label: string; tone: ResultTone }>
> = {
  prime_minister: {
    adopted: { label: 'Riksdagen säger ja till förslaget', tone: 'yes' },
    rejected: { label: 'Riksdagen säger nej till förslaget', tone: 'no' },
  },
  prime_minister_support: {
    adopted: { label: 'Statsministern sitter kvar', tone: 'yes' },
    rejected: { label: 'Statsministern måste avgå', tone: 'no' },
  },
  no_confidence: {
    adopted: { label: 'Riksdagen säger ja till misstroende', tone: 'yes' },
    rejected: { label: 'Riksdagen säger nej till misstroende', tone: 'no' },
  },
};

export function resultOf(d: {
  outcome: Decision['outcome'];
  chamber_vote?: { kind: ChamberKind } | undefined;
}): { label: string; tone: ResultTone } {
  const kind = d.chamber_vote?.kind;
  if (kind) return CHAMBER_RESULTS[kind][d.outcome === 'adopted' ? 'adopted' : 'rejected'];
  return RESULTS[d.outcome];
}

const COUNT_WORDS = [
  'noll',
  'en',
  'två',
  'tre',
  'fyra',
  'fem',
  'sex',
  'sju',
  'åtta',
  'nio',
  'tio',
  'elva',
  'tolv',
];

/** A count that can open a sentence; larger numbers stay digits and get a word before them. */
export function countWord(n: number, neuter = false): string {
  if (n === 1 && neuter) return 'ett';
  return COUNT_WORDS[n] ?? String(n);
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "148 ja, 147 nej, 0 avstår, 54 frånvarande", the vote bar's text alternative. */
export function tallyLabel(
  [yes, no, abstain, absent]: readonly number[],
  labels: readonly string[] = ['ja', 'nej', 'avstår'],
): string {
  const [a, b, c] = labels.map((l) => l.toLowerCase());
  return `${yes} ${a}, ${no} ${b}, ${abstain} ${c}, ${absent} frånvarande`;
}

export function joinNames(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} och ${names.at(-1)}`;
}

/** The sentence under the main vote, or where the box has no tally, instead of it. */
export function mainPointNote(d: Decision, point: DecisionPoint | undefined): string {
  if (!point) {
    const voted = d.points.filter((p) => p.method === 'vote').length;
    if (voted > 0) return 'Partiernas röster i ärendet finns längre ned.';
    return d.points.every((p) => p.method === 'acclamation')
      ? 'Riksdagen beslutar utan omröstning.'
      : 'Riksdagens öppna data visar ingen omröstning.';
  }
  if (d.chamber_vote) {
    return 'Kammaren röstar utan att något utskott har lämnat ett förslag.';
  }
  const where = `punkt ${point.punkt} i betänkandet, ”${point.rubrik}”`;
  if (point.vote) {
    return point.vote.about === 'reasoning'
      ? `Omröstningen gäller motiveringen i ${where}.`
      : `Omröstningen gäller ${where}.`;
  }
  if (point.method === 'acclamation') return `Riksdagen beslutar utan omröstning om ${where}.`;
  if (point.method === 'vote') {
    return `Riksdagen röstar om ${where}, men rösterna saknas i riksdagens öppna data. De finns i kammarens protokoll från den ${longDate(d.date)}.`;
  }
  return `Riksdagens öppna data säger inte hur riksdagen beslutar om ${where}.`;
}

/**
 * The committee's proposal falls although more members vote yes than no: the point needs a special
 * majority.
 */
const fallsShort = (point: DecisionPoint) =>
  point.winner === 'rejected' && !!point.vote && point.vote.totals[0] > point.vote.totals[1];

/** Said in the box when the committee did not get its way. `hasLaws`: the decision enacts laws. */
export function winnerNote(point: DecisionPoint | undefined, hasLaws = false): string | undefined {
  if (point && fallsShort(point)) {
    const rest = hasLaws ? ' Andra delar av ärendet blir lag.' : '';
    return `Fler röstar ja än nej, men det räcker inte här. Utskottets förslag i punkt ${point.punkt} kräver en särskild majoritet och går inte igenom den här gången.${rest}`;
  }
  switch (point?.winner) {
    case 'reservation':
      return point.reservation === undefined
        ? 'Riksdagen går emot utskottet och säger ja till en reservation.'
        : `Riksdagen går emot utskottet och säger ja till reservation ${point.reservation}.`;
    case 'other':
      return 'Riksdagen går emot utskottet och säger ja till ett annat förslag.';
    case 'rejected':
      return 'Riksdagen säger nej till utskottets förslag.';
    case 'unknown':
      return 'Riksdagens öppna data visar inte vilket förslag som vinner.';
    default:
      return undefined;
  }
}

export const VILANDE_NOTE =
  'Riksdagen antar grundlagsändringen som vilande. Den börjar gälla först om riksdagen säger ja en gång till efter ett riksdagsval.';

/** One sentence about a vote that is not the main one. */
export function otherVoteSentence(point: DecisionPoint): string {
  const vote: DecisionVote | undefined = point.vote;
  if (!vote) {
    if (point.method === 'vote') {
      return 'Riksdagen röstar om punkten, men rösterna saknas i riksdagens öppna data.';
    }
    return '';
  }
  const [yes, no, abstain] = vote.totals;
  const from = vote.against.length > 0 ? ` från ${joinNames(vote.against.map(partyName))}` : '';
  const members = abstain === 1 ? 'ledamot' : 'ledamöter';
  const abstained =
    abstain === 0
      ? ''
      : abstain <= 12
        ? ` ${capitalize(countWord(abstain))} ${members} avstår.`
        : ` Dessutom avstår ${abstain} ${members}.`;
  const reasoning = vote.about === 'reasoning' ? 'Omröstningen gäller motiveringen. ' : '';
  const counts = `Av ledamöterna röstar ${yes} ja till utskottets förslag och ${no} nej.`;
  let text: string;
  switch (point.winner) {
    case 'committee':
      text = `Utskottets förslag vinner över motförslaget${from} med ${yes} röster mot ${no}.`;
      break;
    case 'reservation':
      text = `Reservationen${from} vinner över utskottets förslag med ${no} röster mot ${yes}.`;
      break;
    case 'other':
      text = `Ett annat förslag vinner över utskottets. ${counts}`;
      break;
    case 'rejected':
      text = `Utskottets förslag faller. ${counts}`;
      break;
    default:
      text = `${counts} Vilket förslag som vinner framgår inte av riksdagens öppna data.`;
  }
  return `${reasoning}${text}${abstained}`;
}

export function moreVotesSummary(n: number, hasMain: boolean): string {
  const word = capitalize(countWord(n));
  const noun = n === 1 ? 'omröstning' : 'omröstningar';
  if (n > 12) return `Fler ${noun} i ärendet (${n})`;
  return hasMain ? `${word} ${noun} till i ärendet` : `${word} ${noun} i ärendet`;
}

/** Sentence above the följdmotioner. */
export function followUpIntro(parties: readonly string[], count: number): string {
  const noun = count === 1 ? 'följdmotion' : 'följdmotioner';
  const from = parties.length > 0 ? ` från ${joinNames(parties.map(partyName))}` : '';
  return `Utskottet behandlar ${countWord(count)} ${noun}${from}. En följdmotion är ett svar på ett förslag från till exempel regeringen.`;
}

export function otherMotionsNote(count: number, hasFollowUps: boolean): string {
  const noun = count === 1 ? 'motion' : 'motioner';
  const n = countWord(count);
  return hasFollowUps
    ? `Utskottet behandlar också ${n} ${count === 1 ? 'annan' : 'andra'} ${noun} i ärendet.`
    : `Utskottet behandlar ${n} ${noun} i ärendet.`;
}

export function followUpTitle(party: string | null): string {
  return party ? `Följdmotion från ${partyName(party)}` : 'Följdmotion';
}

export function proposalStep(kind: Decision['proposals'][number]['kind']): string {
  switch (kind) {
    case 'proposition':
      return 'Regeringen lämnar en proposition';
    case 'skrivelse':
      return 'Regeringen lämnar en skrivelse';
    case 'redogorelse':
      return 'Riksdagen får en redogörelse';
    case 'framstallning':
      return 'Riksdagen får en framställning';
  }
}

export const PROPOSAL_KIND_LABELS: Record<Decision['proposals'][number]['kind'], string> = {
  proposition: 'Proposition',
  skrivelse: 'Skrivelse',
  redogorelse: 'Redogörelse',
  framstallning: 'Framställning',
};

export function motionsStep(count: number): string {
  if (count > 12) return `Sammanlagt ${count} följdmotioner kommer in`;
  return `${capitalize(countWord(count))} ${count === 1 ? 'följdmotion' : 'följdmotioner'} kommer in`;
}

export const COMMITTEE_STEP = (committee: string) => `${committee} lämnar sitt förslag`;

/**
 * The result with its tally. The tally is left out where it is not a tally of the result: a vote on
 * the reasoning, or one the committee's proposal does not win.
 */
export function decisionStep(d: Decision, point: DecisionPoint | undefined): string {
  const label = resultOf(d).label;
  const vote = point?.vote;
  if (vote?.about !== 'decision' || point?.winner !== 'committee') return label;
  return `${label}, ${vote.totals[0]} mot ${vote.totals[1]}`;
}

/** Said above the tally when a yes in the vote is not a yes to what the result line says. */
export function tallyNote(d: Decision, point: DecisionPoint): string | undefined {
  if (d.chamber_vote) return CHAMBER_RULES[d.chamber_vote.kind];
  // A vote on the reasoning is said by `mainPointNote`, under the tally.
  // After a part yes the committee may propose a no on this point, and the files do not say.
  if (point.vote?.about === 'decision' && d.outcome === 'partly') return YES_MEANS;
  if (
    point.vote?.about === 'decision' &&
    d.outcome === 'rejected' &&
    point.winner === 'committee'
  ) {
    return 'Utskottet föreslår nej, så ett ja i omröstningen är ett nej till förslaget.';
  }
  return undefined;
}

/** A step with several laws; one law reads "SFS 2023:823 börjar gälla" in the page itself. */
export function lawsStep(count: number, inForce: string | null): string {
  const laws = count > 12 ? `Sammanlagt ${count} lagar` : `${capitalize(countWord(count))} lagar`;
  return inForce === null ? laws : `${laws} börjar gälla`;
}

export const ONE_LAW_STARTS = 'börjar gälla';

/** "30 november 2023". */
export function longDate(iso: string): string {
  return new Intl.DateTimeFormat('sv-SE', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
}

/** The result and then what the page shows: the party votes, the linked promises, both or neither. */
export function metaDescription(
  d: Decision,
  point: DecisionPoint | undefined,
  hasPromises: boolean,
): string {
  if (d.chamber_vote) {
    return `${resultOf(d).label}. Se hur partierna röstar om ${chamberSubject(d.chamber_vote)}${hasPromises ? ' och vilka löften beslutet rör' : ''}.`;
  }
  const hasVotes = d.points.some((p) => p.vote);
  const title = `”${d.title}”`;
  const shows = hasVotes
    ? `Se hur partierna röstar om ${title}${hasPromises ? ' och vilka löften beslutet rör' : ''}.`
    : hasPromises
      ? `Se vilka löften beslutet om ${title} rör.`
      : `Beslutet gäller ${title}.`;
  return `${decisionStep(d, point)}. ${shows}`;
}

/** The summary line that opens the list of a decision's many laws among the sources. */
export function moreLawsSummary(firstSfs: string, total: number): string {
  return `SFS ${firstSfs} och ${total - 1} lagar till`;
}

// --- the model-written headline ---------------------------------------------------------------------

/**
 * The headline of a decision, the one accessor every page uses: present tense, past only when the
 * decision has ended. Nothing without a headline written from the decision as it is now; the caller
 * then shows the betänkande title.
 */
export function decisionHeadline(
  d: Parameters<typeof decisionTextBasis>[0],
  record: Pick<DecisionText, 'headline'> | undefined,
  state: 'current' | 'amended' | 'ended',
): string | undefined {
  const headline = record?.headline;
  if (!headline || headline.basis !== decisionTextBasis(d)) return undefined;
  return state === 'ended' ? headline.past : headline.present;
}

// --- the decision card on the promise page --------------------------------------------------------

export const CARD_LABEL = 'Riksdagsbeslut';
export const CONTROL_HEADING = 'Beslut och dokument att kontrollera mot';

/** Said after a document in the trail that the promise does not cite. */
export const notLinkedNote = (kind: 'prop' | 'bet' | 'sfs' | 'vote') =>
  kind === 'bet' ? 'Inte kopplat till löftet' : 'Inte kopplad till löftet';

const STANCE_PHRASES: Record<VoteValue, string> = {
  yes: 'röstar ja',
  no: 'röstar nej',
  abstain: 'avstår från att rösta',
  absent: 'är frånvarande',
};

/**
 * How the promise's parties vote, one line per side they are on. "Löftets partier" when a promise
 * of several parties has them all on one side, and only where the promise is the page's own: on
 * another promise's card the words would point at the wrong one.
 */
export function stanceLines(
  votes: readonly { party: string; stance: VoteValue }[],
  promiseParties: number,
  ownPromise: boolean,
): string[] {
  const [first] = votes;
  if (!first) return [];
  const together = ownPromise && promiseParties > 1 && votes.length === promiseParties;
  if (together && votes.every((v) => v.stance === first.stance)) {
    return [`Löftets partier ${STANCE_PHRASES[first.stance]}`];
  }
  return [...new Set(votes.map((v) => v.stance))].map((stance) => {
    const names = votes.filter((v) => v.stance === stance).map((v) => partyName(v.party));
    return `${joinNames(names)} ${STANCE_PHRASES[stance]}`;
  });
}

/** What the card says about a law's date: the evidence's date is the day it starts, or was issued. */
export function lawDateNote(date: string, unset: boolean): string {
  return unset
    ? `Utfärdad den ${longDate(date)}, datum för ikraftträdande inte bestämt`
    : `Börjar gälla den ${longDate(date)}`;
}

/**
 * The sentences under the card's tally, or instead of it. Nothing where the tally says what the
 * result line says: the committee wins the point that adopts the proposal.
 */
export function cardNotes(d: Decision, point: DecisionPoint | undefined): string[] {
  if (!point?.vote) {
    // Votes on other points are on the decision page, which the card links to.
    if (!point && d.points.some((p) => p.method === 'vote')) return [];
    return [mainPointNote(d, point)];
  }
  const plain =
    point.punkt === d.main_point &&
    point.winner === 'committee' &&
    point.vote.about === 'decision' &&
    d.outcome === 'adopted';
  if (plain) return [];
  const yes = tallyNote(d, point) ?? YES_MEANS;
  const winner = winnerNote(point, d.laws.length > 0);
  return [mainPointNote(d, point), yes, ...(winner ? [winner] : [])];
}

// --- the Riksdag's own summary ------------------------------------------------------------------

/** Text the riksdagen.se page carries around the summary (party vote lists, links), not part of it. */
const PAGE_CHROME =
  /^(Så röstade partierna|Omröstning om |Ärendet (beslutades|avgjordes) genom|Voteringsresultat|Ja – \d+ röster)/;

const YES_NO =
  /^Riksdagen (?:(?:sa|sade|säger|röstade|röstar) (ja|nej)\b(?: till)?|(godkände|godkänner))\s+(.*)$/s;
/** The object only names what was voted on: a proposal or an agreement. */
const NAMES_PROPOSAL = /^(?:(?:regeringens|framställningens) (?:förslag|proposition)\b|avtalet\b)/;
/** A clause that says what the proposal does: then the sentence tells more than yes or no. */
const HAS_CONTENT = /\b(?:att|som)\b/;

const ABBREVIATION = /\b(?:bl\.a|t\.ex|s\.k|dvs|ca|kap|inkl|resp)\.$/i;

/** The first sentence of `text` and the rest, which is empty when there is only one. */
function splitFirstSentence(text: string): [string, string] {
  const boundary = /[.!?](?=\s+[A-ZÅÄÖ0-9]|$)/g;
  for (let m = boundary.exec(text); m; m = boundary.exec(text)) {
    const first = text.slice(0, m.index + 1);
    if (!ABBREVIATION.test(first)) return [first, text.slice(m.index + 1).trim()];
  }
  return [text, ''];
}

/**
 * The Riksdag's summary as it is quoted: without the page text around it and, when the first
 * sentence only says yes or no to the proposal (the result line says that), without that sentence.
 * `omitted` tells the page to mark it "[...]". Nothing is ever reworded, and a summary is never
 * emptied.
 */
export function quotedSummary(d: Pick<Decision, 'summary' | 'outcome'>): {
  paragraphs: string[];
  omitted: boolean;
} {
  const end = d.summary.findIndex((p) => PAGE_CHROME.test(p));
  const paragraphs = end === -1 ? d.summary : d.summary.slice(0, end);
  const [head, ...rest] = paragraphs;
  if (head === undefined) return { paragraphs, omitted: false };
  const [first, after] = splitFirstSentence(head);
  const match = YES_NO.exec(first);
  if (!match) return { paragraphs, omitted: false };
  const [, answer, approves, object] = match;
  const agrees =
    (d.outcome === 'adopted' && (answer === 'ja' || approves !== undefined)) ||
    (d.outcome === 'rejected' && answer === 'nej');
  if (!agrees || !NAMES_PROPOSAL.test(object!) || HAS_CONTENT.test(object!)) {
    return { paragraphs, omitted: false };
  }
  const remaining = after === '' ? rest : [after, ...rest];
  if (remaining.length === 0) return { paragraphs, omitted: false };
  return { paragraphs: remaining, omitted: true };
}

// --- the decision list --------------------------------------------------------------------------

/** "2022–2026". */
export const termYears = (term: string) => term.replace('-', '–');

export const LIST_TITLE = 'Beslut i riksdagen';

export const LIST_INTRO =
  'Här ser du vad riksdagen beslutar under mandatperioden och hur partierna röstar när det blir omröstning.';

export const noDecisions = (years: string) =>
  `Vi har inte lagt in besluten från mandatperioden ${years} ännu.`;

const num = (n: number) => n.toLocaleString('sv-SE');

/** How many of the list's decisions touch a promise; the list has at least one decision. */
export function listCountSentence({
  total,
  withPromises,
}: {
  total: number;
  withPromises: number;
}): string {
  if (total === 1) {
    return withPromises === 0
      ? 'Beslutet har inget kopplat löfte.'
      : 'Beslutet rör minst ett löfte.';
  }
  if (withPromises === 0) return `Inget av de ${num(total)} besluten har ett kopplat löfte.`;
  if (withPromises === 1) return `Ett av ${num(total)} beslut rör minst ett löfte.`;
  return `Av ${num(total)} beslut rör ${num(withPromises)} minst ett löfte.`;
}

export function listDescription(
  years: string,
  { total, withPromises }: { total: number; withPromises: number },
): string {
  if (total === 0) return noDecisions(years);
  const votes =
    withPromises > 0
      ? ', hur partierna röstar och vilka löften besluten rör'
      : ' och hur partierna röstar';
  return `Se vad riksdagen beslutar ${years}${votes}.`;
}

/** The line of a decision row that says how many promises it touches; nothing when none. */
export function touchedLine(n: number): string | undefined {
  if (n === 0) return undefined;
  return n === 1 ? 'Rör 1 löfte' : `Rör ${num(n)} löften`;
}

/** The line of a motion row that says how many promises it is tied to; nothing when none. */
export function touchedByMotion(n: number): string | undefined {
  if (n === 0) return undefined;
  return n === 1 ? 'Hör ihop med 1 löfte' : `Hör ihop med ${num(n)} löften`;
}

export const yrkandeCount = (n: number) => `${num(n)} yrkande${n === 1 ? '' : 'n'}`;

export const ENDED_LABEL = 'Gäller inte längre';
export const LATER_LABEL = 'Senare beslut om samma lag';

export function endedNote(since: string, acts: number): string {
  return acts === 1
    ? `Lagen som beslutet rör är upphävd sedan ${longDate(since)}.`
    : `Lagarna som beslutet rör är upphävda sedan ${longDate(since)}.`;
}

export function laterLawsLine(laws: Decision['laws']): string {
  const byDate = new Map<string | null, string[]>();
  for (const l of laws) byDate.set(l.in_force, [...(byDate.get(l.in_force) ?? []), l.sfs]);
  return [...byDate]
    .map(([date, numbers]) => `SFS ${numbers.join(', ')} gäller från ${date}`)
    .join(' · ');
}

export function moreLaterNote(count: number): string {
  return `Ytterligare ${countWord(count, true)} senare beslut om samma lag visas inte här.`;
}
