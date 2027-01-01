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

/** Any Riksdag document is linked, for or against the promise. */
const hasDocument = (p: Raisable): boolean => (p.evidence ?? []).some(isRiksdag);

/**
 * Promises that have come up in the Riksdag's work: every real verdict (not `unassessed`,
 * `expired` or `not_assessable`), and the `unassessed` and `expired` ones with a Riksdag document,
 * also one that works against the promise.
 */
export function raisedCount(promises: readonly Raisable[]): number {
  return promises.filter((p) => {
    const v = p.verdict.value;
    if (v === 'expired' || v === 'unassessed') return hasDocument(p);
    return v !== 'not_assessable';
  }).length;
}

/**
 * Splits the `expired` ("Löpt ut") promises by the Riksdag documents linked to them:
 * `withDocuments` has one speaking for the promise, `onlyAgainst` only ones working against it,
 * `withoutDocuments` none (not that nothing was done). Agreement, budget and statistic entries are
 * not documents here.
 */
export function expiredSplit(
  promises: readonly (Pick<PartyPromise, 'verdict'> & { evidence: readonly Evidence[] })[],
): { withDocuments: number; onlyAgainst: number; withoutDocuments: number } {
  const split = { withDocuments: 0, onlyAgainst: 0, withoutDocuments: 0 };
  for (const p of promises) {
    if (p.verdict.value !== 'expired') continue;
    const bucket = hasSupportingDocument(p)
      ? 'withDocuments'
      : hasDocument(p)
        ? 'onlyAgainst'
        : 'withoutDocuments';
    split[bucket]++;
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

/** `unassessed` once the term has ended (see `verdictLabel`). */
const ENDED_UNASSESSED_PHRASES = ['inte bedömt', 'inte bedömda'] as const;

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
export function outcomeBreakdownText(
  counts: Counts,
  ended: boolean,
  skip: readonly VerdictValue[] = [],
): string {
  return BAR_ORDER.filter((v) => counts[v] > 0 && !skip.includes(v))
    .map((v) => {
      const phrases = ended && v === 'unassessed' ? ENDED_UNASSESSED_PHRASES : OUTCOME_PHRASES[v];
      return `${counts[v].toLocaleString('sv-SE')} ${phrases[counts[v] === 1 ? 0 : 1]}`;
    })
    .join(', ');
}

/** What to say about the `unassessed` promises; `raised` is `raisedCount` of all the promises. */
function unassessedSentence(total: number, counts: Counts, ended: boolean, raised: number): string {
  const n = counts.unassessed;
  if (n === 0) return '';
  const num = n.toLocaleString('sv-SE');
  if (n < total) {
    return ended ? `Av löftena har ${num} inte bedömts.` : `Av löftena väntar ${num} fortfarande.`;
  }
  const subject = total === 1 ? 'Löftet' : `Inget av de ${num} löftena`;
  // With a linked document it has come up, it is only not assessed.
  if (raised > 0) {
    const negation = total === 1 ? ' inte' : '';
    return `${subject} har${negation} ${ended ? 'bedömts' : 'bedömts ännu'}.`;
  }
  if (ended) return `${subject}${total === 1 ? ' kom inte' : ' kom'} upp i riksdagsarbetet.`;
  return `${subject} har${total === 1 ? ' inte' : ''} kommit upp i riksdagsarbetet ännu.`;
}

/** Summary sentences under the verdict bar; lead with the outcome, zero counts are left out. */
export function verdictSummaryText(
  total: number,
  counts: Counts,
  { ended, raised }: { ended: boolean; raised: number },
): string {
  const num = (n: number) => n.toLocaleString('sv-SE');
  const promises = (n: number) => `${num(n)} ${n === 1 ? 'löfte' : 'löften'}`;
  const parts = outcomeBreakdownText(counts, ended, ['unassessed', 'expired']);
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
  const unassessed = unassessedSentence(total, counts, ended, raised);
  return [lead, expired, unassessed].filter(Boolean).join(' ');
}

/** Screen-reader label for the verdict bar; zero counts are left out. */
export function verdictAriaLabel(total: number, counts: Counts, ended: boolean): string {
  const n = `${total.toLocaleString('sv-SE')} ${total === 1 ? 'löfte' : 'löften'}`;
  const lead = isTermComplete(counts) ? `${n}, alla genomgångna` : n;
  const parts = outcomeBreakdownText(counts, ended);
  return parts ? `${lead}: ${parts}` : lead;
}
