import { AGREEMENT_OUTCOMES, VERDICTS } from '@/schema/promise';
import type { AgreementOutcome, Evidence } from '@/schema/promise';
import { isAgreement, isRiksdag } from '@/lib/timeline';

type VerdictValue = (typeof VERDICTS)[number];

export interface PartyPromise {
  id: string;
  title: string;
  area: string;
  parties: readonly string[];
  verdict: { value: VerdictValue };
}

/**
 * Promises attributed to a party. A promise listing several parties (e.g. the Tidö agreement,
 * made jointly by M, KD, L and SD) counts in full for each of them; it is not split.
 */
export function promisesForParty<T extends PartyPromise>(
  promises: readonly T[],
  party: string,
): T[] {
  return promises.filter((p) => p.parties.includes(party));
}

/** Count per verdict value, always containing every value (zero when absent). */
export function verdictCounts(
  promises: readonly Pick<PartyPromise, 'verdict'>[],
): Record<VerdictValue, number> {
  const counts = Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<VerdictValue, number>;
  for (const p of promises) counts[p.verdict.value]++;
  return counts;
}

type Raisable = Pick<PartyPromise, 'verdict'> & { evidence?: readonly Evidence[] };

/** A Riksdag document speaking for the promise is linked. */
const hasSupportingDocument = (p: Raisable): boolean =>
  (p.evidence ?? []).some((e) => isRiksdag(e) && e.relevance !== 'contradicts');

/**
 * Promises that have come up in the Riksdag's work: every real verdict (not `unassessed` or
 * `not_assessable`), and the `expired` ones with a document speaking for them.
 */
export function raisedCount(promises: readonly Raisable[]): number {
  return promises.filter((p) => {
    const v = p.verdict.value;
    if (v === 'expired') return hasSupportingDocument(p);
    return v !== 'unassessed' && v !== 'not_assessable';
  }).length;
}

/**
 * Splits the `expired` ("Löpt ut") promises by whether any Riksdag document speaking for the
 * promise is linked. Agreement, budget and statistic entries are not documents here, and neither is
 * an entry that works against the promise. `withoutDocuments` means none is linked, not that
 * nothing was done.
 */
export function expiredSplit(
  promises: readonly (Pick<PartyPromise, 'verdict'> & { evidence: readonly Evidence[] })[],
): { withDocuments: number; withoutDocuments: number } {
  const split = { withDocuments: 0, withoutDocuments: 0 };
  for (const p of promises) {
    if (p.verdict.value !== 'expired') continue;
    split[hasSupportingDocument(p) ? 'withDocuments' : 'withoutDocuments']++;
  }
  return split;
}

/**
 * Agreement points a party stands behind: promises whose own source is the agreement and that
 * list the party. `raised` counts those that have come up in the Riksdag's work.
 */
export function agreementPointStats(
  promises: readonly (Raisable & Pick<PartyPromise, 'parties'> & { source: { id: string } })[],
  agreementId: string,
  party: string,
): { points: number; raised: number } {
  const mine = promises.filter((p) => p.source.id === agreementId && p.parties.includes(party));
  return { points: mine.length, raised: raisedCount(mine) };
}

/**
 * Count of a party's promises per agreement outcome, always containing every outcome (zero when
 * absent). Only promises with an agreement evidence entry are counted (in practice manifesto
 * promises compared to the agreement); a promise with several agreement entries counts once,
 * under its most recent entry. `total` is the number of promises counted.
 */
export function agreementOutcomeCounts(promises: readonly { evidence: readonly Evidence[] }[]): {
  counts: Record<AgreementOutcome, number>;
  total: number;
} {
  const counts = Object.fromEntries(AGREEMENT_OUTCOMES.map((o) => [o, 0])) as Record<
    AgreementOutcome,
    number
  >;
  let total = 0;
  for (const p of promises) {
    const entries = p.evidence.filter(isAgreement);
    if (entries.length === 0) continue;
    const latest = entries.reduce((a, b) => (b.date > a.date ? b : a));
    counts[latest.outcome]++;
    total++;
  }
  return { counts, total };
}

type Counts = Record<VerdictValue, number>;

/** Display order for the bar and the texts: delivered first, then open, failed, neutral, unjudged. */
export const BAR_ORDER = [
  'fulfilled',
  'partially_fulfilled',
  'in_progress',
  'no_evidence',
  'unfulfilled',
  'abandoned',
  'broken',
  'not_assessable',
  'expired',
  'unassessed',
] as const satisfies readonly VerdictValue[];

/** Outcome phrase as [singular, plural]; "löfte" is neuter, so one promise is "uppfyllt". */
const OUTCOME_PHRASES: Record<VerdictValue, readonly [string, string]> = {
  fulfilled: ['uppfyllt', 'uppfyllda'],
  partially_fulfilled: ['delvis uppfyllt', 'delvis uppfyllda'],
  in_progress: ['pågår', 'pågår'],
  no_evidence: ['utan framsteg', 'utan framsteg'],
  unfulfilled: ['ej uppfyllt', 'ej uppfyllda'],
  abandoned: ['övergivet', 'övergivna'],
  broken: ['brutet', 'brutna'],
  not_assessable: ['ej bedömbart', 'ej bedömbara'],
  expired: ['löpte ut', 'löpte ut'],
  unassessed: ['väntar', 'väntar'],
};

/**
 * The term is complete for a set of promises when it has promises and none is `unassessed`. Data
 * driven, so a term that still has unjudged promises keeps the "väntar" framing.
 */
export function isTermComplete(counts: Counts): boolean {
  return counts.unassessed === 0 && VERDICTS.some((v) => counts[v] > 0);
}

/** Bar segments in display order; zero counts are left out so no segment renders at 0% width. */
export function verdictBarSegments(counts: Counts): { verdict: VerdictValue; n: number }[] {
  return BAR_ORDER.filter((v) => counts[v] > 0).map((v) => ({ verdict: v, n: counts[v] }));
}

/** "5 uppfyllda, 3 pågår, 2 väntar": outcome phrases in bar order, zero counts left out. */
export function outcomeBreakdownText(counts: Counts, skip: readonly VerdictValue[] = []): string {
  return BAR_ORDER.filter((v) => counts[v] > 0 && !skip.includes(v))
    .map(
      (v) => `${counts[v].toLocaleString('sv-SE')} ${OUTCOME_PHRASES[v][counts[v] === 1 ? 0 : 1]}`,
    )
    .join(', ');
}

/** Summary sentences under the verdict bar; lead with the outcome, zero counts are left out. */
export function verdictSummaryText(total: number, counts: Counts): string {
  const num = (n: number) => n.toLocaleString('sv-SE');
  const promises = (n: number) => `${num(n)} ${n === 1 ? 'löfte' : 'löften'}`;
  const parts = outcomeBreakdownText(counts, ['unassessed', 'expired']);
  const lead = isTermComplete(counts)
    ? `${total === 1 ? 'Löftet har' : `Alla ${num(total)} löften har`} gåtts igenom${parts ? `: ${parts}` : ''}.`
    : parts
      ? `Läget för ${total === 1 ? 'löftet' : `de ${num(total)} löftena`}: ${parts}.`
      : counts.unassessed === total
        ? ''
        : `Det finns ${promises(total)}.`;
  const expired =
    counts.expired > 0
      ? `För ${promises(counts.expired)} tog mandatperioden slut utan att ${counts.expired === 1 ? 'det' : 'de'} fick en avgörande bedömning.`
      : '';
  const unassessed =
    counts.unassessed === 0
      ? ''
      : counts.unassessed === total
        ? total === 1
          ? 'Löftet har inte kommit upp i riksdagsarbetet ännu.'
          : `Inget av de ${num(total)} löftena har kommit upp i riksdagsarbetet ännu.`
        : `Av löftena väntar ${num(counts.unassessed)} fortfarande.`;
  return [lead, expired, unassessed].filter(Boolean).join(' ');
}

/** Screen-reader label for the verdict bar; zero counts are left out. */
export function verdictAriaLabel(total: number, counts: Counts): string {
  const n = `${total.toLocaleString('sv-SE')} ${total === 1 ? 'löfte' : 'löften'}`;
  const lead = isTermComplete(counts) ? `${n}, alla genomgångna` : n;
  const parts = outcomeBreakdownText(counts);
  return parts ? `${lead}: ${parts}` : lead;
}
