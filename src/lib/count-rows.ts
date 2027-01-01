/**
 * The label/figure rows of the count grids (docs/design/layout-rules.md, rule 4), shared by the
 * Start page cards, the Partier table and the party page so they use the same words and order.
 */
import { verdictLabel, type AgreementOutcome } from '@/schema/promise';
import { BAR_ORDER, type verdictCounts } from '@/lib/party-stats';
import { OUTCOME_LABELS } from '@/lib/manifesto';

export interface CountRow {
  label: string;
  n: number;
}

/** One row per verdict the promises have, in the bar's order; zero counts are left out. */
export function verdictRows(counts: ReturnType<typeof verdictCounts>, ended: boolean): CountRow[] {
  return BAR_ORDER.filter((v) => counts[v] > 0).map((v) => ({
    label: verdictLabel(v, ended),
    n: counts[v],
  }));
}

/** One row per agreement outcome, zero counts left out. */
export function agreementRows(counts: Record<AgreementOutcome, number>): CountRow[] {
  return (Object.keys(OUTCOME_LABELS) as AgreementOutcome[])
    .filter((o) => counts[o] > 0)
    .map((o) => ({ label: OUTCOME_LABELS[o], n: counts[o] }));
}

/** The agreement's own points for a party and how many of them have come up in the Riksdag. */
export function pointRows(points: number, raised: number, ended: boolean): CountRow[] {
  return [
    { label: 'Punkter', n: points },
    { label: ended ? 'Kom upp i riksdagsarbetet' : 'Uppe i riksdagsarbetet', n: raised },
  ];
}
