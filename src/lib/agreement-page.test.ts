import { describe, expect, it } from 'vitest';
import {
  buildAgreementPage,
  hasAgreementPoints,
  outcomeSummaryText,
  pointSummaryText,
  type PageablePromise,
} from './agreement-page';

const agr = (outcome: string, promises: string[]) =>
  ({ kind: 'agreement', source: 'ex', date: '2022-10-14', promises, outcome, note: null }) as never;

function p(id: string, source: string, area: string, evidence: unknown[] = []): PageablePromise {
  return {
    id,
    title: id,
    area,
    parties: ['M'],
    source: { id: source },
    evidence: evidence as never,
  };
}

const data = [
  p('pt-b', 'ex', 'Energi'),
  p('pt-a', 'ex', 'Kriminalpolitik'),
  p('pt-c', 'ex', 'Kriminalpolitik'),
  p('m1', 'manifest', 'Kriminalpolitik', [agr('included', ['pt-a'])]),
  p('m2', 'manifest', 'Energi', [agr('not_addressed', [])]),
  p('m3', 'manifest', 'Energi'),
];

describe('buildAgreementPage', () => {
  const page = buildAgreementPage('ex', data);

  it('groups points by area in vocabulary order and keeps every point', () => {
    expect(page.points.map((g) => g.area)).toEqual(['Kriminalpolitik', 'Energi']);
    expect(page.points[0].items.map((i) => i.id)).toEqual(['pt-a', 'pt-c']);
    expect(page.pointCount).toBe(3);
  });

  it('maps matched manifesto promises onto points', () => {
    expect(page.points[0].items[0].matched.map((m) => [m.id, m.outcome])).toEqual([
      ['m1', 'included'],
    ]);
    expect(page.unmatchedCount).toBe(2);
  });

  it('lists not addressed promises and counts outcomes', () => {
    expect(page.notAddressed).toEqual([
      { area: 'Energi', items: [{ id: 'm2', title: 'm2', parties: ['M'] }] },
    ]);
    expect(page.outcomeCounts.included).toBe(1);
    expect(page.outcomeCounts.not_addressed).toBe(1);
  });
});

describe('hasAgreementPoints', () => {
  it('is true only for an agreement with points; a term without any has none', () => {
    expect(hasAgreementPoints('ex', data)).toBe(true);
    expect(hasAgreementPoints('other', data)).toBe(false);
    expect(hasAgreementPoints('ex', [])).toBe(false);
  });
});

describe('pointSummaryText', () => {
  it('writes the counts as full sentences', () => {
    expect(pointSummaryText(106, 30)).toBe(
      'Avtalet har 106 punkter. Av dem motsvarar 76 minst ett vallöfte. För de övriga 30 finns inget motsvarande vallöfte.',
    );
  });
  it('handles one remaining point, none and all', () => {
    expect(pointSummaryText(5, 1)).toBe(
      'Avtalet har 5 punkter. Av dem motsvarar 4 minst ett vallöfte. För den återstående punkten finns inget motsvarande vallöfte.',
    );
    expect(pointSummaryText(5, 0)).toBe(
      'Avtalet har 5 punkter. Alla motsvarar minst ett vallöfte.',
    );
    expect(pointSummaryText(5, 5)).toBe(
      'Avtalet har 5 punkter. Det finns inget vallöfte som motsvarar någon av dem.',
    );
  });
  it('uses the singular for a single point', () => {
    expect(pointSummaryText(1, 0)).toBe('Avtalet har 1 punkt. Den motsvarar minst ett vallöfte.');
    expect(pointSummaryText(1, 1)).toBe(
      'Avtalet har 1 punkt. Det finns inget vallöfte som motsvarar den.',
    );
    expect(pointSummaryText(0, 0)).toBe('Avtalet har 0 punkter.');
  });
  it('separates thousands with a space', () => {
    expect(pointSummaryText(1200, 200)).toContain('Av dem motsvarar 1\u00a0000');
  });
});

describe('outcomeSummaryText', () => {
  const zero = {
    included: 0,
    strengthened: 0,
    weakened: 0,
    contradicted: 0,
    not_addressed: 0,
  };
  it('lists the outcomes in one sentence with verb-first word order', () => {
    expect(
      outcomeSummaryText(
        { included: 57, strengthened: 12, weakened: 67, contradicted: 3, not_addressed: 18 },
        'Avtalet X',
      ),
    ).toBe(
      'Vi har jämfört 157 vallöften med Avtalet X. Av dem finns 57 med, 12 är skärpta, 67 är urvattnade, 3 motsägs och 18 saknas.',
    );
  });
  it('uses the singular forms and leaves out zero counts', () => {
    expect(outcomeSummaryText({ ...zero, weakened: 1, strengthened: 1 }, 'X')).toBe(
      'Vi har jämfört 2 vallöften med X. Av dem är 1 skärpt och 1 är urvattnat.',
    );
  });
  it('handles a single outcome and a single promise', () => {
    expect(outcomeSummaryText({ ...zero, included: 4 }, 'X')).toBe(
      'Vi har jämfört 4 vallöften med X. Alla finns med.',
    );
    expect(outcomeSummaryText({ ...zero, contradicted: 1 }, 'X')).toBe(
      'Vi har jämfört 1 vallöfte med X. Det motsägs.',
    );
    expect(outcomeSummaryText(zero, 'X')).toBe('');
  });
});
