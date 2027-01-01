import { describe, expect, it } from 'vitest';
import { agreementRows, pointRows, verdictRows } from './count-rows';
import { verdictCounts } from './party-stats';

describe('agreementRows', () => {
  it('keeps one order and leaves out zero counts', () => {
    expect(
      agreementRows({
        included: 5,
        strengthened: 1,
        weakened: 2,
        contradicted: 0,
        not_addressed: 3,
      }),
    ).toEqual([
      { label: 'Finns med', n: 5 },
      { label: 'Skärpta', n: 1 },
      { label: 'Urvattnade', n: 2 },
      { label: 'Saknas', n: 3 },
    ]);
  });
});

describe('verdictRows', () => {
  const counts = verdictCounts([
    { verdict: { value: 'unassessed' } },
    { verdict: { value: 'fulfilled' } },
  ]);
  it('follows the bar order and the term state', () => {
    expect(verdictRows(counts, false)).toEqual([
      { label: 'Uppfyllt', n: 1 },
      { label: 'Väntar', n: 1 },
    ]);
    expect(verdictRows(counts, true)[1]).toEqual({ label: 'Inte bedömt', n: 1 });
  });
});

describe('pointRows', () => {
  it('names the raised figure by term state', () => {
    expect(pointRows(3, 2, false)[1]).toEqual({ label: 'Uppe i riksdagsarbetet', n: 2 });
    expect(pointRows(3, 2, true)[1]).toEqual({ label: 'Kom upp i riksdagsarbetet', n: 2 });
  });
});
