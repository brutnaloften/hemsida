/**
 * Pure parser from a cached betänkande (`tools/out/riksdag-text/<dok_id>.xml`, the dokumentstatus
 * payload) to a `Decision` (src/schema/decision.ts, docs/data-model.md "Decisions"). No file or
 * network access: the caller reads the XML and passes the laws of the SFS store in.
 */
import { betDecisionDate, isBetDecided } from './decided-by.ts';
import { decodeEntities } from './riksdag-text.ts';
import { chamberDecision, type ChamberDecision } from './riksdag-tier1.ts';
import {
  decisionSchema,
  PARTIES,
  type Decision,
  type DecisionPoint,
  type DecisionVote,
  type VoteRow,
} from './schema.ts';
import type { SfsLaw } from './sfs-register.ts';

type Party = (typeof PARTIES)[number];

// `decodeEntities` only knows the XML basics; `forslag` and `notis` also carry named Latin ones.
// Kept here, not added there: changing that function changes the text behind the score caches.
const LATIN_ENTITIES: Record<string, string> = {
  aring: 'å',
  auml: 'ä',
  ouml: 'ö',
  Aring: 'Å',
  Auml: 'Ä',
  Ouml: 'Ö',
  eacute: 'é',
  Eacute: 'É',
  uuml: 'ü',
  sect: '§',
  ndash: '–',
  mdash: '—',
  rdquo: '”',
  ldquo: '“',
  rsquo: '’',
  lsquo: '‘',
  hellip: '…',
};

const decode = (s: string): string =>
  decodeEntities(s.replace(/&([a-zA-Z]+);/g, (whole, name) => LATIN_ENTITIES[name] ?? whole));

const tidy = (s: string): string =>
  s
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Raw content of the first `<tag>` element, or ''. */
const raw = (block: string, tag: string): string =>
  block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? '';

/** A plain XML field, decoded. */
const field = (block: string, tag: string): string => tidy(decode(raw(block, tag)));

const blocks = (xml: string, tag: string): string[] =>
  xml
    .split(`<${tag}>`)
    .slice(1)
    .map((b) => b.split(`</${tag}>`)[0] ?? '');

/** Escaped HTML in an XML field -> plain-text paragraphs. */
export function htmlParagraphs(escaped: string): string[] {
  return decode(escaped)
    .split(/<\/(?:p|li|h\d|ul|ol|div)>|<br\s*\/?>/i)
    .map((p) => tidy(decode(p.replace(/<[^>]*>/g, ''))))
    .filter((p) => p !== '');
}

function uppgift(xml: string, kod: string): string {
  for (const body of blocks(xml, 'uppgift')) {
    if (raw(body, 'kod') === kod) return raw(body, 'text');
  }
  return '';
}

export function decisionId(rm: string, beteckning: string): string {
  return `${rm}-${beteckning}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-');
}

/** The term a riksmöte (`2023/24`) starts in; terms begin in election years (2018, 2022, ...). */
export function termOfRm(rm: string): string {
  const year = Number(rm.slice(0, 4));
  const start = 2018 + 4 * Math.floor((year - 2018) / 4);
  return `${start}-${start + 4}`;
}

// --- what a point's text does -------------------------------------------------------------------

type Disposition = 'adopt' | 'reject' | 'partly' | 'file' | 'unclear';

const PROPOSAL = '(?:proposition|skrivelse|framställning|redogörelse)(?:n|en|erna|arna)?';
const OWNER = '(?:regeringens|framställningens|utskottets)';
const re = (source: string) => new RegExp(source, 'i');
const PARTLY = [
  re(`\\b(?:bifaller|avslår) (?:riksdagen )?delvis (?:regeringens )?${PROPOSAL}`),
  re(`\\bdelvis (?:bifaller|avslår) (?:riksdagen )?(?:regeringens )?${PROPOSAL}`),
];
const ADOPT = [
  re(`\\bbifaller (?:riksdagen )?(?:regeringens )?${PROPOSAL}`),
  re(
    `\\bantar (?:som vilande |slutligt )?(?:(?:det|de) vilande )?(?:${OWNER} )?(?:vilande )?förslag`,
  ),
  re('\\bantar (?:som vilande )?(?:utskottets |regeringens )?lag'),
  re('\\bgodkänner (?:avtalet|konventionen|protokollet|överenskommelsen|ändringen|ändringarna)'),
  re(`\\bgodkänner ${OWNER} förslag`),
  re('\\briksdagen anvisar\\b'),
];
const REJECT = [
  re(`\\bavslår (?:riksdagen )?(?:regeringens )?${PROPOSAL}`),
  re(`\\bavslår ${OWNER} (?:förslag|proposition)`),
];
/**
 * Funds granted as the government proposed, and in the next sentence the same proposal rejected
 * (HD01TU1): one of the two is a slip, and the text cannot say which.
 */
const CONTRADICTION =
  /\banvisar[^.]*\benligt regeringens förslag\. ?därmed avslår riksdagen proposition/i;
/** A first reading of a constitutional amendment: adopted as vilande, not yet law. */
const VILANDE = /\bantar\b[^.]*?\bsom vilande\b/i;
const FILE = /\blägger\b[^.]*\btill handlingarna\b/i;

/** How a committee point's proposal text disposes of a proposal, or null when it does not. */
export function disposition(forslag: string): Disposition | null {
  if (CONTRADICTION.test(forslag)) return 'unclear';
  if (PARTLY.some((p) => p.test(forslag))) return 'partly';
  const adopts = ADOPT.some((p) => p.test(forslag));
  const rejects = REJECT.some((p) => p.test(forslag));
  if (adopts && rejects) return 'partly';
  if (adopts) return 'adopt';
  if (rejects) return 'reject';
  return FILE.test(forslag) ? 'file' : null;
}

const ANNOUNCES = /\btillkännager\b/i;
const SUPPORTS_MOTION = /\bbifaller (?:riksdagen )?(?:delvis )?motion/i;
// Also "motionsyrkandena" (points that dispose of the motions listed in an annex).
const MENTIONS_MOTION = /\bmotion/i;

// --- votes --------------------------------------------------------------------------------------

const PARTY_SET: ReadonlySet<string> = new Set(PARTIES);

const partyList = (s: string): Party[] =>
  s
    .split(/[\s,"]+|\boch\b/)
    .filter((p): p is Party => PARTY_SET.has(p))
    .filter((p, i, all) => all.indexOf(p) === i);

function voteOfTable(table: string, fallbackAgainst: Party[], where: string): DecisionVote {
  const caption = raw(table, 'caption');
  const about = /motivfrågan/i.test(caption) ? 'reasoning' : 'decision';
  const named = /mot reservation \d+ \(([^)]*)\)/i.exec(caption)?.[1];
  const parties: Partial<Record<Party, VoteRow>> = {};
  let other: VoteRow | undefined;
  for (const m of table.matchAll(
    /class="parti">([^<]*)<\/th>((?:\s*<td[^>]*>\d+<\/td>){4})\s*<\/tr>/g,
  )) {
    const name = m[1]!.trim();
    const row = [...m[2]!.matchAll(/>(\d+)</g)].map((n) => Number(n[1])) as VoteRow;
    if (name === '-') other = row;
    else if (PARTY_SET.has(name)) parties[name as Party] = row;
    else throw new Error(`${where}: unknown party "${name}" in the vote table`);
  }
  const foot = /class="totalt">[^<]*<\/th>((?:\s*<td[^>]*>\d+<\/td>){4})/.exec(table)?.[1];
  if (!foot) throw new Error(`${where}: vote table without totals`);
  const totals = [...foot.matchAll(/>(\d+)</g)].map((n) => Number(n[1])) as VoteRow;
  const rows = [...Object.values(parties), ...(other ? [other] : [])];
  totals.forEach((total, i) => {
    const sum = rows.reduce((n, r) => n + r[i]!, 0);
    if (sum !== total)
      throw new Error(`${where}: vote totals ${total} differ from the sum of the rows ${sum}`);
  });
  return {
    about,
    against: named ? partyList(named) : fallbackAgainst,
    parties,
    ...(other ? { other } : {}),
    totals,
  };
}

// --- points -------------------------------------------------------------------------------------

interface ParsedPoint {
  point: DecisionPoint;
  forslag: string;
  disposition: Disposition | null;
}

function winnerOf(value: string): Pick<DecisionPoint, 'winner' | 'reservation'> {
  const v = value.toLowerCase();
  // `bifall` is how a point decided under special rules says that the proposal passed.
  if (v === 'utskottet' || v === 'bifall') return { winner: 'committee' };
  const reservation = /^reservation (\d+)$/.exec(v)?.[1];
  if (reservation) return { winner: 'reservation', reservation: Number(reservation) };
  if (v === 'ovrigtyrkande') return { winner: 'other' };
  if (v === 'avslagen' || v === 'avslag') return { winner: 'rejected' };
  return { winner: 'unknown' };
}

function parsePoint(
  block: string,
  dokId: string,
  chamber: ChamberDecision | null,
): ParsedPoint | null {
  const punkt = Number(field(block, 'punkt'));
  // Point 0 is a procedural motion (e.g. a yrkande on återförvisning), not a committee proposal.
  if (!punkt) return null;
  const where = `${dokId} point ${punkt}`;
  const forslag = htmlParagraphs(raw(block, 'forslag')).join(' ');
  const does = disposition(forslag);
  const kind: DecisionPoint['kind'] = does
    ? 'proposal'
    : ANNOUNCES.test(forslag)
      ? 'announcement'
      : MENTIONS_MOTION.test(forslag)
        ? 'motions'
        : 'other';

  // The sakfråga when the point has two tables; the motivfråga only when it is all there is.
  const tables = decode(raw(block, 'votering_sammanfattning_html')).match(
    /<table[\s\S]*?<\/table>/g,
  );
  const against = partyList(field(block, 'motforslag_partier'));
  const votes = (tables ?? []).map((t) => voteOfTable(t, against, where));
  const vote = votes.find((v) => v.about === 'decision') ?? votes[0];
  // The API writes some ids in upper case.
  const id = field(block, 'votering_id').toLowerCase();
  const type = field(block, 'beslutstyp').toLowerCase();
  const method: DecisionPoint['method'] =
    vote || type === 'röstning' ? 'vote' : type === 'acklamation' ? 'acclamation' : 'unknown';

  let winner = winnerOf(field(block, 'vinnare'));
  if (chamber?.conflicts?.includes(String(punkt))) winner = { winner: 'unknown' };
  return {
    point: {
      punkt,
      rubrik: field(block, 'rubrik'),
      kind,
      ...winner,
      // Only when the committee's text stood: otherwise it says nothing about what was adopted.
      ...(winner.winner === 'committee' && VILANDE.test(forslag) ? { vilande: true } : {}),
      method,
      ...(vote ? { vote: { ...(id ? { id } : {}), ...vote } } : {}),
    },
    forslag,
    disposition: does,
  };
}

// --- outcome ------------------------------------------------------------------------------------

function outcomeOf(
  points: ParsedPoint[],
  proposals: Decision['proposals'],
  summary: string,
  chamber: ChamberDecision | null,
): Decision['outcome'] {
  // Part of the bill was sent back to the committee: what was adopted cannot be told from here.
  if (chamber && /återförvisa/i.test(chamber.text)) return 'other';

  const disposing = points.filter((p) => p.disposition && p.disposition !== 'file');
  if (disposing.some((p) => p.disposition === 'unclear')) return 'other';
  if (disposing.length > 0) {
    // Where the committee's text did not stand, its disposition says nothing about the decision.
    const stood = disposing.filter((p) => p.point.winner === 'committee');
    const rejected = disposing.filter((p) => p.point.winner === 'rejected');
    if (stood.length + rejected.length < disposing.length) {
      return stood.some((p) => p.disposition !== 'reject') ? 'partly' : 'other';
    }
    const results = new Set<Disposition>([
      ...stood.map((p) => p.disposition!),
      // A fallen committee proposal turns adoption into rejection; the reverse cannot be read.
      ...rejected.map((p): Disposition => (p.disposition === 'reject' ? 'partly' : 'reject')),
    ]);
    if (results.size > 1 || results.has('partly')) return 'partly';
    return results.has('adopt') ? 'adopted' : 'rejected';
  }
  if (points.some((p) => p.disposition === 'file') || /till handlingarna/i.test(summary))
    return 'filed';
  // A government proposal that no point's text could be read for: do not guess.
  if (proposals.some((p) => p.kind === 'proposition' || p.kind === 'framstallning')) return 'other';

  const supported = points.some(({ point, forslag }) => {
    const rejects = !SUPPORTS_MOTION.test(forslag) && !ANNOUNCES.test(forslag);
    // A reservation that beats a plain rejection is support for what motions asked for.
    if (point.winner === 'reservation') return rejects && MENTIONS_MOTION.test(forslag);
    return point.winner === 'committee' && SUPPORTS_MOTION.test(forslag);
  });
  if (supported) return 'motions_supported';
  const allRejected =
    points.length > 0 &&
    points.every((p) => p.point.kind === 'motions' && p.point.winner === 'committee');
  return allRejected ? 'motions_rejected' : 'other';
}

// --- documents handled --------------------------------------------------------------------------

function handled(xml: string): { type: string; subtype: string; block: string }[] {
  return blocks(xml, 'referens')
    .filter((b) => raw(b, 'referenstyp') === 'behandlar')
    .map((block) => ({
      type: raw(block, 'ref_dok_typ'),
      subtype: raw(block, 'ref_dok_subtyp').toLowerCase(),
      block,
    }));
}

const designationOf = (block: string): string =>
  `${field(block, 'ref_dok_rm')}:${field(block, 'ref_dok_bet')}`;

function proposalKind(type: string, subtype: string): Decision['proposals'][number]['kind'] | null {
  if (type === 'prop') return subtype === 'skr' ? 'skrivelse' : 'proposition';
  if (type !== 'frsrdg') return null;
  return subtype === 'redogorelse' ? 'redogorelse' : 'framstallning';
}

/** True when the motion's title says it answers one of the proposals ("med anledning av ..."). */
function isFollowUp(title: string, proposals: Decision['proposals']): boolean {
  return (
    /^med anledning av\b/i.test(title) &&
    proposals.some((p) => new RegExp(`(?<!\\d)${p.designation}(?!\\d)`).test(title))
  );
}

function motionsOf(
  refs: ReturnType<typeof handled>,
  points: ParsedPoint[],
  proposals: Decision['proposals'],
): Decision['motions'] {
  return refs
    .filter((r) => r.type === 'mot')
    .map(({ block }) => {
      const designation = designationOf(block);
      const signed = field(block, 'ref_dok_subtitel').replace(/^av /, '');
      const group = /\s*\((?:båda |alla )?([^()]*)\)$/.exec(signed);
      const party = group && PARTY_SET.has(group[1]!) ? (group[1] as Party) : null;
      // "av" keeps a motion apart from a proposition with the same number.
      const cited = new RegExp(`(?<!\\d)${designation.replace('/', '\\/')} av `);
      return {
        dok_id: field(block, 'ref_dok_id'),
        designation,
        by: group ? signed.slice(0, group.index) : signed,
        party,
        points: points.filter((p) => cited.test(p.forslag)).map((p) => p.point.punkt),
        ...(isFollowUp(field(block, 'ref_dok_titel'), proposals)
          ? { follow_up: true as const }
          : {}),
      };
    });
}

// --- proposer -----------------------------------------------------------------------------------

/** "Behandlade förslag Utskottet lägger på eget initiativ fram ..." */
const OWN_INITIATIVE = /\bBehandlade förslag Utskottet [^.]{0,60}\bpå eget initiativ\b/;
/** The first reading of a vilande amendment that began in the committee. */
const FIRST_READING_INITIATIVE = /\bI sitt betänkande lade utskottet på eget initiativ fram\b/;
/** "lade regeringen fram förslag till en ändring i regeringsformen (prop. 2025/26:78)" */
const FIRST_READING_GOVERNMENT =
  /\blade regeringen fram (?:ett )?förslag\b[^()]{0,200}\(prop\. \d{4}\/\d{2}:\d+/;

/**
 * Who put forward a matter that lists no proposal, from the betänkande's text, or undefined. A
 * vilande amendment is decided a second time without a proposition among the documents handled.
 */
function proposerOf(xml: string, points: ParsedPoint[]): Decision['proposer'] {
  const text = htmlParagraphs(raw(xml, 'html')).join(' ');
  if (OWN_INITIATIVE.test(text)) return 'committee';
  if (!points.some((p) => p.point.rubrik.startsWith('Vilande'))) return undefined;
  if (FIRST_READING_INITIATIVE.test(text)) return 'committee';
  return FIRST_READING_GOVERNMENT.test(text) ? 'government' : undefined;
}

// --- laws ---------------------------------------------------------------------------------------

type DecisionLaw = Decision['laws'][number];

const sortLaws = (laws: DecisionLaw[]): DecisionLaw[] =>
  laws.sort((a, b) => a.sfs.localeCompare(b.sfs, 'sv', { numeric: true }));

/**
 * The SFS stores that can hold a law of a term's decision: the term's own, and the previous term's
 * (a law of an earlier term's proposition can be decided in the next term). 2018-2022 is the first.
 */
export function sfsTermsFor(term: string): string[] {
  const start = Number(term.slice(0, 4));
  return start > 2018 ? [`${start - 4}-${start}`, term] : [term];
}

/**
 * `found` with what only the file may know about its laws: the repeal date, which
 * tools/refresh-repeals.ts reads fresh from the register while the SFS store can be built from
 * cached pages (so the file's date wins), and an Omfattning the store lacks.
 */
export function carryRegisterFacts(found: DecisionLaw[], existing: DecisionLaw[]): DecisionLaw[] {
  const old = new Map(existing.map((l) => [l.sfs, l]));
  return found.map((l) => {
    const before = old.get(l.sfs);
    const omfattning = l.omfattning ?? before?.omfattning;
    // The file's date and repealing act belong together.
    const register = before?.repealed ? before : l;
    const { repealed, repealed_by } = register;
    const { repealed: _repealed, repealed_by: _by, ...law } = l;
    return {
      ...law,
      ...(omfattning ? { omfattning } : {}),
      ...(repealed ? { repealed } : {}),
      ...(repealed_by ? { repealed_by } : {}),
    };
  });
}

/**
 * `found` plus the laws of `existing` that `found` lacks, and the known in-force date of a law that
 * `found` has none for: for when the SFS store is missing or knows less than the file.
 */
export function keepLaws(found: DecisionLaw[], existing: DecisionLaw[]): DecisionLaw[] {
  const old = new Map(existing.map((l) => [l.sfs, l]));
  const have = new Set(found.map((l) => l.sfs));
  return sortLaws([
    ...carryRegisterFacts(found, existing).map((l) => ({
      ...l,
      in_force: l.in_force ?? old.get(l.sfs)?.in_force ?? null,
    })),
    ...existing.filter((l) => !have.has(l.sfs)),
  ]);
}

/**
 * What `next` says less about than `prev` (laws apart, see `keepLaws`): empty when nothing is
 * lost. A decided betänkande never shrinks, so anything here comes from an incomplete document.
 */
export function lostContent(next: Decision, prev: Decision): string[] {
  const lost: string[] = [];
  for (const key of ['summary', 'proposals', 'points', 'motions'] as const) {
    if (next[key].length < prev[key].length) {
      lost.push(`${key} ${prev[key].length} -> ${next[key].length}`);
    }
  }
  const after = new Map(next.points.map((p) => [p.punkt, p]));
  for (const before of prev.points) {
    const point = after.get(before.punkt);
    if (before.vote && !point?.vote) lost.push(`the vote of point ${before.punkt}`);
    if (before.winner !== 'unknown' && point?.winner === 'unknown') {
      lost.push(`the winner of point ${before.punkt}`);
    }
  }
  if (prev.proposer && !next.proposer && next.proposals.length === 0) lost.push('the proposer');
  if (prev.main_point !== null && next.main_point === null) lost.push('the main point');
  if (prev.outcome !== 'other' && next.outcome === 'other') lost.push(`outcome ${prev.outcome}`);
  return lost;
}

/**
 * `adopted -> rejected` when a published definite outcome turns into another definite one (going to
 * `other` is a loss, see `lostContent`). Not held back, but reported.
 */
export function outcomeChange(next: Decision, prev: Decision): string | null {
  if (next.outcome === prev.outcome || next.outcome === 'other' || prev.outcome === 'other') {
    return null;
  }
  return `${prev.outcome} -> ${next.outcome}`;
}

/**
 * `build-decisions --keep-published`: `found`, or all of `existing` when `found` would lose anything
 * of it (`lost`), so that two parses are never mixed. Laws are merged either way.
 */
export function keepPublished(
  found: Decision,
  existing: Decision,
): { decision: Decision; lost: string[] } {
  const lost = lostContent(found, existing);
  return {
    decision: {
      ...(lost.length > 0 ? existing : found),
      laws: keepLaws(found.laws, existing.laws),
    },
    lost,
  };
}

// --- entry point --------------------------------------------------------------------------------

/**
 * Parse one betänkande, or null when it is not a betänkande with a recorded decision. `laws` is the
 * SFS store's laws (any superset): those citing this betänkande are kept.
 */
export function parseDecision(xml: string, laws: readonly SfsLaw[] = []): Decision | null {
  if (!isBetDecided(xml)) return null;
  const doc = xml.slice(0, xml.indexOf('</dokument>')).replace(/<html>[\s\S]*<\/html>/, '');
  const dokId = field(doc, 'dok_id');
  const rm = field(doc, 'rm');
  const beteckning = field(doc, 'beteckning');
  const designation = `${rm}:${beteckning}`;
  const date = betDecisionDate(xml) ?? uppgift(xml, 'beslutdatumtid').slice(0, 10);
  const chamber = chamberDecision(xml);
  const points = blocks(xml, 'utskottsforslag')
    .map((b) => parsePoint(b, dokId, chamber))
    .filter((p) => p !== null);
  const refs = handled(xml);
  const proposals = refs.flatMap(({ type, subtype, block }) => {
    const kind = proposalKind(type, subtype);
    if (!kind) return [];
    return [
      {
        dok_id: field(block, 'ref_dok_id'),
        designation: designationOf(block),
        title: field(block, 'ref_dok_titel'),
        kind,
      },
    ];
  });
  const committeeSummary = tidy(decode(uppgift(xml, 'beslutssammanfattningusk')));
  // Adopts only as vilande: a first reading, which makes nothing law yet.
  const firstReading =
    points.some((p) => p.point.vilande) &&
    !points.some(
      (p) => p.disposition === 'adopt' && p.point.winner === 'committee' && !p.point.vilande,
    );
  const main = points.find((p) => p.disposition && p.disposition !== 'file');
  const proposer = proposals.length === 0 ? proposerOf(xml, points) : undefined;

  const parsed = decisionSchema.safeParse({
    id: decisionId(rm, beteckning),
    term: termOfRm(rm),
    dok_id: dokId,
    rm,
    beteckning,
    title: field(doc, 'titel'),
    committee: field(doc, 'organ'),
    date,
    published: field(doc, 'datum').slice(0, 10),
    outcome: outcomeOf(points, proposals, committeeSummary, chamber),
    summary: htmlParagraphs(uppgift(xml, 'notis')),
    proposals,
    laws: sortLaws(
      laws
        // A constitutional amendment's law cites both its betänkanden; the second one decided it.
        .filter((l) => l.bets.includes(designation) && !(firstReading && l.bets.length > 1))
        .map((l) => ({
          sfs: l.sfs,
          title: l.title,
          base_sfs: l.base_sfs,
          in_force: l.ikraft,
          ...(l.omfattning ? { omfattning: l.omfattning } : {}),
          ...(l.repealed ? { repealed: l.repealed } : {}),
          ...(l.repealed_by ? { repealed_by: l.repealed_by } : {}),
        })),
    ),
    points: points.map((p) => p.point),
    ...(proposer ? { proposer } : {}),
    main_point: main?.point.punkt ?? null,
    motions: motionsOf(refs, points, proposals),
  });
  if (!parsed.success) throw new Error(`${dokId}: ${parsed.error.message}`);
  return parsed.data;
}
