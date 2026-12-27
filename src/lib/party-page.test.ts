import { describe, expect, it } from 'vitest';
import {
  EMPTY_PARTY_FILTER,
  buildPartyModel,
  decodePartyRows,
  encodePartyRows,
  filterPartyRows,
  groupRows,
  hasActivePartyFilter,
  hasBothKinds,
  limitGroups,
  offeredFilter,
  parsePartyQuery,
  partyFacetCounts,
  partyListHref,
  serializePartyQuery,
  type PartyPagePromise,
  type PartyRow,
  type PartySource,
} from '@/lib/party-page';

const src = (id: string, kind: string, parties: string[], shortTitle?: string): PartySource => ({
  id,
  title: `Long ${id}`,
  shortTitle,
  kind,
  parties,
  date: '2022-10-14',
  url: 'https://example.com',
  archive: 'https://example.com/a',
});

const sources = [
  src('man-m', 'manifesto', ['M']),
  src('man-s', 'manifesto', ['S']),
  src('pledge', 'speech', ['M']),
  src('deal', 'government_agreement', ['M', 'KD'], 'Avtalet'),
];

const p = (source: string, parties: string[], outcome?: string): PartyPagePromise =>
  ({
    source: { id: source },
    parties,
    verdict: { value: 'unassessed' },
    evidence: outcome ? [{ kind: 'agreement', source: 'deal', outcome, date: '2022-10-14' }] : [],
  }) as unknown as PartyPagePromise;

const promises = [
  p('man-m', ['M'], 'included'),
  p('man-m', ['M'], 'not_addressed'),
  p('man-m', ['M']),
  p('pledge', ['M']),
  p('deal', ['M', 'KD']),
  p('man-s', ['S']),
];

describe('buildPartyModel', () => {
  it('counts manifesto promises only, with pledges and agreement points apart', () => {
    const m = buildPartyModel({ agreements: ['deal'] }, 'M', sources, promises);
    expect(m.manifesto).toHaveLength(3);
    expect(m.other).toHaveLength(1);
    expect(m.manifestoSources.map((s) => s.id)).toEqual(['man-m']);
    expect(m.agreements).toHaveLength(1);
    expect(m.agreements[0]?.name).toBe('Avtalet');
    expect(m.agreements[0]?.total).toBe(2);
    expect(m.agreements[0]?.pageExists).toBe(true);
  });

  it('marks the agreement page as not existing when no promise is sourced from it yet', () => {
    // An agreement the term lists and the party stands behind, but no promise (any party)
    // has it as its `source` yet -- e.g. right after adding the source, before extraction has
    // produced any candidate promises. The `[term]/overenskommelse/[agreement]` route is then
    // never generated (see termAgreementPaths/hasAgreementPoints), so the page should say so.
    const freshSources = [
      ...sources,
      src('fresh-deal', 'government_agreement', ['M'], 'Nytt avtal'),
    ];
    const m = buildPartyModel({ agreements: ['deal', 'fresh-deal'] }, 'M', freshSources, promises);
    expect(m.agreements.map((a) => a.name)).toEqual(['Avtalet', 'Nytt avtal']);
    expect(m.agreements[0]?.pageExists).toBe(true);
    expect(m.agreements[1]?.pageExists).toBe(false);
  });

  it('skips an agreement id that has no source', () => {
    const m = buildPartyModel({ agreements: ['missing', 'deal'] }, 'M', sources, promises);
    expect(m.agreements.map((a) => a.source.id)).toEqual(['deal']);
  });

  it('has no agreement when the party is not behind it', () => {
    expect(buildPartyModel({ agreements: ['deal'] }, 'S', sources, promises).agreements).toEqual(
      [],
    );
  });

  it('has no agreement when the term lists none', () => {
    const m = buildPartyModel({ agreements: [] }, 'M', sources, promises);
    expect(m.agreements).toEqual([]);
    // Without a listed agreement the agreement source is just another non-manifesto source.
    expect(m.other).toHaveLength(2);
  });
});

const row = (
  id: string,
  area: string,
  other = false,
  verdict: PartyRow['verdict'] = 'unassessed',
) => ({ id, title: id, area, verdict, ...(other && { other: true }) }) as PartyRow;

describe('rows', () => {
  const rows = [
    row('b', 'Energi'),
    row('a', 'Energi'),
    row('c', 'Kriminalpolitik', false, 'broken'),
    row('z', 'Energi', true),
  ];

  it('groups by area order with pledges last', () => {
    const g = groupRows(rows);
    expect(g.map((x) => x.area)).toEqual(['Kriminalpolitik', 'Energi', null]);
    expect(g[1]?.rows.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('filters', () => {
    const f = { ...EMPTY_PARTY_FILTER, verdicts: ['broken' as const] };
    expect(filterPartyRows(rows, f).map((r) => r.id)).toEqual(['c']);
    expect(filterPartyRows(rows, { ...f, verdicts: [], q: 'B' }).map((r) => r.id)).toEqual(['b']);
  });

  it('sorts by assessment within a group, then by title', () => {
    const mixed = [row('a', 'Energi', false, 'broken'), row('c', 'Energi'), row('b', 'Energi')];
    const ids = groupRows(mixed, 'bedomning')[0]?.rows.map((r) => r.id);
    expect(ids).toEqual(['b', 'c', 'a']);
  });

  it('adds whole groups up to the limit without splitting an area', () => {
    expect(limitGroups(groupRows(rows), 2).map((g) => g.rows.length)).toEqual([1, 2]);
    expect(limitGroups(groupRows(rows), 1).map((g) => g.rows.length)).toEqual([1]);
    expect(limitGroups(groupRows(rows), 10)).toEqual(groupRows(rows));
  });

  it('counts each filter group under the other filters', () => {
    const counts = partyFacetCounts(rows, {
      ...EMPTY_PARTY_FILTER,
      verdicts: ['broken'],
      area: 'Energi',
    });
    // The verdict selection does not narrow the verdict counts, the area does.
    expect(counts.verdict.unassessed).toBe(3);
    expect(counts.verdict.broken).toBe(0);
    // Kind counts ignore the kind selection but follow the other filters.
    const kinds = partyFacetCounts(rows, { ...EMPTY_PARTY_FILTER, kinds: ['ovrigt'] }).kind;
    expect(kinds).toEqual({ vallofte: 3, ovrigt: 1 });
  });

  it('filters by kind: manifesto promises or mid-term pledges', () => {
    const only = (kinds: ('vallofte' | 'ovrigt')[]) =>
      filterPartyRows(rows, { ...EMPTY_PARTY_FILTER, kinds }).map((r) => r.id);
    expect(only(['vallofte'])).toEqual(['b', 'a', 'c']);
    expect(only(['ovrigt'])).toEqual(['z']);
    expect(only(['vallofte', 'ovrigt'])).toHaveLength(4);
  });
});

describe('party list query string', () => {
  it('reads verdict, area, kind and sort, as the Löften page names them', () => {
    const q = parsePartyQuery(
      '?bedomning=expired&bedomning=broken&omrade=Energi&typ=vallofte&sortera=bedomning&q=%20skatt',
    );
    expect(q.filter.verdicts).toEqual(['broken', 'expired']);
    expect(q.filter.area).toBe('Energi');
    expect(q.filter.kinds).toEqual(['vallofte']);
    expect(q.filter.q).toBe(' skatt');
    expect(q.sort).toBe('bedomning');
    expect(hasActivePartyFilter(q.filter)).toBe(true);
  });

  it('ignores unknown values so stale links still work', () => {
    const q = parsePartyQuery('?bedomning=nope&omrade=Nowhere&typ=x&sortera=omrade&parti=M');
    expect(q.filter).toEqual(EMPTY_PARTY_FILTER);
    expect(q.sort).toBe('titel');
    expect(hasActivePartyFilter(q.filter)).toBe(false);
  });

  it('round-trips and leaves the default view without a query string', () => {
    expect(serializePartyQuery(EMPTY_PARTY_FILTER)).toBe('');
    const f = {
      ...EMPTY_PARTY_FILTER,
      q: 'skatt ',
      verdicts: ['expired' as const],
      area: 'Energi',
      kinds: ['vallofte' as const],
    };
    const qs = serializePartyQuery(f, 'bedomning');
    expect(parsePartyQuery(qs)).toEqual({ filter: { ...f, q: 'skatt' }, sort: 'bedomning' });
  });

  it('drops URL values the sidebar does not offer for these rows', () => {
    const rows = [
      { ...row('a', 'Energi', false, 'broken'), outcome: 'included' as const },
      row('b', 'Energi'),
    ];
    const f = {
      ...EMPTY_PARTY_FILTER,
      q: 'kärnkraft',
      verdicts: ['broken' as const, 'expired' as const],
      outcomes: ['included' as const, 'not_addressed' as const],
      area: 'Kriminalpolitik',
      kinds: ['vallofte' as const],
    };
    expect(hasBothKinds(rows)).toBe(false);
    expect(offeredFilter(f, rows, ['Energi'], true)).toEqual({
      ...EMPTY_PARTY_FILTER,
      q: 'kärnkraft',
      verdicts: ['broken'],
      outcomes: ['included'],
    });
    // Without an agreement no outcome is offered; with both kinds the kind stays.
    const both = [...rows, row('z', 'Energi', true)];
    expect(hasBothKinds(both)).toBe(true);
    const kept = offeredFilter({ ...f, area: 'Energi' }, both, ['Energi'], false);
    expect(kept.outcomes).toEqual([]);
    expect(kept.kinds).toEqual(['vallofte']);
    expect(kept.area).toBe('Energi');
  });

  it('links a report card count or area to the list section', () => {
    expect(partyListHref('/2022-2026/partier/m/', { verdict: 'expired' }, false)).toBe(
      '/2022-2026/partier/m/?bedomning=expired#loften',
    );
    expect(partyListHref('/2022-2026/partier/m/', { area: 'Ekonomi och skatter' }, true)).toBe(
      '/2022-2026/partier/m/?omrade=Ekonomi+och+skatter&typ=vallofte#loften',
    );
  });
});

describe('party rows island encoding', () => {
  it('round-trips rows with and without the optional fields', () => {
    const rows: PartyRow[] = [
      { id: 'a', title: 'A "citat" & <tecken>', area: 'Skola', verdict: 'unassessed' },
      {
        id: 'b',
        title: 'B',
        area: 'Vård',
        verdict: 'fulfilled',
        aiTag: true,
        page: 0,
        outcome: 'included',
        other: true,
      },
      { id: 'c', title: 'C', area: 'Skola', verdict: 'broken', other: true },
    ];
    expect(decodePartyRows(encodePartyRows(rows))).toStrictEqual(rows);
  });

  it('keeps a title with a tab or newline on its own row', () => {
    const rows: PartyRow[] = [{ id: 'a', title: 'A\n\tB', area: 'Skola', verdict: 'unassessed' }];
    expect(decodePartyRows(encodePartyRows(rows))[0]!.title).toBe('A B');
  });

  it('handles no rows', () => {
    expect(decodePartyRows(encodePartyRows([]))).toEqual([]);
  });
});
