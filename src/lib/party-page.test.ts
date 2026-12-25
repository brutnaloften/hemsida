import { describe, expect, it } from 'vitest';
import {
  buildPartyModel,
  filterPartyRows,
  groupRows,
  limitGroups,
  partyFacetCounts,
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
) => ({ id, title: id, area, href: id, verdict, other }) as PartyRow;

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
    const f = { q: '', verdicts: ['broken' as const], outcomes: [], area: '' };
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
      q: '',
      verdicts: ['broken'],
      outcomes: [],
      area: 'Energi',
    });
    // The verdict selection does not narrow the verdict counts, the area does.
    expect(counts.verdict.unassessed).toBe(3);
    expect(counts.verdict.broken).toBe(0);
  });
});
