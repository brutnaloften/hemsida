import { describe, expect, it } from 'vitest';
import {
  buildPartyFacit,
  buildTermFacit,
  facitCardRows,
  facitCsv,
  facitImagePath,
  outcomeGroups,
  shareOf,
  shareText,
  type FacitPromise,
  type FacitSource,
  type FacitTerm,
} from '@/lib/facit';
import { expiredSplit, verdictCounts } from '@/lib/party-stats';
import type { TermInfo } from '@/lib/terms';

const sources: FacitSource[] = [
  { id: 'mani', title: 'Manifest', kind: 'manifesto', parties: ['M'] },
  { id: 'pakt', title: 'Regeringspakten', kind: 'agreement', parties: ['M', 'L'] },
  { id: 'tal', title: 'Ett tal', kind: 'speech', parties: ['M'] },
];

type Value = FacitPromise['verdict']['value'];
const p = (
  value: Value,
  over: { source?: string; parties?: string[]; area?: string; date?: string } = {},
) =>
  ({
    source: { id: over.source ?? 'mani' },
    parties: over.parties ?? ['M'],
    area: over.area ?? 'Energi',
    verdict: { value, date: over.date ?? '2026-10-01' },
    evidence: [],
  }) as unknown as FacitPromise;

const term: FacitTerm = {
  id: '2022-2026',
  roles: { M: 'government', L: 'government', S: 'opposition' },
  agreements: ['pakt'],
};
const info = (id: string, rolesPending = false): TermInfo => ({
  id,
  promiseCount: 1,
  rolesPending,
});
const endedTerms = [info('2022-2026'), info('2026-2030')];

describe('buildPartyFacit', () => {
  const promises = [
    p('fulfilled'),
    p('expired', { area: 'Skola och utbildning', date: '2026-12-01' }),
    p('unassessed', { area: 'Skola och utbildning' }),
    p('fulfilled', { source: 'pakt', parties: ['M', 'L'] }),
    p('in_progress', { source: 'tal' }),
  ];
  const f = buildPartyFacit(term, endedTerms, 'M', sources, promises);

  it('counts manifesto promises only, with agreement points and pledges apart', () => {
    expect(f.total).toBe(3);
    expect(f.counts.fulfilled).toBe(1);
    expect(f.agreements).toMatchObject([{ name: 'Regeringspakten', points: 1 }]);
    expect(f.otherPledges).toBe(1);
  });

  it('sorts areas by size and takes the latest verdict date', () => {
    expect(f.areas.map((a) => a.area)).toEqual(['Skola och utbildning', 'Energi']);
    expect(f.maxAreaTotal).toBe(2);
    expect(f.dataDate).toBe('2026-12-01');
  });

  it('is ended only once a later term has a government', () => {
    expect(f.ended).toBe(true);
    const pending = [info('2022-2026'), info('2026-2030', true)];
    expect(buildPartyFacit(term, pending, 'M', sources, promises).ended).toBe(false);
  });

  it('handles no promises, no agreement and pending roles', () => {
    const empty = buildPartyFacit(
      { ...term, agreements: [], rolesPending: true },
      endedTerms,
      'S',
      sources,
      promises,
    );
    expect(empty).toMatchObject({ total: 0, role: undefined, agreements: [], maxAreaTotal: 0 });
    expect(shareText(empty)).toContain('Vi har inte samlat in några vallöften');
  });
});

describe('buildTermFacit', () => {
  it('groups parties by role in term record order', () => {
    const t = buildTermFacit(term, endedTerms, sources, [p('fulfilled')]);
    expect(t.groups.map((g) => [g.label, g.parties.map((x) => x.party)])).toEqual([
      ['Regering', ['M', 'L']],
      ['Opposition', ['S']],
    ]);
    expect(t.agreements).toEqual([]);
  });
});

describe('facitCsv', () => {
  it('writes one row per party in page order with every verdict column', () => {
    const csv = facitCsv(
      buildTermFacit(term, endedTerms, sources, [
        p('fulfilled'),
        p('expired', { date: '2026-12-01' }),
        p('broken', { parties: ['S'] }),
      ]),
    );
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      'term,party,role,total,unassessed,no_evidence,in_progress,fulfilled,partially_fulfilled,unfulfilled,abandoned,broken,not_assessable,expired,expired_with_documents,expired_without_documents,data_date,expired_contrary_documents_only',
    );
    expect(lines.slice(1, 4).map((l) => l.split(',').slice(0, 4).join(','))).toEqual([
      '2022-2026,M,government,2',
      '2022-2026,L,government,0',
      '2022-2026,S,opposition,1',
    ]);
    expect(lines[1]).toMatch(/,2026-12-01,0$/);
    expect(lines.at(-1)).toBe('');
  });

  it('leaves the role empty while roles are pending', () => {
    const csv = facitCsv(
      buildTermFacit({ ...term, rolesPending: true }, endedTerms, sources, [p('fulfilled')]),
    );
    expect(csv.split('\r\n')[1]).toMatch(/^2022-2026,M,,1,/);
  });
});

describe('facit share image', () => {
  it('has a path only when the party has promises', () => {
    expect(facitImagePath({ party: 'KD', term: '2022-2026', total: 3 })).toBe(
      'og/facit/2022-2026/kd.png',
    );
    expect(facitImagePath({ party: 'KD', term: '2022-2026', total: 0 })).toBeUndefined();
  });

  it('flattens the outcome rows in page order', () => {
    const f = buildPartyFacit(term, endedTerms, 'M', sources, [p('fulfilled'), p('expired')]);
    expect(facitCardRows(f).map((r) => `${r.verdict}:${r.n}`)).toEqual([
      'fulfilled:1',
      'partially_fulfilled:0',
      'in_progress:0',
      'expired:1',
      'broken:0',
      'not_assessable:0',
    ]);
  });
});

describe('outcomeGroups', () => {
  const rows = (counts: Value[], ended: boolean) => {
    const list = counts.map((v) => p(v));
    return outcomeGroups(verdictCounts(list), expiredSplit(list), ended).flatMap((g) =>
      g.rows.map((r) => r.verdict),
    );
  };

  it('always shows broken, shows expired when ended and the rest only when present', () => {
    const base = ['fulfilled', 'partially_fulfilled', 'in_progress'];
    expect(rows([], false)).toEqual([...base, 'broken', 'not_assessable']);
    expect(rows(['unassessed'], true)).toEqual([
      ...base,
      'expired',
      'broken',
      'not_assessable',
      'unassessed',
    ]);
  });

  it('does not claim a proposal for an in_progress promise on an ended term', () => {
    const list = [p('in_progress')];
    const groups = outcomeGroups(verdictCounts(list), expiredSplit(list), true);
    const row = groups.flatMap((g) => g.rows).find((r) => r.verdict === 'in_progress');
    expect(row?.explanation).toMatch(/^Arbete hade påbörjats/);
    expect(row?.explanation).not.toContain('förslag');
  });

  it('splits expired into with and without documents', () => {
    const list = [p('expired')];
    const groups = outcomeGroups(verdictCounts(list), expiredSplit(list), true);
    const row = groups.flatMap((g) => g.rows).find((r) => r.verdict === 'expired');
    expect(row?.sub?.map((s) => s.n)).toEqual([0, 1]);
  });

  it('lists documents that only work against the promise as their own part', () => {
    const against = { kind: 'bet', relevance: 'contradicts' };
    const list = [{ ...p('expired'), evidence: [against] } as unknown as FacitPromise];
    const groups = outcomeGroups(verdictCounts(list), expiredSplit(list), true);
    const row = groups.flatMap((g) => g.rows).find((r) => r.verdict === 'expired');
    expect(row?.sub?.map((s) => s.n)).toEqual([0, 1, 0]);
  });

  it('does not say an unassessed promise with a document has not come up', () => {
    const list = [p('unassessed')];
    const text = (raised: number) =>
      outcomeGroups(verdictCounts(list), expiredSplit(list), false, raised)
        .flatMap((g) => g.rows)
        .find((r) => r.verdict === 'unassessed')?.explanation;
    expect(text(0)).toBe('Löftet har inte kommit upp i riksdagsarbetet ännu.');
    expect(text(1)).toBe('Löftet har inte bedömts ännu.');
  });
});

describe('shares and share text', () => {
  it('hides shares under 20 promises', () => {
    expect(shareOf(1, 19)).toBeUndefined();
    expect(shareOf(15, 256)).toBe('6 %');
  });

  it('states the AI caveat, and that an ongoing term is not final', () => {
    const counts = verdictCounts([p('fulfilled')]);
    const base = { party: 'M', term: '2022-2026', total: 1, counts, dataDate: '2026-12-21' };
    expect(shareText({ ...base, ended: true })).toBe(
      'Moderaterna hade 1 vallöfte under mandatperioden 2022-2026: 1 uppfyllt. Bedömningarna är gjorda av en AI-modell eller efter fasta regler och inte granskade av en människa. Källa: Brutna Löften, 21 december 2026.',
    );
    expect(shareText({ ...base, ended: false })).toContain(
      'Siffrorna ändras när nya dokument kommer in.',
    );
  });
});
