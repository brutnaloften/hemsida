/**
 * View models for the term report card ("Facit"), `docs/design/term-report-card.md`. Counts are
 * the party's manifesto promises; agreement points are a separate block. No ranking: parties keep
 * the term record's role order, and shares exist only for one party's own total.
 */
import { AREAS } from '@/schema/areas';
import { VERDICTS as VERDICT_VALUES, agreementName } from '@/schema/promise';
import type { PromiseRecord, VERDICTS } from '@/schema/promise';
import type { Term } from '@/schema/term';
import { manifestoOnly } from '@/lib/manifesto';
import { expiredSplit, outcomeBreakdownText, raisedCount, verdictCounts } from '@/lib/party-stats';
import { ROLE_GROUP_LABELS, formatDate } from '@/lib/start-page';
import { partyName, VERDICT_DESCRIPTIONS } from '@/lib/promise-labels';
import { isTermEnded, partyRole, termParties, type Role, type TermInfo } from '@/lib/terms';

type VerdictValue = (typeof VERDICTS)[number];
type Counts = Record<VerdictValue, number>;
type ExpiredSplit = ReturnType<typeof expiredSplit>;

/** Smallest total for which shares are shown. */
export const MIN_SHARE_TOTAL = 20;

export type FacitPromise = Pick<
  PromiseRecord,
  'source' | 'parties' | 'area' | 'verdict' | 'evidence'
>;

export interface FacitSource {
  id: string;
  title: string;
  shortTitle?: string | undefined;
  parties: readonly string[];
  kind: string;
}

export type FacitTerm = Pick<Term, 'roles' | 'agreements'> & {
  id: string;
  rolesPending?: boolean | undefined;
};

export interface AgreementSummary {
  id: string;
  name: string;
  /** Parties of the agreement source. */
  parties: readonly string[];
  points: number;
  counts: Counts;
  expired: ExpiredSplit;
  /** `unassessed` points with a linked Riksdag document. */
  unassessedRaised: number;
}

export interface PartyFacit {
  party: string;
  term: string;
  /** Undefined while the term's roles are pending. */
  role: Role | undefined;
  ended: boolean;
  total: number;
  counts: Counts;
  expired: ExpiredSplit;
  /** `unassessed` promises with a linked Riksdag document. */
  unassessedRaised: number;
  areas: { area: string; total: number; counts: Counts }[];
  maxAreaTotal: number;
  /** Agreements the party stands behind with points of its own. */
  agreements: AgreementSummary[];
  /** Mid-term pledges, not counted. */
  otherPledges: number;
  /** Latest verdict date among the counted promises; empty without any. */
  dataDate: string;
}

export interface TermFacit {
  ended: boolean;
  groups: { role: Role | undefined; label: string; parties: PartyFacit[] }[];
  agreements: AgreementSummary[];
}

const unassessedRaised = (promises: readonly FacitPromise[]): number =>
  raisedCount(promises.filter((p) => p.verdict.value === 'unassessed'));

function agreementSummaries(
  term: Pick<Term, 'agreements'>,
  sources: readonly FacitSource[],
  promises: readonly FacitPromise[],
  party?: string,
): AgreementSummary[] {
  return term.agreements.flatMap((id) => {
    const source = sources.find((s) => s.id === id);
    if (!source || (party && !source.parties.includes(party))) return [];
    const points = promises.filter(
      (p) => p.source.id === id && (!party || (p.parties as readonly string[]).includes(party)),
    );
    if (points.length === 0) return [];
    return [
      {
        id,
        name: agreementName(source),
        parties: source.parties,
        points: points.length,
        counts: verdictCounts(points),
        expired: expiredSplit(points),
        unassessedRaised: unassessedRaised(points),
      },
    ];
  });
}

export function buildPartyFacit(
  term: FacitTerm,
  terms: readonly TermInfo[],
  party: string,
  sources: readonly FacitSource[],
  promises: readonly FacitPromise[],
): PartyFacit {
  const mine = promises.filter((p) => (p.parties as readonly string[]).includes(party));
  const own = manifestoOnly(mine, sources);
  const areas = AREAS.map((area) => {
    const inArea = own.filter((p) => p.area === area);
    return { area: area as string, total: inArea.length, counts: verdictCounts(inArea) };
  })
    .filter((a) => a.total > 0)
    // Stable sort: ties keep the AREAS order.
    .sort((a, b) => b.total - a.total);
  const manifesto = new Set(own);
  return {
    party,
    term: term.id,
    role: term.rolesPending ? undefined : partyRole(term, party),
    ended: isTermEnded(term, terms),
    total: own.length,
    counts: verdictCounts(own),
    expired: expiredSplit(own),
    unassessedRaised: unassessedRaised(own),
    areas,
    maxAreaTotal: areas[0]?.total ?? 0,
    agreements: agreementSummaries(term, sources, promises, party),
    otherPledges: mine.filter((p) => !manifesto.has(p) && !term.agreements.includes(p.source.id))
      .length,
    dataDate: own.reduce((max, p) => (p.verdict.date > max ? p.verdict.date : max), ''),
  };
}

export function buildTermFacit(
  term: FacitTerm,
  terms: readonly TermInfo[],
  sources: readonly FacitSource[],
  promises: readonly FacitPromise[],
): TermFacit {
  const parties = termParties({ ...term, rolesPending: term.rolesPending ?? false }, promises).map(
    ({ party }) => buildPartyFacit(term, terms, party, sources, promises),
  );
  const groups: TermFacit['groups'] = term.rolesPending
    ? [{ role: undefined, label: 'Partier', parties }]
    : (['government', 'support', 'opposition'] as const).map((role) => ({
        role,
        label: ROLE_GROUP_LABELS[role],
        parties: parties.filter((p) => p.role === role),
      }));
  return {
    ended: isTermEnded(term, terms),
    groups: groups.filter((g) => g.parties.length > 0),
    agreements: agreementSummaries(term, sources, promises),
  };
}

/** "6 %" of the party total, or undefined under `MIN_SHARE_TOTAL`. */
export function shareOf(n: number, total: number): string | undefined {
  return total >= MIN_SHARE_TOTAL ? `${Math.round((n / total) * 100)} %` : undefined;
}

export interface OutcomeRow {
  verdict: VerdictValue;
  n: number;
  explanation?: string;
  sub?: { label: string; n: number }[];
  subNote?: string;
}

export interface OutcomeGroup {
  heading: string;
  rows: OutcomeRow[];
}

/** The verdicts in the report card's five groups; a group without rows is left out. */
export function outcomeGroups(
  counts: Counts,
  expired: ExpiredSplit,
  ended: boolean,
  unassessedRaised = 0,
): OutcomeGroup[] {
  const row = (verdict: VerdictValue, extra: Omit<OutcomeRow, 'verdict' | 'n'> = {}) => ({
    verdict,
    n: counts[verdict],
    ...extra,
  });
  const whenAny = (verdict: VerdictValue, extra?: Omit<OutcomeRow, 'verdict' | 'n'>) =>
    counts[verdict] > 0 ? [row(verdict, extra)] : [];
  const expiredRow = row('expired', {
    explanation: 'Mandatperioden tog slut utan att löftet fick en avgörande bedömning.',
    sub: [
      {
        label: 'varav med riksdagsdokument som talar för löftet, men utan beslutad lag',
        n: expired.withDocuments,
      },
      ...(expired.onlyAgainst > 0
        ? [
            {
              label: 'varav med riksdagsdokument som bara motverkar löftet',
              n: expired.onlyAgainst,
            },
          ]
        : []),
      { label: 'varav utan kopplade riksdagsdokument', n: expired.withoutDocuments },
    ],
    subNote:
      'Vissa löften gäller sådant som inte syns i riksdagens dokument, till exempel regeringsbeslut eller uppdrag till myndigheter.',
  });
  const groups: OutcomeGroup[] = [
    { heading: 'Genomfört', rows: [row('fulfilled'), row('partially_fulfilled')] },
    {
      heading: 'Inte avgjort',
      rows: [
        row('in_progress', {
          explanation: ended
            ? 'Arbete hade påbörjats, till exempel en utredning eller en proposition, men ingen beslutad lag fanns när mandatperioden tog slut.'
            : 'Arbete pågår, till exempel en utredning eller en proposition, men ingen beslutad lag finns ännu.',
        }),
        ...(ended || counts.expired > 0 ? [expiredRow] : []),
      ],
    },
    {
      heading: 'Inte hållet',
      rows: [
        row('broken', {
          explanation:
            'Ett löfte räknas som brutet bara när det finns belägg för att partiet gjorde tvärtemot löftet eller röstade emot det. Att något inte blev av räknas inte som brutet.',
        }),
        ...whenAny('unfulfilled'),
        ...whenAny('abandoned'),
      ],
    },
    {
      heading: 'Går inte att bedöma',
      rows: [
        row('not_assessable', {
          explanation: 'Löftet är för vagt formulerat för att kunna bedömas mot dokument.',
        }),
      ],
    },
    {
      heading: 'Återstår',
      rows: [
        ...whenAny('unassessed', {
          explanation:
            ended || unassessedRaised > 0
              ? 'Löftet har inte bedömts ännu.'
              : VERDICT_DESCRIPTIONS.unassessed,
        }),
        ...whenAny('no_evidence'),
      ],
    },
  ];
  return groups.filter((g) => g.rows.length > 0);
}

/** The citable sentence, also the page's description. */
export function shareText(
  f: Pick<PartyFacit, 'party' | 'term' | 'ended' | 'total' | 'counts' | 'dataDate'>,
): string {
  const name = partyName(f.party);
  if (f.total === 0)
    return `Vi har inte samlat in några vallöften från ${name} för mandatperioden ${f.term} ännu.`;
  const date = formatDate(f.dataDate);
  const count = `${f.total.toLocaleString('sv-SE')} ${f.total === 1 ? 'vallöfte' : 'vallöften'}`;
  const breakdown = outcomeBreakdownText(f.counts, f.ended);
  const rules = f.ended ? ' eller efter fasta regler' : '';
  const ai = `Bedömningarna är gjorda av en AI-modell${rules} och inte granskade av en människa.`;
  return f.ended
    ? `${name} hade ${count} under mandatperioden ${f.term}: ${breakdown}. ${ai} Källa: Brutna Löften, ${date}.`
    : `${name} har ${count} under mandatperioden ${f.term}. Läget den ${date}: ${breakdown}. Siffrorna ändras när nya dokument kommer in. ${ai} Källa: Brutna Löften.`;
}

const csvCell = (v: string | number): string => {
  const t = String(v);
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/**
 * The overview numbers as CSV (`/[term]/facit.csv`): one row per party in the page's order, the
 * same manifesto-only counts as the cards. Column names are the schema's own identifiers so the
 * file stays stable when the Swedish labels change. `role` is empty while roles are pending.
 */
export function facitCsv(model: TermFacit): string {
  const header = [
    'term',
    'party',
    'role',
    'total',
    ...VERDICT_VALUES,
    'expired_with_documents',
    'expired_without_documents',
    'data_date',
    'expired_contrary_documents_only',
  ];
  const rows = model.groups.flatMap((g) =>
    g.parties.map((f) => [
      f.term,
      f.party,
      f.role ?? '',
      f.total,
      ...VERDICT_VALUES.map((v) => f.counts[v]),
      f.expired.withDocuments,
      f.expired.withoutDocuments,
      f.dataDate,
      f.expired.onlyAgainst,
    ]),
  );
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Share image path of a party's report card, relative to the site root; none without promises. */
export function facitImagePath(
  f: Pick<PartyFacit, 'party' | 'term' | 'total'>,
): string | undefined {
  return f.total > 0 ? `og/facit/${f.term}/${f.party.toLowerCase()}.png` : undefined;
}

/** The report card's outcome rows flattened for the share image, in the page's order. */
export function facitCardRows(f: Pick<PartyFacit, 'counts' | 'expired' | 'ended'>) {
  return outcomeGroups(f.counts, f.expired, f.ended).flatMap((g) =>
    g.rows.map(({ verdict, n }) => ({ verdict, n })),
  );
}
