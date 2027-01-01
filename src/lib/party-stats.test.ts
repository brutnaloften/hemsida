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
  verdictSummaryText,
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
  const running = { ended: false, raised: 0 };
  const c = (o: Record<string, number>) =>
    ({ ...verdictCounts([]), ...o }) as ReturnType<typeof verdictCounts>;
  it('leads with the outcome and the expiry sentence when the term is complete', () => {
    const counts = c({ expired: 3 });
    expect(isTermComplete(counts)).toBe(true);
    expect(verdictSummaryText(3, counts, running)).toBe(
      'Alla 3 löften har gåtts igenom. För 3 löften tog mandatperioden slut utan att de fick en avgörande bedömning.',
    );
    expect(verdictAriaLabel(3, counts, false)).toBe('3 löften, alla genomgångna: 3 löpte ut');
  });
  it('lists outcomes in bar order for a complete term', () => {
    const counts = c({ fulfilled: 2, in_progress: 1, broken: 1, expired: 4 });
    expect(verdictSummaryText(8, counts, running)).toBe(
      'Alla 8 löften har gåtts igenom: 2 uppfyllda, 1 pågår, 1 brutet. För 4 löften tog mandatperioden slut utan att de fick en avgörande bedömning.',
    );
  });
  it('keeps the unjudged framing when unassessed promises remain', () => {
    const counts = c({ unassessed: 2 });
    expect(isTermComplete(counts)).toBe(false);
    expect(verdictSummaryText(2, counts, running)).toBe(
      'Inget av de 2 löftena har kommit upp i riksdagsarbetet ännu.',
    );
    expect(verdictSummaryText(2, counts, running)).not.toContain('gåtts igenom');
    expect(verdictAriaLabel(2, counts, false)).toBe('2 löften: 2 väntar');
  });
  it('does not say a promise with a linked document has not come up', () => {
    const raised = { ended: false, raised: 1 };
    expect(verdictSummaryText(2, c({ unassessed: 2 }), raised)).toBe(
      'Inget av de 2 löftena har bedömts ännu.',
    );
    expect(verdictSummaryText(1, c({ unassessed: 1 }), raised)).toBe(
      'Löftet har inte bedömts ännu.',
    );
  });
  it('speaks of an ended term in the past', () => {
    const ended = { ended: true, raised: 0 };
    expect(verdictSummaryText(2, c({ unassessed: 2 }), ended)).toBe(
      'Inget av de 2 löftena kom upp i riksdagsarbetet.',
    );
    expect(verdictSummaryText(1, c({ unassessed: 1 }), ended)).toBe(
      'Löftet kom inte upp i riksdagsarbetet.',
    );
    expect(verdictSummaryText(2, c({ unassessed: 2 }), { ended: true, raised: 1 })).toBe(
      'Inget av de 2 löftena har bedömts.',
    );
    expect(verdictSummaryText(3, c({ fulfilled: 2, unassessed: 1 }), ended)).toBe(
      'Läget för de 3 löftena: 2 uppfyllda. Av löftena har 1 inte bedömts.',
    );
    expect(verdictAriaLabel(2, c({ unassessed: 2 }), true)).toBe('2 löften: 2 inte bedömda');
  });
  it('writes partial progress and singular forms as full sentences', () => {
    expect(verdictSummaryText(5, c({ fulfilled: 2, unassessed: 2, expired: 1 }), running)).toBe(
      'Läget för de 5 löftena: 2 uppfyllda. För 1 löfte tog mandatperioden slut utan att det fick en avgörande bedömning. Av löftena väntar 2 fortfarande.',
    );
    expect(verdictSummaryText(1, c({ fulfilled: 1 }), running)).toBe(
      'Löftet har gåtts igenom: 1 uppfyllt.',
    );
    expect(verdictSummaryText(1, c({ unassessed: 1 }), running)).toBe(
      'Löftet har inte kommit upp i riksdagsarbetet ännu.',
    );
    expect(verdictSummaryText(3, c({ expired: 1, unassessed: 2 }), running)).toBe(
      'Det finns 3 löften. För 1 löfte tog mandatperioden slut utan att det fick en avgörande bedömning. Av löftena väntar 2 fortfarande.',
    );
  });
  it('mentions not assessable promises in summary and aria label', () => {
    const counts = c({ fulfilled: 1, not_assessable: 2 });
    expect(verdictAriaLabel(3, counts, false)).toBe(
      '3 löften, alla genomgångna: 1 uppfyllt, 2 ej bedömbara',
    );
    expect(verdictSummaryText(3, counts, running)).toBe(
      'Alla 3 löften har gåtts igenom: 1 uppfyllt, 2 ej bedömbara.',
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
