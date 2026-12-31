/**
 * View model for the party page: the party's manifesto promises ("vallöften"), mid-term pledges
 * outside a manifesto ("Övriga utfästelser") and, per agreement the term lists and the party
 * stands behind, how the manifesto promises fared in it. Pure functions over the term record, the
 * sources and the term's promises; nothing here names an agreement or a party role.
 */
import { AREAS } from '@/schema/areas';
import { AGREEMENT_OUTCOMES, VERDICTS, agreementName } from '@/schema/promise';
import type { AgreementOutcome, Evidence, PromiseRecord } from '@/schema/promise';
import type { Term } from '@/schema/term';
import { hasAgreementPoints } from '@/lib/agreement-page';
import { parseFilters } from '@/lib/lofter-filter';
import { agreementOutcomeCounts, agreementPointStats } from '@/lib/party-stats';
import { manifestoOnly } from '@/lib/manifesto';
import { isAgreement } from '@/lib/timeline';

export interface PartySource {
  id: string;
  title: string;
  shortTitle?: string | undefined;
  kind: string;
  parties: readonly string[];
  date: string;
  url: string;
  archive: string;
  urlDeadAsOf?: string | undefined;
}

export type PartyPagePromise = Pick<PromiseRecord, 'source' | 'parties' | 'verdict' | 'evidence'>;

export interface PartyAgreement {
  source: PartySource;
  name: string;
  counts: Record<AgreementOutcome, number>;
  /** Manifesto promises with an entry for this agreement. */
  total: number;
  /** The agreement's own points that list the party, and how many have come up in the Riksdag. */
  points: number;
  pointsRaised: number;
  /**
   * True once any term promise (any party) has this agreement as its source, i.e. the
   * `[term]/overenskommelse/[agreement]` page will actually be built (see
   * `termAgreementPaths`/`hasAgreementPoints`). Link to the agreement page only when this is
   * true, since Astro never generates the route otherwise.
   */
  pageExists: boolean;
}

export interface PartyPageModel<T extends PartyPagePromise> {
  /** The party's own manifesto promises. */
  manifesto: T[];
  /** Mid-term pledges: the party's promises that are neither manifesto nor agreement points. */
  other: T[];
  /** The party's manifesto source(s) in the term, for the header link. */
  manifestoSources: PartySource[];
  /** Agreements of the term that the party stands behind (empty when none). */
  agreements: PartyAgreement[];
}

/** Latest outcome for one agreement source, if the promise has an entry for it. */
export function agreementEntry(
  evidence: readonly Evidence[],
  agreementId: string,
): AgreementOutcome | undefined {
  const entries = evidence.filter(isAgreement).filter((e) => e.source === agreementId);
  if (entries.length === 0) return undefined;
  return entries.reduce((a, b) => (b.date > a.date ? b : a)).outcome;
}

export function buildPartyModel<T extends PartyPagePromise>(
  term: Pick<Term, 'agreements'>,
  party: string,
  sources: readonly PartySource[],
  promises: readonly T[],
): PartyPageModel<T> {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const agreementIds = new Set(term.agreements);
  const mine = promises.filter((p) => (p.parties as readonly string[]).includes(party));
  // Agreement points live on the agreement, not on the party page.
  const own = mine.filter((p) => !agreementIds.has(p.source.id));
  const manifesto = manifestoOnly(own, sources);
  const manifestoSet = new Set(manifesto);
  const other = own.filter((p) => !manifestoSet.has(p));

  const agreements = term.agreements.flatMap((id): PartyAgreement[] => {
    const source = byId.get(id);
    // Unknown ids are skipped, as on the Partier table.
    if (!source || !source.parties.includes(party)) return [];
    const forAgreement = manifesto.map((p) => ({
      evidence: p.evidence.filter((e) => isAgreement(e) && e.source === id),
    }));
    const pts = agreementPointStats(mine, id, party);
    return [
      {
        source,
        name: agreementName(source),
        ...agreementOutcomeCounts(forAgreement),
        points: pts.points,
        pointsRaised: pts.raised,
        pageExists: hasAgreementPoints(id, promises),
      },
    ];
  });

  const manifestoSources = [...new Set(manifesto.map((p) => p.source.id))]
    .map((id) => byId.get(id))
    .filter((s): s is PartySource => s !== undefined);

  return { manifesto, other, manifestoSources, agreements };
}

export interface PartyRow {
  id: string;
  title: string;
  area: string;
  verdict: PromiseRecord['verdict']['value'];
  /** A model set the verdict (see aiTagKind); left out otherwise. */
  aiTag?: true;
  /** Page in the source document. */
  page?: number;
  /** Outcome in the (first) agreement the party stands behind. */
  outcome?: AgreementOutcome;
  /** Mid-term pledge ("Övriga utfästelser"); left out when false to keep the island props small. */
  other?: true;
}

/**
 * The party list island gets its rows as one string, one line per row and tab-separated fields:
 * Astro's prop serialisation repeats every key and quotes every value, about 200 kB of HTML on the
 * largest party page. Enumerations are sent as indices; both ends come from the same build.
 */
export function encodePartyRows(rows: readonly PartyRow[]): string {
  const clean = (s: string) => s.replace(/[\t\r\n]+/g, ' ');
  return rows
    .map((r) =>
      [
        r.id,
        clean(r.title),
        clean(r.area),
        VERDICTS.indexOf(r.verdict),
        r.page ?? '',
        r.outcome ? AGREEMENT_OUTCOMES.indexOf(r.outcome) : '',
        r.aiTag ? 1 : '',
        r.other ? 1 : '',
      ]
        .join('\t')
        .replace(/\t+$/, ''),
    )
    .join('\n');
}

export function decodePartyRows(encoded: string): PartyRow[] {
  if (encoded === '') return [];
  return encoded.split('\n').map((line) => {
    const [id, title, area, verdict, page, outcome, aiTag, other] = line.split('\t');
    return {
      id: id!,
      title: title!,
      area: area!,
      verdict: VERDICTS[Number(verdict)]!,
      ...(aiTag && { aiTag: true as const }),
      ...(page && { page: Number(page) }),
      ...(outcome && { outcome: AGREEMENT_OUTCOMES[Number(outcome)]! }),
      ...(other && { other: true as const }),
    };
  });
}

/** Kind of a row: a manifesto promise ("vallöfte") or a mid-term pledge ("övrig utfästelse"). */
export const PARTY_KINDS = ['vallofte', 'ovrigt'] as const;
export type PartyKind = (typeof PARTY_KINDS)[number];

export const rowKind = (r: Pick<PartyRow, 'other'>): PartyKind => (r.other ? 'ovrigt' : 'vallofte');

export interface PartyFilter {
  q: string;
  verdicts: readonly PartyRow['verdict'][];
  outcomes: readonly AgreementOutcome[];
  area: string;
  kinds: readonly PartyKind[];
}

export const EMPTY_PARTY_FILTER: PartyFilter = {
  q: '',
  verdicts: [],
  outcomes: [],
  area: '',
  kinds: [],
};

export function filterPartyRows(rows: readonly PartyRow[], f: PartyFilter): PartyRow[] {
  const q = f.q.trim().toLocaleLowerCase('sv');
  return rows.filter(
    (r) =>
      (q === '' || r.title.toLocaleLowerCase('sv').includes(q)) &&
      (f.verdicts.length === 0 || f.verdicts.includes(r.verdict)) &&
      (f.outcomes.length === 0 || (r.outcome !== undefined && f.outcomes.includes(r.outcome))) &&
      (f.area === '' || r.area === f.area) &&
      (f.kinds.length === 0 || f.kinds.includes(rowKind(r))),
  );
}

export function hasActivePartyFilter(f: PartyFilter): boolean {
  return (
    f.q.trim() !== '' ||
    f.area !== '' ||
    f.verdicts.length > 0 ||
    f.outcomes.length > 0 ||
    f.kinds.length > 0
  );
}

/**
 * Party list state in the URL query string. `q`, `bedomning`, `omrade` and `overenskommelse` are
 * parsed as on the Löften page (`parseFilters`); `typ` (repeatable) is the row kind and `sortera`
 * the order. Unknown or invalid values are ignored so stale links still work.
 */
export function parsePartyQuery(search: string): { filter: PartyFilter; sort: PartySort } {
  const f = parseFilters(search);
  const p = new URLSearchParams(search);
  const kinds = p.getAll('typ');
  return {
    filter: {
      q: f.q,
      verdicts: f.verdicts,
      outcomes: f.outcomes,
      area: f.area,
      kinds: PARTY_KINDS.filter((k) => kinds.includes(k)),
    },
    sort: p.get('sortera') === 'bedomning' ? 'bedomning' : 'titel',
  };
}

/** Serialise to a query string (with leading `?`, or empty for the default view). */
export function serializePartyQuery(f: PartyFilter, sort: PartySort = 'titel'): string {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.area) p.set('omrade', f.area);
  for (const v of f.verdicts) p.append('bedomning', v);
  for (const v of f.outcomes) p.append('overenskommelse', v);
  for (const v of f.kinds) p.append('typ', v);
  if (sort !== 'titel') p.set('sortera', sort);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** True when the party has both manifesto promises and mid-term pledges, so the kind filter shows. */
export function hasBothKinds(rows: readonly Pick<PartyRow, 'other'>[]): boolean {
  return rows.some((r) => r.other) && rows.some((r) => !r.other);
}

/**
 * The filter limited to values the sidebar offers for these rows. A value it does not offer (a
 * verdict, outcome or area without promises, an outcome when no agreement applies, a kind when the
 * party has only one) would narrow the list behind an option the reader cannot untick.
 */
export function offeredFilter(
  f: PartyFilter,
  rows: readonly PartyRow[],
  areas: readonly string[],
  hasAgreement: boolean,
): PartyFilter {
  return {
    ...f,
    verdicts: f.verdicts.filter((v) => rows.some((r) => r.verdict === v)),
    outcomes: hasAgreement ? f.outcomes.filter((o) => rows.some((r) => r.outcome === o)) : [],
    area: areas.includes(f.area) ? f.area : '',
    kinds: hasBothKinds(rows) ? f.kinds : [],
  };
}

/** Id of the list section on the party page, the target of links into a filtered list. */
export const PARTY_LIST_ANCHOR = 'loften';

/**
 * Link from the report card into the party page's list of manifesto promises, filtered to one
 * verdict or one area. `manifestoOnly` adds the kind filter, so the list shows exactly the counted
 * promises; it is only needed when the party has mid-term pledges, which the report card leaves out.
 */
export function partyListHref(
  partyPage: string,
  filter: { verdict?: PartyRow['verdict']; area?: string },
  manifestoOnly: boolean,
): string {
  const qs = serializePartyQuery({
    ...EMPTY_PARTY_FILTER,
    verdicts: filter.verdict ? [filter.verdict] : [],
    area: filter.area ?? '',
    kinds: manifestoOnly ? ['vallofte'] : [],
  });
  return `${partyPage}${qs}#${PARTY_LIST_ANCHOR}`;
}

/**
 * Number of rows per sidebar option. Each filter group counts the rows that match every other
 * filter but not its own selection, so a count says what ticking that option would show.
 */
export function partyFacetCounts(rows: readonly PartyRow[], f: PartyFilter) {
  const kind = Object.fromEntries(PARTY_KINDS.map((k) => [k, 0])) as Record<PartyKind, number>;
  const verdict = Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<
    PartyRow['verdict'],
    number
  >;
  const outcome = Object.fromEntries(AGREEMENT_OUTCOMES.map((o) => [o, 0])) as Record<
    AgreementOutcome,
    number
  >;
  for (const r of filterPartyRows(rows, { ...f, verdicts: [] })) verdict[r.verdict]++;
  for (const r of filterPartyRows(rows, { ...f, outcomes: [] })) {
    if (r.outcome) outcome[r.outcome]++;
  }
  for (const r of filterPartyRows(rows, { ...f, kinds: [] })) kind[rowKind(r)]++;
  return { verdict, outcome, kind };
}

/** Order of the rows within each group. */
export type PartySort = 'titel' | 'bedomning';

export interface RowGroup {
  /** Area name, or null for the "Övriga utfästelser" group. */
  area: string | null;
  rows: PartyRow[];
}

/**
 * Groups in AREAS order; mid-term pledges form a last group. Rows are sorted by title, or by
 * assessment with title order among equals.
 */
export function groupRows(rows: readonly PartyRow[], sort: PartySort = 'titel'): RowGroup[] {
  const sorted = [...rows].sort((a, b) => a.title.localeCompare(b.title, 'sv'));
  if (sort === 'bedomning') {
    sorted.sort((a, b) => VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict));
  }
  const groups: RowGroup[] = AREAS.map((area) => ({
    area: area as string | null,
    rows: sorted.filter((r) => !r.other && r.area === area),
  }));
  groups.push({ area: null, rows: sorted.filter((r) => r.other) });
  return groups.filter((g) => g.rows.length > 0);
}

/**
 * Whole groups until at least `limit` rows are included, so that no area is split between
 * two "Visa fler" steps.
 */
export function limitGroups(groups: readonly RowGroup[], limit: number): RowGroup[] {
  const out: RowGroup[] = [];
  let count = 0;
  for (const g of groups) {
    if (count >= limit) break;
    out.push(g);
    count += g.rows.length;
  }
  return out;
}
