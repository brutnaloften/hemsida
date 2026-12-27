import macroJson from '@/data/budget/macro.json';
import { kpiFactor, type Kpi } from '@/lib/budget/real';
import type { BudgetEvidence, EvidenceFigure } from '@/schema/promise';

const kpi: Kpi = macroJson.kpi.values;

const mn = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1 });

/** Swedish display string for a stated-intention figure's amount; mnkr, nominal. */
export function formatFigureAmount(f: EvidenceFigure): string {
  return `${mn.format(f.amount)} mnkr`;
}

/** "+8,2 procent", with the same signs as the nominal delta. */
function signedPercent(v: number): string {
  const rounded = Math.round(v * 10) / 10;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return `${sign}${mn.format(Math.abs(rounded))} procent`;
}

/**
 * Sentence giving the KPI-adjusted change beside the nominal one, as context only: nominal figures
 * decide the verdict (docs/data-model.md, "Budget verdict rule"). null when there is no percentage
 * to give (baseline 0) or KPI lacks one of the years.
 */
function formatRealContext({ years, amounts }: BudgetEvidence): string | null {
  const { before, after } = amounts;
  if (before === 0 || !(years.from in kpi) || !(years.to in kpi)) return null;
  const pct = (x: number) => ((x - before) / Math.abs(before)) * 100;
  const real = signedPercent(pct(after / kpiFactor(kpi, years.from, years.to)));
  return `Justerat för inflation (KPI) är förändringen ${real}, jämfört med ${signedPercent(pct(after))} nominellt. Inflationsjusteringen påverkar inte bedömningen.`;
}

/** Swedish display strings for a budget evidence entry; amounts are mnkr, nominal. */
export function formatBudgetChange(e: BudgetEvidence): {
  years: string;
  before: string;
  after: string;
  delta: string;
  realContext: string | null;
} {
  const { before, after } = e.amounts;
  const diff = Math.round((after - before) * 10) / 10;
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : '';
  const fmt = (v: number) => `${mn.format(v)} mnkr`;
  return {
    years: `${e.years.from} till ${e.years.to}`,
    before: fmt(before),
    after: fmt(after),
    delta: `${sign}${mn.format(Math.abs(diff))} mnkr, nominellt`,
    realContext: formatRealContext(e),
  };
}
