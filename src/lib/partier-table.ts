import { verdictLabel, type AgreementOutcome, type Evidence, type Source } from '@/schema/promise';
import type { Term } from '@/schema/term';
import {
  agreementOutcomeCounts,
  agreementPointStats,
  raisedCount,
  outcomeBreakdownText,
  promisesForParty,
  verdictCounts,
  type PartyPromise,
} from '@/lib/party-stats';
import { manifestoOnly } from '@/lib/manifesto';
import { termParties, type Role } from '@/lib/terms';

const ROLE_ORDER: Role[] = ['government', 'support', 'opposition'];

type TablePromise = PartyPromise & {
  source: { id: string };
  evidence: readonly Evidence[];
};

export interface AgreementCell {
  agreementId: string;
  /** False for parties outside the agreement: show "Står inte bakom överenskommelsen". */
  stands: boolean;
  counts: Record<AgreementOutcome, number>;
  total: number;
  /** The agreement's own points that list the party, and how many of them have come up in the Riksdag. */
  points: number;
  pointsRaised: number;
}

export interface PartierRow {
  party: string;
  /** Undefined while the term's roles are pending. */
  role: Role | undefined;
  promiseCount: number;
  raised: number;
  verdicts: ReturnType<typeof verdictCounts>;
  agreements: AgreementCell[];
}

/**
 * One row per party in the term record (parties without manifesto promises get promiseCount 0), grouped government, support, opposition and
 * in the term record's party order within a group. Roles come from the term record only.
 * Agreements are the term's `agreements` that resolve to a source; unknown ids are skipped.
 */
export function buildPartierRows(
  term: Pick<Term, 'roles' | 'agreements'> & { rolesPending?: boolean | undefined },
  promises: readonly TablePromise[],
  sources: readonly Pick<Source, 'id' | 'parties' | 'kind'>[],
): PartierRow[] {
  const agreements = term.agreements
    .map((id) => sources.find((s) => s.id === id))
    .filter((s): s is NonNullable<typeof s> => s !== undefined);
  const rows: PartierRow[] = [];
  for (const { party, role } of termParties({ rolesPending: false, ...term }, promises)) {
    // Only manifesto promises count: agreement points and mid-term pledges are not "vallöften".
    const own = promisesForParty(manifestoOnly(promises, sources), party);
    rows.push({
      party,
      role,
      promiseCount: own.length,
      raised: raisedCount(own),
      verdicts: verdictCounts(own),
      agreements: agreements.map((a) => ({
        agreementId: a.id,
        stands: (a.parties as readonly string[]).includes(party),
        ...(() => {
          const s = agreementPointStats(promises, a.id, party);
          return { points: s.points, pointsRaised: s.raised };
        })(),
        ...agreementOutcomeCounts(
          own.map((p) => ({
            evidence: p.evidence.filter((e) => e.kind !== 'agreement' || e.source === a.id),
          })),
        ),
      })),
    });
  }
  // Array.prototype.sort is stable, so the term record's order holds within a role.
  return rows.sort((a, b) => rank(a.role) - rank(b.role));
}

const rank = (r: Role | undefined) => (r ? ROLE_ORDER.indexOf(r) : ROLE_ORDER.length);

/** Roles present in the rows, in display order, for the filter chips. */
export function rolesPresent(rows: readonly PartierRow[]): Role[] {
  return ROLE_ORDER.filter((r) => rows.some((row) => row.role === r));
}

/** Status text for the Partier table: the same outcome phrases and order as the bar and the Start cards. */
export function partyStatusText(
  row: Pick<PartierRow, 'promiseCount' | 'verdicts'>,
  ended: boolean,
): string {
  if (row.promiseCount === 0) return 'Inga löften insamlade';
  return outcomeBreakdownText(row.verdicts, ended) || verdictLabel('unassessed', ended);
}
