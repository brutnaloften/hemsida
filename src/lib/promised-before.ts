/**
 * The "Lovat förut" card on a promise page (bead hemsida-gx7d.3, docs/promise-threads.md).
 *
 * `src/data/promised-before.json` lists the pairs that have been read and accepted for the site,
 * picked from the candidates of `tools/match-promises.ts`. Verdicts are read from the current
 * promises, so a card disappears as soon as one of them stops supporting it.
 */
import type { PromiseRecord, VERDICTS } from '@/schema/promise';

type Value = (typeof VERDICTS)[number];

/** Verdicts that record no delivery. `unassessed`, `in_progress` and the like prove nothing. */
const NOT_DELIVERED: readonly Value[] = ['expired', 'unfulfilled', 'broken', 'abandoned'];
const DELIVERED: readonly Value[] = ['fulfilled', 'partially_fulfilled'];

export interface PromiseThread {
  promises: { id: string }[];
}

/** Election year of a manifesto promise: the first year of its term. */
export const electionYear = (promise: Pick<PromiseRecord, 'term'>): number =>
  Number(promise.term.slice(0, 4));

/**
 * The earlier promises the card on `promise` cites, oldest first, or an empty list for no card. All
 * or nothing: one cited promise that no longer qualifies, or any earlier promise in the same thread
 * that was delivered, removes the card.
 */
export function promisedBefore(
  promise: PromiseRecord,
  reviewed: Record<string, string[]>,
  threads: readonly PromiseThread[],
  byId: ReadonlyMap<string, PromiseRecord>,
): PromiseRecord[] {
  const cited: PromiseRecord[] = [];
  for (const id of reviewed[promise.id] ?? []) {
    const earlier = byId.get(id);
    if (!earlier || !NOT_DELIVERED.includes(earlier.verdict.value)) return [];
    // A kept promise not to do something ends `expired` too.
    if (earlier.negative && earlier.verdict.value === 'expired') return [];
    cited.push(earlier);
  }
  const deliveredBefore = threads
    .filter((t) => t.promises.some((p) => p.id === promise.id))
    .flatMap((t) => t.promises)
    .map((p) => byId.get(p.id))
    .some(
      (p) =>
        p !== undefined &&
        electionYear(p) < electionYear(promise) &&
        DELIVERED.includes(p.verdict.value),
    );
  return deliveredBefore ? [] : cited.sort((a, b) => electionYear(a) - electionYear(b));
}

const list = (items: (string | number)[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} och ${items.at(-1)}`;

/** The card's two sentences. The second is empty when the cited verdicts differ. */
export function promisedBeforeText(
  party: string,
  cited: readonly PromiseRecord[],
  verdictLabels: Record<Value, string>,
): { lead: string; outcome: string } {
  const years = [...new Set(cited.map(electionYear))];
  const lead = `${party} lovade samma sak i ${years.length > 1 ? 'valmanifesten' : 'valmanifestet'} ${list(years)}.`;
  const verdicts = new Set(cited.map((p) => p.verdict.value));
  if (verdicts.size !== 1) return { lead, outcome: '' };
  const label = verdictLabels[cited[0].verdict.value];
  const subject =
    cited.length === 1 ? 'Det löftet' : cited.length === 2 ? 'Båda löftena' : 'Alla de löftena';
  return { lead, outcome: `${subject} fick bedömningen ${label}.` };
}
