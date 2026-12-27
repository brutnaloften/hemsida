import { describe, expect, it } from 'vitest';
import type { BudgetEvidence, EvidenceFigure } from '@/schema/promise';
import { formatBudgetChange, formatFigureAmount } from '@/lib/budget-evidence';

const base: BudgetEvidence = {
  kind: 'budget',
  anslag: { kod: '0901011', namn: 'Test', release: 2025 },
  years: { from: 2022, to: 2025 },
  amounts: { before: 100, after: 150.5 },
  date: '2025-09-22',
  relevance: 'full',
  note: null,
};

describe('formatBudgetChange', () => {
  it('formats an increase', () => {
    const c = formatBudgetChange(base);
    expect(c.years).toBe('2022 till 2025');
    expect(c.delta).toBe('+50,5 mnkr, nominellt');
  });
  it('formats a decrease with a minus sign', () => {
    const c = formatBudgetChange({ ...base, amounts: { before: 200, after: 150 } });
    expect(c.delta).toBe('−50 mnkr, nominellt');
  });
  it('gives the KPI-adjusted change beside the nominal one', () => {
    // val2022-sd Energiforskning: a nominal rise that is a fall after inflation.
    const c = formatBudgetChange({ ...base, amounts: { before: 1469.7, after: 1590.6 } });
    expect(c.realContext).toBe(
      'Justerat för inflation (KPI) är förändringen −3,7 procent, jämfört med +8,2 procent nominellt. Inflationsjusteringen påverkar inte bedömningen.',
    );
  });
  it('gives no KPI-adjusted change from a zero baseline or for a year without KPI', () => {
    expect(
      formatBudgetChange({ ...base, amounts: { before: 0, after: 5 } }).realContext,
    ).toBeNull();
    expect(formatBudgetChange({ ...base, years: { from: 2022, to: 2099 } }).realContext).toBeNull();
  });
});

describe('formatFigureAmount', () => {
  it('formats a stated-intention figure amount in mnkr', () => {
    const figure: EvidenceFigure = {
      year: 2026,
      amount: 12.5,
      scope: 'Tillsyn',
      tier: 'intention',
      speaker: { role: 'government', party: 'M' },
      quote: 'Regeringen bedömer att 12,5 miljoner kronor bör avsättas.',
    };
    expect(formatFigureAmount(figure)).toBe('12,5 mnkr');
  });
});
