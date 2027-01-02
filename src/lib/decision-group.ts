/**
 * Folds a promise's prop, bet and sfs evidence into one card per Riksdag decision, at build time.
 * A view only: verdict logic keeps reading `evidence`. Pure so it can be tested without Astro.
 */
import type { ResultTone } from '@/lib/decision-text';
import { MOTION_RESULT_TONES } from '@/lib/motion-filter';
import {
  countHandlers,
  documentKeys,
  documentUrl,
  lawUrl,
  mainPoint,
  ownVotes,
} from '@/lib/decision-page';
import { countWord, PROPOSAL_KIND_LABELS } from '@/lib/decision-text';
import {
  answerOf,
  answerSentences,
  byReport,
  commonAnswer,
  motionResult,
  groupYrkanden,
  motionHeading,
  type DecisionsByReport,
  type YrkandeGroup,
} from '@/lib/motion-page';
import type { TimelineStep } from '@/lib/promise-page';
import type { Decision, DecisionPoint } from '@/schema/decision';
import type { Motion } from '@/schema/motion';
import type { PARTIES, RiksdagEvidence, VoteValue } from '@/schema/promise';

type Party = (typeof PARTIES)[number];
type Relevance = RiksdagEvidence['relevance'];
type Kind = 'prop' | 'bet' | 'sfs' | 'vote';

const KIND_ORDER: Record<string, number> = { prop: 0, bet: 1, vote: 1, sfs: 2 };

export interface DecisionIndex {
  /** `<kind>:<dok_id>` to the one decision that document identifies. */
  byDocument: ReadonlyMap<string, Decision>;
  handlers: ReadonlyMap<string, number>;
  /** `<promise id>::<sfs dok_id>`: laws judged not to deliver that promise (`ruledOutPairs`). */
  ruledOut: ReadonlySet<string>;
  /** Decision id to its headline (`getDecisionHeadlines`). */
  headlines: ReadonlyMap<string, string>;
}

/**
 * The judge's `none` pairs (tools/invariant-judged-none.json), with the hand overrides
 * (tools/sfs-overrides.json) deciding over them both ways, as in the invariant check.
 */
export function ruledOutPairs(
  judgedNone: readonly string[],
  overrides: Readonly<Record<string, { label?: unknown }>>,
): Set<string> {
  const out = new Set(judgedNone);
  for (const [pair, o] of Object.entries(overrides)) {
    if (o.label === 'none') out.add(pair);
    else out.delete(pair);
  }
  return out;
}

/** The linking rule is the decision page's (`documentKeys`): a shared document identifies none. */
export function buildDecisionIndex(
  decisions: readonly Decision[],
  ruledOut: ReadonlySet<string> = new Set(),
  headlines: ReadonlyMap<string, string> = new Map(),
): DecisionIndex {
  const handlers = countHandlers(decisions);
  const byDocument = new Map<string, Decision>();
  for (const d of decisions) {
    for (const [dokId, kind] of documentKeys(d, handlers)) byDocument.set(`${kind}:${dokId}`, d);
  }
  return { byDocument, handlers, ruledOut, headlines };
}

export interface DecisionGroup {
  decision: Decision;
  /** prop, bet, sfs. */
  entries: RiksdagEvidence[];
}

export type GroupedEvidence =
  | { type: 'decision'; group: DecisionGroup }
  | { type: 'document'; evidence: RiksdagEvidence };

/** Each decision takes the place of its first entry; every entry ends up exactly once. */
export function groupEvidence(
  docs: readonly RiksdagEvidence[],
  index: DecisionIndex,
): GroupedEvidence[] {
  const groups = new Map<string, DecisionGroup>();
  const out: GroupedEvidence[] = [];
  for (const evidence of docs) {
    const decision = index.byDocument.get(`${evidence.kind}:${evidence.dok_id}`);
    if (!decision) {
      out.push({ type: 'document', evidence });
      continue;
    }
    let group = groups.get(decision.id);
    if (!group) {
      group = { decision, entries: [] };
      groups.set(decision.id, group);
      out.push({ type: 'decision', group });
    }
    group.entries.push(evidence);
  }
  for (const g of groups.values()) {
    g.entries.sort((a, b) => KIND_ORDER[a.kind]! - KIND_ORDER[b.kind]!);
  }
  return out;
}

export type GroupedStep = TimelineStep | { type: 'decision'; group: DecisionGroup };

const stepDate = (s: GroupedStep): string =>
  s.type === 'decision' ? s.group.decision.date : 'evidence' in s ? s.evidence.date : '';

/**
 * `buildTimelineSteps` with the decided documents folded. A card stands at the chamber's decision
 * date; the promise stays first and the missing stages last.
 */
export function groupSteps(steps: readonly TimelineStep[], index: DecisionIndex): GroupedStep[] {
  const docs = steps.flatMap((s) => (s.type === 'document' ? [s.evidence] : []));
  const grouped = new Map<RiksdagEvidence, GroupedEvidence>();
  for (const g of groupEvidence(docs, index)) {
    grouped.set(g.type === 'document' ? g.evidence : firstOf(g.group, docs), g);
  }
  const dated = steps
    .filter((s) => s.type !== 'promise' && s.type !== 'missing')
    .flatMap((s): GroupedStep[] => {
      if (s.type !== 'document') return [s];
      const g = grouped.get(s.evidence);
      if (!g) return [];
      return [g.type === 'decision' ? g : s];
    })
    .sort((a, b) => stepDate(a).localeCompare(stepDate(b)));
  return [
    ...steps.filter((s) => s.type === 'promise'),
    ...dated,
    ...steps.filter((s) => s.type === 'missing'),
  ];
}

const firstOf = (group: DecisionGroup, docs: readonly RiksdagEvidence[]) =>
  docs.find((d) => group.entries.includes(d))!;

export interface CardRelevance {
  /** The label on the card itself. */
  mark: Relevance;
  /** The documents differ, so each shows its own label. */
  mixed: boolean;
}

/** The entry that records how the chamber decided: the betänkande, or a chamber vote. */
const deciding = (e: RiksdagEvidence) => e.kind === 'bet' || e.kind === 'vote';

/**
 * One label when the documents agree. Otherwise `contradicts` on the bet entry (without one, on
 * every entry) marks the card, and each document carries its own label.
 */
export function cardRelevance(entries: readonly RiksdagEvidence[]): CardRelevance {
  if (entries.every((e) => e.relevance === entries[0]!.relevance)) {
    return { mark: entries[0]!.relevance, mixed: false };
  }
  const bet = entries.find(deciding);
  return { mark: bet?.relevance === 'contradicts' ? 'contradicts' : 'full', mixed: true };
}

/**
 * The point the card's tally and party lines are about: the one the bet evidence took its votes
 * from, else the point that decides the proposal.
 */
export function cardPoint(group: DecisionGroup): DecisionPoint | undefined {
  const punkt = group.entries.find(deciding)?.vote_point?.punkt;
  const own = group.decision.points.find((p) => String(p.punkt) === punkt);
  return own ?? mainPoint(group.decision);
}

/** One line per promise party with a recorded stance, on the card's point. */
export function cardVotes(
  group: DecisionGroup,
  parties: readonly Party[],
): { party: Party; stance: VoteValue }[] {
  const recorded = group.entries.find(deciding)?.votes;
  if (recorded) {
    return parties.flatMap((party) => {
      const stance = recorded[party];
      return stance ? [{ party, stance }] : [];
    });
  }
  // `against` lists every stance, also a yes.
  return ownVotes(parties, cardPoint(group)?.vote, true);
}

export interface TrailDocument {
  kind: Kind;
  dokId: string;
  label: string;
  url: string;
  /** The card's entry; a document of the decision that is not in the card has none. */
  entry: RiksdagEvidence | undefined;
  /** Whether the promise cites the document. */
  linked: boolean;
}

/** A decision with more laws than this lists only those the promise cites; the rest are on it. */
const MAX_OTHER_LAWS = 3;

const PROPOSAL_PREFIX = {
  proposition: 'Prop.',
  skrivelse: 'Skr.',
  redogorelse: 'Redog.',
  framstallning: 'Framst.',
} as const;

export interface TrailPromise {
  id: string;
  /**
   * Documents the promise, or the page, cites outside the card: a linked agreement timeline leaves
   * out the ones shown above, which must not read as unlinked.
   */
  cited?: readonly { kind: string; dok_id?: string }[];
}

/**
 * prop, bet, SFS: the promise's entries and the other documents that identify the decision, without
 * the laws judged not to deliver the promise.
 */
export function documentTrail(
  group: DecisionGroup,
  index: DecisionIndex,
  promise: TrailPromise,
): TrailDocument[] {
  const d = group.decision;
  const elsewhere = new Set(promise.cited?.map((e) => `${e.kind}:${e.dok_id}`));
  const cited = new Map(group.entries.map((e) => [`${e.kind}:${e.dok_id}`, e]));
  const own = documentKeys(d, index.handlers).map(([dokId, kind]): TrailDocument => {
    const entry = cited.get(`${kind}:${dokId}`);
    if (entry) {
      return { kind, dokId, label: entry.designation, url: entry.url, entry, linked: true };
    }
    const other = { kind, dokId, entry, linked: elsewhere.has(`${kind}:${dokId}`) };
    if (kind === 'vote') {
      return { ...other, label: `Prot. ${d.chamber_vote!.protocol}`, url: documentUrl(dokId) };
    }
    if (kind === 'bet') {
      return { ...other, label: `Bet. ${d.rm}:${d.beteckning}`, url: documentUrl(dokId) };
    }
    if (kind === 'prop') {
      const p = d.proposals.find((x) => x.dok_id === dokId)!;
      const label = `${PROPOSAL_PREFIX[p.kind]} ${p.designation}`;
      return { ...other, label, url: documentUrl(dokId) };
    }
    const sfs = d.laws.find((l) => `sfs-${l.sfs.replace(':', '-')}` === dokId)!.sfs;
    return { ...other, label: `SFS ${sfs}`, url: lawUrl(sfs) };
  });
  // A law the promise does not cite is listed only where one proposal identifies what the decision
  // is about: a budget betänkande's laws say nothing to the promise.
  const identified = own.some((t) => t.kind === 'prop');
  const uncited = (t: TrailDocument) => t.kind === 'sfs' && !t.linked;
  const shown = own.filter((t) => !uncited(t) || !index.ruledOut.has(`${promise.id}::${t.dokId}`));
  const otherLaws = shown.filter(uncited).length;
  return shown
    .filter((t) => !uncited(t) || (identified && otherLaws <= MAX_OTHER_LAWS))
    .sort((a, b) => KIND_ORDER[a.kind]! - KIND_ORDER[b.kind]!);
}

/** What a trail item says about its relation to the promise; nothing on a full or unmixed entry. */
export function trailMark(
  t: TrailDocument,
  mixed: boolean,
): 'unlinked' | 'partial' | 'contradicts' | undefined {
  if (!t.linked) return 'unlinked';
  const relevance = t.entry?.relevance;
  return mixed && relevance !== 'full' ? relevance : undefined;
}

/** A trail document as a label and a value: "Proposition" and "2025/26:301". */
export function trailParts(t: TrailDocument, d: Decision): { term: string; value: string } {
  if (t.kind === 'sfs') return { term: 'Lag', value: t.label };
  if (t.kind === 'vote') return { term: 'Protokoll', value: t.label.replace(/^Prot\.\s*/, '') };
  const value = t.label.replace(/^(Prop|Bet|Skr|Redog|Framst)\.\s*/, '');
  if (t.kind === 'bet') return { term: 'Betänkande', value };
  const kind = d.proposals.find((p) => p.dok_id === t.dokId)?.kind ?? 'proposition';
  return { term: PROPOSAL_KIND_LABELS[kind], value };
}

export interface MotionIndex {
  /** A motion's dok_id to the motion, for those that have a page. */
  byDocument: ReadonlyMap<string, Motion>;
  reports: DecisionsByReport;
}

export function buildMotionIndex(
  motions: readonly Motion[],
  decisions: readonly Decision[],
): MotionIndex {
  return {
    byDocument: new Map(motions.map((m) => [m.dok_id, m])),
    reports: byReport(decisions),
  };
}

export interface MotionCardData {
  motion: Motion;
  heading: ReturnType<typeof motionHeading>;
  /** Said above the badge when the answers differ: the badge is about the whole motion. */
  scope: string | undefined;
  /** The badge: what the Riksdag does with the yrkanden, one sentence without the full stop. */
  answer: string;
  /** The rest of the answer, on the yrkanden still open or without data. */
  rest: string | undefined;
  tone: ResultTone;
  /** How many yrkanden there are, when the answer does not say it. */
  countNote: string | undefined;
  /**
   * Only when every yrkande has the same answer and points, so the vote is about all of them: the
   * card never picks one yrkande of several.
   */
  votes: YrkandeGroup | undefined;
}

/** A `mot` entry as a card; undefined for other documents and for a motion without a page. */
export function motionCard(
  e: RiksdagEvidence,
  index: MotionIndex,
  today?: string,
): MotionCardData | undefined {
  const motion = e.kind === 'mot' ? index.byDocument.get(e.dok_id) : undefined;
  if (!motion) return undefined;
  const groups = groupYrkanden(motion, index.reports, today);
  const n = motion.yrkanden.length;
  const common = commonAnswer(motion, index.reports, today);
  // Only the sentences about one given answer for all name the count ("alla fem yrkanden").
  const uncounted = common === 'pending' || common === 'missing';
  const [answer, ...rest] = answerSentences(motion, index.reports, today);
  return {
    motion,
    heading: motionHeading(motion),
    scope: common === null ? `Hela motionen, ${countWord(n, true)} yrkanden` : undefined,
    answer: answer!,
    rest: rest.length > 0 ? `${rest.join('. ')}.` : undefined,
    tone: MOTION_RESULT_TONES[
      motionResult(
        n === 0
          ? [common!]
          : motion.yrkanden.map((y) => answerOf(y, index.reports, motion.term, today)),
      )
    ],
    countNote: n > 1 && uncounted ? `Motionen har ${countWord(n, true)} yrkanden.` : undefined,
    votes: groups.length === 1 && groups[0]!.votes.length > 0 ? groups[0] : undefined,
  };
}
