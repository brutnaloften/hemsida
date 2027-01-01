import { describe, expect, it } from 'vitest';
import type { AgreementOutcome, Evidence } from '@/schema/promise';
import {
  agreementOutcomeCounts,
  raisedCount,
  expiredSplit,
  isTermComplete,
  outcomeBreakdownText,
  verdictBarSegments,
  promisesForParty,
  verdictAriaLabel,
  verdictCounts,
  type PartyPromise,
} from '@/lib/party-stats';

const p = (
  id: string,
  parties: string[],
  value: PartyPromise['verdict']['value'] = 'unassessed',
  area = 'Skatter',
): PartyPromise => ({ id, title: id, area, parties, verdict: { value } });

const all = [
  p('a', ['M', 'KD', 'L', 'SD']),
  p('b', ['L'], 'fulfilled', 'Skola'),
  p('c', ['L'], 'broken', 'Skola'),
  p('d', ['L'], 'not_assessable'),
  p('e', ['L'], 'expired'),
];

describe('party-stats', () => {
  it('counts joint promises for every party', () => {
    expect(promisesForParty(all, 'L')).toHaveLength(5);
    expect(promisesForParty(all, 'SD')).toHaveLength(1);
    expect(promisesForParty(all, 'S')).toHaveLength(0);
  });

  it('counts every verdict, including zeros', () => {
    const c = verdictCounts(all);
    expect(c.unassessed).toBe(1);
    expect(c.fulfilled).toBe(1);
    expect(c.broken).toBe(1);
    expect(c.in_progress).toBe(0);
    expect(c.not_assessable).toBe(1);
    expect(c.expired).toBe(1);
    expect(raisedCount(all)).toBe(2);
    const doc = { kind: 'prop', relevance: 'partial' } as never;
    expect(raisedCount([{ verdict: { value: 'expired' }, evidence: [doc] }])).toBe(1);
    expect(raisedCount([{ verdict: { value: 'expired' }, evidence: [] }])).toBe(0);
    const against = { kind: 'bet', relevance: 'contradicts' } as never;
    expect(raisedCount([{ verdict: { value: 'expired' }, evidence: [against] }])).toBe(1);
    expect(raisedCount([{ verdict: { value: 'unassessed' }, evidence: [doc] }])).toBe(1);
    expect(raisedCount([{ verdict: { value: 'unassessed' }, evidence: [] }])).toBe(0);
    expect(raisedCount([{ verdict: { value: 'not_assessable' }, evidence: [doc] }])).toBe(0);
  });
});

describe('agreementOutcomeCounts', () => {
  const ag = (outcome: AgreementOutcome, date = '2022-11-14') =>
    ({
      kind: 'agreement',
      source: 'tidoavtalet',
      date,
      promises: outcome === 'not_addressed' ? [] : ['x'],
      outcome,
      note: null,
    }) as Evidence;

  it('counts every outcome, zero when absent', () => {
    const { counts, total } = agreementOutcomeCounts([
      { evidence: [ag('included')] },
      { evidence: [ag('included')] },
      { evidence: [ag('not_addressed')] },
    ]);
    expect(counts).toEqual({
      included: 2,
      weakened: 0,
      strengthened: 0,
      contradicted: 0,
      not_addressed: 1,
    });
    expect(total).toBe(3);
  });

  it('skips promises without agreement evidence', () => {
    const { counts, total } = agreementOutcomeCounts([{ evidence: [] }]);
    expect(total).toBe(0);
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);
  });

  it('counts a promise once, under its latest agreement entry', () => {
    const { counts, total } = agreementOutcomeCounts([
      { evidence: [ag('included', '2022-01-01'), ag('weakened', '2023-01-01')] },
    ]);
    expect(counts.weakened).toBe(1);
    expect(counts.included).toBe(0);
    expect(total).toBe(1);
  });
});

describe('verdict count texts', () => {
  const c = (o: Record<string, number>) =>
    ({ ...verdictCounts([]), ...o }) as ReturnType<typeof verdictCounts>;
  it('says in the aria label when every promise has been gone through', () => {
    const counts = c({ expired: 3 });
    expect(isTermComplete(counts)).toBe(true);
    expect(verdictAriaLabel(3, counts, false)).toBe('3 löften, alla genomgångna: 3 löpte ut');
  });
  it('keeps the unjudged framing when unassessed promises remain', () => {
    const counts = c({ unassessed: 2 });
    expect(isTermComplete(counts)).toBe(false);
    expect(verdictAriaLabel(2, counts, false)).toBe('2 löften: 2 väntar');
    expect(verdictAriaLabel(2, counts, true)).toBe('2 löften: 2 inte bedömda');
  });
  it('names not assessable promises in the aria label', () => {
    expect(verdictAriaLabel(3, c({ fulfilled: 1, not_assessable: 2 }), false)).toBe(
      '3 löften, alla genomgångna: 1 uppfyllt, 2 ej bedömbara',
    );
  });
  it('uses singular and thousands separators', () => {
    expect(outcomeBreakdownText(c({ fulfilled: 1, broken: 1, expired: 1 }), false)).toBe(
      '1 uppfyllt, 1 brutet, 1 löpte ut',
    );
    expect(outcomeBreakdownText(c({ expired: 1234 }), false)).toBe(
      `${(1234).toLocaleString('sv-SE')} löpte ut`,
    );
  });
  it('an empty set is not complete', () => {
    expect(isTermComplete(c({}))).toBe(false);
  });
  it('leaves zero-count segments out of the bar', () => {
    expect(verdictBarSegments(c({ expired: 2, fulfilled: 1 }))).toEqual([
      { verdict: 'fulfilled', n: 1 },
      { verdict: 'expired', n: 2 },
    ]);
  });
});

describe('expiredSplit', () => {
  const doc = (kind: string, relevance = 'match') => ({ kind, relevance }) as unknown as Evidence;
  const q = (value: PartyPromise['verdict']['value'], evidence: Evidence[]) => ({
    verdict: { value },
    evidence,
  });

  it('counts only expired promises, by linked Riksdag documents', () => {
    expect(
      expiredSplit([
        q('expired', [doc('prop')]),
        q('expired', [doc('agreement'), doc('bet', 'partial')]),
        q('expired', []),
        q('expired', [doc('agreement'), doc('statistic'), doc('budget')]),
        q('expired', [doc('bet', 'contradicts')]),
        q('fulfilled', [doc('sfs')]),
        q('in_progress', []),
      ]),
    ).toEqual({ withDocuments: 2, onlyAgainst: 1, withoutDocuments: 2 });
  });
});
