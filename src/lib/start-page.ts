/**
 * View model for the Start page: key numbers, roles, agreements and party cards for one term.
 *
 * Pure functions over the term record, the sources and the term's promises, so the three
 * scenarios (an agreement, none, a differently named one) can be tested without Astro. Nothing
 * here names an agreement or a party role; it all comes from the data passed in.
 */
import type { AgreementOutcome, Evidence, PromiseRecord } from '@/schema/promise';
import { AGREEMENT_OUTCOMES, agreementName, ROLES, verdictLabel } from '@/schema/promise';
import type { Term } from '@/schema/term';
import {
  agreementOutcomeCounts,
  agreementPointStats,
  BAR_ORDER,
  raisedCount,
  expiredSplit,
  verdictCounts,
} from '@/lib/party-stats';
import { isTermEnded, sortTerms, termParties, type TermInfo } from '@/lib/terms';
import { isAgreement, isRiksdag } from '@/lib/timeline';
import { manifestoOnly, OUTCOME_WORDS } from '@/lib/manifesto';
import { newestFirst, type DecisionRowData } from '@/lib/decision-filter';

type Role = (typeof ROLES)[number];

export interface SourceInfo {
  id: string;
  title: string;
  shortTitle?: string | undefined;
  kind: string;
  parties: readonly string[];
  date: string;
}

export type StartPromise = Pick<PromiseRecord, 'source' | 'parties' | 'verdict' | 'evidence'>;

export const ROLE_GROUP_LABELS: Record<Role, string> = {
  government: 'Regering',
  support: 'Stödparti',
  opposition: 'Opposition',
};

export interface AgreementInfo {
  id: string;
  name: string;
  date: string;
  /** Number of points: promises whose own source is the agreement. */
  points: number;
  parties: readonly string[];
}

export interface PartyCardData {
  party: string;
  /** Undefined while the term's roles are pending. */
  role: Role | undefined;
  /** The party's manifesto promises ("vallöften"). */
  promises: number;
  raised: number;
  /** The party's manifesto promises per verdict value (every value present). */
  verdicts: ReturnType<typeof verdictCounts>;
  /** Per agreement the party stands behind: its points in the agreement and how many have come up in the Riksdag. */
  agreementPoints: { agreement: AgreementInfo; points: number; raised: number }[];
  /** Per agreement the party stands behind: its manifesto promises split by outcome. */
  agreementSplits: {
    agreement: AgreementInfo;
    counts: Record<AgreementOutcome, number>;
    total: number;
  }[];
}

export interface StartModel {
  /** Hero numbers count every promise in the term: manifesto, agreement points and pledges. */
  keyNumbers: {
    promises: number;
    parties: number;
    raised: number;
    riksdagDocuments: number;
    verdicts: ReturnType<typeof verdictCounts>;
    /** The `expired` promises by whether Riksdag documents are linked to them. */
    expired: ReturnType<typeof expiredSplit>;
  };
  /** True from the election until the government is formed: no roles, no government sections. */
  rolesPending: boolean;
  roleGroups: { role: Role; label: string; parties: string[] }[];
  agreements: AgreementInfo[];
  /** `role` is undefined for the single group of a pending term. */
  cardGroups: { role: Role | undefined; label: string; cards: PartyCardData[] }[];
}

/** A label and its figure in a party card's grid. */
export interface CountRow {
  label: string;
  n: number;
}

/** One row per verdict a party's promises have, in the bar's order; zero counts are left out. */
export function verdictRows(counts: ReturnType<typeof verdictCounts>, ended: boolean): CountRow[] {
  return BAR_ORDER.filter((v) => counts[v] > 0).map((v) => ({
    label: verdictLabel(v, ended),
    n: counts[v],
  }));
}

/** One row per agreement outcome, with the Partier table's words; zero counts are left out. */
export function agreementRows(counts: Record<AgreementOutcome, number>): CountRow[] {
  return AGREEMENT_OUTCOMES.filter((o) => counts[o] > 0).map((o) => {
    const word = OUTCOME_WORDS[o];
    return { label: word.charAt(0).toUpperCase() + word.slice(1), n: counts[o] };
  });
}

/** "14 oktober 2022" from an ISO date. */
export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('sv-SE', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
}

/** Election year of a term id: its first year ("2022-2026" -> "2022"). */
export function electionYear(termId: string): string {
  return termId.split('-')[0] ?? termId;
}

/** The latest finished term before `termId` that has promises, for the link to its results. */
export function previousEndedTerm(termId: string, terms: readonly TermInfo[]): string | undefined {
  return sortTerms(terms)
    .filter((t) => t.id.localeCompare(termId) < 0 && t.promiseCount > 0 && isTermEnded(t, terms))
    .at(-1)?.id;
}

export function buildStartModel(
  term: Pick<Term, 'roles' | 'agreements'> & { rolesPending?: boolean | undefined },
  sources: readonly SourceInfo[],
  promises: readonly StartPromise[],
): StartModel {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const agreements: AgreementInfo[] = term.agreements.map((id) => {
    const s = byId.get(id);
    if (!s) throw new Error(`Term lists agreement "${id}" but no such source exists`);
    return {
      id,
      name: agreementName(s),
      date: s.date,
      points: promises.filter((p) => p.source.id === id).length,
      parties: s.parties,
    };
  });
  // Party counts are manifesto promises only (as on the Partier table); the hero counts all.
  const own = manifestoOnly(promises, sources);

  const riksdagDocs = new Set<string>();
  for (const p of promises) {
    for (const e of p.evidence) {
      if (isRiksdag(e)) riksdagDocs.add(`${e.kind}:${e.designation}`);
    }
  }

  const rolesPending = term.rolesPending ?? false;
  const partiesInTerm = termParties({ rolesPending, ...term }, promises);
  const card = ({ party, role }: { party: string; role: Role | undefined }): PartyCardData => {
    const mine = own.filter((p) => (p.parties as readonly string[]).includes(party));
    return {
      party,
      role,
      promises: mine.length,
      raised: raisedCount(mine),
      verdicts: verdictCounts(mine),
      agreementPoints: agreements
        .filter((a) => a.parties.includes(party))
        .map((agreement) => ({
          agreement,
          ...agreementPointStats(promises, agreement.id, party),
        })),
      agreementSplits: agreements
        .filter((a) => a.parties.includes(party))
        .map((agreement) => {
          const forAgreement = mine.map((p) => ({
            evidence: p.evidence.filter(
              (e: Evidence) => isAgreement(e) && e.source === agreement.id,
            ),
          }));
          return { agreement, ...agreementOutcomeCounts(forAgreement) };
        }),
    };
  };
  // A pending term has no roles: one unlabelled group, and no government sections.
  const cardGroups: StartModel['cardGroups'] = rolesPending
    ? [{ role: undefined, label: 'Partier', cards: partiesInTerm.map(card) }]
    : ROLES.map((role) => ({
        role,
        label: ROLE_GROUP_LABELS[role],
        cards: partiesInTerm.filter((p) => p.role === role).map(card),
      }));
  const shownGroups = cardGroups.filter((g) => g.cards.length > 0);

  return {
    keyNumbers: {
      promises: promises.length,
      parties: partiesInTerm.length,
      raised: raisedCount(promises),
      verdicts: verdictCounts(promises),
      expired: expiredSplit(promises),
      riksdagDocuments: riksdagDocs.size,
    },
    rolesPending,
    roleGroups: rolesPending
      ? []
      : shownGroups.map((g) => ({
          role: g.role as Role,
          label: g.label,
          parties: g.cards.map((c) => c.party),
        })),
    agreements,
    cardGroups: shownGroups,
  };
}

/** How many decisions the start page shows. */
export const START_DECISIONS = 5;

/** A budget decision on a single expenditure area; they arrive by the dozen on one or two days. */
const BUDGET_AREA = /^Utgiftsområde \d/;

/**
 * The latest decisions that have a recorded vote or touch a promise, newest first. Single budget
 * areas are left out; the decision on the budget frame stays. Within one day, the decisions that
 * touch the most promises, then those with the most votes, come first.
 */
export function latestDecisions(rows: readonly DecisionRowData[]): DecisionRowData[] {
  return rows
    .filter((r) => (r.votes > 0 || r.promises > 0) && !BUDGET_AREA.test(r.title))
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        b.promises - a.promises ||
        b.votes - a.votes ||
        newestFirst(a, b),
    )
    .slice(0, START_DECISIONS);
}
