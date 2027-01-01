/**
 * View logic of /beslut/<id>/, pure so it can be tested without Astro. Plain Node loads this too
 * (tools/write-decision-texts.ts): runtime imports are relative.
 */
import { isRiksdagEvidence, PARTIES } from '../schema/promise.ts';
import type { PromiseRecord, RiksdagEvidence, VoteValue } from '../schema/promise.ts';
import type { Decision, DecisionPoint, DecisionVote, VoteRow } from '../schema/decision.ts';
import type { Term } from '../schema/term.ts';
import { partyRole, type Role } from './terms.ts';

type Party = (typeof PARTIES)[number];
type Relevance = RiksdagEvidence['relevance'];

/** What the pages need of a promise. */
export type LinkedPromiseData = Pick<
  PromiseRecord,
  'id' | 'title' | 'parties' | 'roles' | 'verdict' | 'evidence'
>;

interface Link {
  promise: LinkedPromiseData;
  kind: 'bet' | 'prop' | 'sfs' | 'vote';
  relevance: Relevance;
}

/** dok_id (and `sfs-<year>-<number>`) to the promise evidence that cites it. */
export type PromiseIndex = Map<string, Link[]>;

/** Built once for all pages: the pages look their documents up, they do not scan the promises. */
export function buildPromiseIndex(promises: readonly LinkedPromiseData[]): PromiseIndex {
  const index: PromiseIndex = new Map();
  for (const promise of promises) {
    for (const e of promise.evidence) {
      if (!isRiksdagEvidence(e)) continue;
      if (e.kind !== 'bet' && e.kind !== 'prop' && e.kind !== 'sfs' && e.kind !== 'vote') continue;
      let list = index.get(e.dok_id);
      if (!list) index.set(e.dok_id, (list = []));
      list.push({ promise, kind: e.kind, relevance: e.relevance });
    }
  }
  return index;
}

export interface TouchedPromise {
  promise: LinkedPromiseData;
  /** The bet entry's when there is one, else the strongest. */
  relevance: Relevance;
}

const STRENGTH: Record<Relevance, number> = { full: 2, partial: 1, contradicts: 0 };

const lawKey = (sfs: string) => `sfs-${sfs.replace(':', '-')}`;

/** How many decisions handle each proposal and list each law, by the index's keys. */
export function countHandlers(
  decisions: readonly Pick<Decision, 'proposals' | 'laws'>[],
): Map<string, number> {
  const handlers = new Map<string, number>();
  for (const d of decisions) {
    for (const key of [...d.proposals.map((p) => p.dok_id), ...d.laws.map((l) => lawKey(l.sfs))]) {
      handlers.set(key, (handlers.get(key) ?? 0) + 1);
    }
  }
  return handlers;
}

/** Prop. 20xx/yy:1, which every committee handles a part of. */
const isBudgetBill = (designation: string) => designation.endsWith(':1');

/**
 * The proposals whose promise links say something about this decision. A proposal's evidence
 * describes the bill, so it counts only when the decision adopts (after a no, or a part yes, its
 * direction does not carry over) and when no other decision handles a part of the same bill.
 */
function telling(d: Decision, handlers: ReadonlyMap<string, number>): Decision['proposals'] {
  if (d.outcome !== 'adopted') return [];
  return d.proposals.filter((p) => handlers.get(p.dok_id) === 1 && !isBudgetBill(p.designation));
}

/**
 * The keys of the documents whose promise links count for a decision. A law that several decisions
 * list carries contents from several bills, so a link to it says nothing about any one of them.
 */
export function documentKeys(
  d: Decision,
  handlers: ReadonlyMap<string, number>,
): [string, Link['kind']][] {
  // A chamber vote has no betänkande: its document is the protocol, cited as `vote`.
  if (d.chamber_vote) return [[d.dok_id, 'vote']];
  return [
    [d.dok_id, 'bet'],
    ...telling(d, handlers).map((p): [string, Link['kind']] => [p.dok_id, 'prop']),
    ...d.laws
      .map((l) => lawKey(l.sfs))
      .filter((key) => handlers.get(key) === 1)
      .map((key): [string, Link['kind']] => [key, 'sfs']),
  ];
}

/**
 * The promises that cite the betänkande, a law only it lists or a proposal that says something about
 * it (`telling`), split on whether any of those entries says the document works against the promise.
 * Full links come first.
 */
export function touchedPromises(
  d: Decision,
  index: PromiseIndex,
  handlers: ReadonlyMap<string, number>,
): { same: TouchedPromise[]; against: TouchedPromise[] } {
  const byId = new Map<string, Link[]>();
  for (const [key, kind] of documentKeys(d, handlers)) {
    for (const link of index.get(key) ?? []) {
      if (link.kind !== kind) continue;
      let list = byId.get(link.promise.id);
      if (!list) byId.set(link.promise.id, (list = []));
      list.push(link);
    }
  }
  const same: TouchedPromise[] = [];
  const against: TouchedPromise[] = [];
  for (const links of byId.values()) {
    const bet = links.find((l) => l.kind === 'bet' || l.kind === 'vote');
    const strongest = [...links].sort((a, b) => STRENGTH[b.relevance] - STRENGTH[a.relevance])[0]!;
    const entry = { promise: links[0]!.promise, relevance: (bet ?? strongest).relevance };
    (links.some((l) => l.relevance === 'contradicts') ? against : same).push(entry);
  }
  const order = (a: TouchedPromise, b: TouchedPromise) =>
    STRENGTH[b.relevance] - STRENGTH[a.relevance] ||
    a.promise.parties.join().localeCompare(b.promise.parties.join(), 'sv') ||
    a.promise.id.localeCompare(b.promise.id);
  return { same: same.sort(order), against: against.sort(order) };
}

/** How a party's members vote: the single largest of yes, no, abstain, else undefined. */
export function partyStance(row: VoteRow | undefined): VoteValue | undefined {
  if (!row) return undefined;
  const [yes, no, abstain, absent] = row;
  const top = Math.max(yes, no, abstain);
  if (top === 0) return absent > 0 ? 'absent' : undefined;
  if ([yes, no, abstain].filter((n) => n === top).length > 1) return undefined;
  return yes === top ? 'yes' : no === top ? 'no' : 'abstain';
}

/**
 * How a listed promise's own parties vote, where that says something: on every promise the decision
 * works against, and elsewhere when one of them does not vote yes. Nothing without a vote on the
 * decision itself.
 */
export function ownVotes(
  promiseParties: readonly Party[],
  vote: DecisionVote | undefined,
  against: boolean,
): { party: Party; stance: VoteValue }[] {
  if (vote?.about !== 'decision') return [];
  const list = promiseParties.flatMap((party) => {
    const stance = partyStance(vote.parties[party]);
    return stance ? [{ party, stance }] : [];
  });
  return against || list.some((v) => v.stance !== 'yes') ? list : [];
}

export interface PartyRef {
  party: Party;
  role: Role | undefined;
}

/**
 * The parties in the order they are listed: government, support, opposition, each as the term
 * record has them; parties without a role (pending) last, in the canonical order.
 */
export function orderedParties(term: Pick<Term, 'roles'> | undefined): PartyRef[] {
  const rank: Record<Role, number> = { government: 0, support: 1, opposition: 2 };
  const listed = Object.keys(term?.roles ?? {}) as Party[];
  const all = [...listed, ...PARTIES.filter((p) => !listed.includes(p))];
  return all
    .map((party) => ({ party, role: term ? partyRole(term, party) : undefined }))
    .sort((a, b) => (a.role ? rank[a.role] : 3) - (b.role ? rank[b.role] : 3));
}

/** The parties on each side of a vote; a party split evenly is on none. */
export function voteSides(
  rows: Partial<Record<Party, VoteRow>>,
  parties: readonly PartyRef[],
): { value: VoteValue; parties: PartyRef[] }[] {
  return (['yes', 'no', 'abstain'] as const).flatMap((value) => {
    const on = parties.filter((p) => partyStance(rows[p.party]) === value);
    return on.length > 0 ? [{ value, parties: on }] : [];
  });
}

/** `voteSides` as `VoteSummary` takes it: the parties on yes, no and abstain. */
export function sideParties(
  rows: Partial<Record<Party, VoteRow>>,
  parties: readonly PartyRef[],
): Party[][] {
  const sides = voteSides(rows, parties);
  return (['yes', 'no', 'abstain'] as const).map(
    (value) => sides.find((s) => s.value === value)?.parties.map((p) => p.party) ?? [],
  );
}

/** The role of each party that has one, for the chips. */
export function roleRecord(parties: readonly PartyRef[]): Partial<Record<Party, Role>> {
  return Object.fromEntries(parties.flatMap((p) => (p.role ? [[p.party, p.role]] : [])));
}

export function mainPoint(d: Decision): DecisionPoint | undefined {
  return d.points.find((p) => p.punkt === d.main_point);
}

/** Every other point the chamber voted on, with or without a tally. */
export function otherVotedPoints(d: Decision): DecisionPoint[] {
  return d.points.filter((p) => p.punkt !== d.main_point && p.method === 'vote');
}

/** The följdmotioner and how many other motions the committee handles. */
export function splitMotions(d: Decision) {
  const followUps = d.motions.filter((m) => m.follow_up);
  const parties = [...new Set(followUps.flatMap((m) => (m.party ? [m.party] : [])))];
  return { followUps, parties, others: d.motions.length - followUps.length };
}

export function documentUrl(dokId: string): string {
  return `https://data.riksdagen.se/dokument/${encodeURIComponent(dokId)}.html`;
}

export const voteUrl = (voteId: string) =>
  `https://data.riksdagen.se/votering/${voteId.toUpperCase()}`;

export const lawUrl = (sfs: string) =>
  `https://svenskforfattningssamling.se/doc/${sfs.replace(':', '')}.html`;

export interface LawGroup {
  inForce: string | null;
  laws: Decision['laws'];
}

/** Laws by the day they start to apply, earliest first, unknown dates last. */
export function lawGroups(laws: Decision['laws']): LawGroup[] {
  const groups = new Map<string | null, Decision['laws']>();
  for (const law of laws) {
    let list = groups.get(law.in_force);
    if (!list) groups.set(law.in_force, (list = []));
    list.push(law);
  }
  return [...groups]
    .sort(([a], [b]) => (a ?? '9999').localeCompare(b ?? '9999'))
    .map(([inForce, list]) => ({ inForce, laws: list }));
}

/** "SFS 2024:535–556" for one unbroken run within a year, else each number. */
export function sfsRange(laws: Decision['laws']): string {
  const numbers = laws.map((l) => l.sfs.split(':').map(Number) as [number, number]);
  const [year, start] = numbers[0]!;
  const run = numbers.every(([y, n], i) => y === year && n === start + i);
  return run && laws.length > 2
    ? `SFS ${year}:${start}–${start + laws.length - 1}`
    : `SFS ${laws.map((l) => l.sfs).join(', ')}`;
}

/** Who puts the matter before the Riksdag, or undefined when the documents do not say. */
export function proposedBy(d: Decision): string | undefined {
  if (d.chamber_vote) {
    return d.chamber_vote.kind === 'prime_minister' ? 'Talmannen' : undefined;
  }
  const kinds = new Set(d.proposals.map((p) => p.kind));
  if (kinds.has('proposition') || kinds.has('skrivelse')) return 'Regeringen';
  if (kinds.size > 0) return 'Ett riksdagsorgan';
  const members = d.motions.length > 0;
  if (d.proposer === 'government') return 'Regeringen';
  if (d.proposer === 'committee') return members ? 'Utskottet och riksdagsledamöter' : 'Utskottet';
  return members ? 'Riksdagsledamöter' : undefined;
}

export function decisionType(d: Decision): string {
  if (d.chamber_vote) return 'Omröstning i kammaren';
  if (d.laws.length > 0) return 'Lag';
  const first = d.proposals[0]?.kind;
  if (first === 'proposition') return 'Proposition';
  if (first === 'skrivelse') return 'Skrivelse';
  if (first) return 'Redogörelse eller framställning';
  return d.motions.length > 0 ? 'Motioner' : 'Betänkande';
}
