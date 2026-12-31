/**
 * The "Lovat förut" card on a promise page (beads hemsida-gx7d.3 and .5, docs/promise-threads.md).
 *
 * `src/data/promised-before.json` lists the pairs that passed the second check of
 * `tools/check-recurrences.ts`: the same commitment, whatever verdict the earlier promise has. The
 * card shows each verdict as it is now and claims nothing about delivery.
 */
import type { PromiseRecord, VERDICTS } from '@/schema/promise';

type Value = (typeof VERDICTS)[number];

/** Election year of a manifesto promise: the first year of its term. */
export const electionYear = (promise: Pick<PromiseRecord, 'term'>): number =>
  Number(promise.term.slice(0, 4));

/** The earlier promises the card on `promise` cites, oldest first, or an empty list for no card. */
export function promisedBefore(
  promise: PromiseRecord,
  accepted: Record<string, string[]>,
  byId: ReadonlyMap<string, PromiseRecord>,
): PromiseRecord[] {
  return (accepted[promise.id] ?? [])
    .flatMap((id) => byId.get(id) ?? [])
    .sort((a, b) => electionYear(a) - electionYear(b));
}

const list = (items: (string | number)[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} och ${items.at(-1)}`;

/** The card's two sentences. The second is empty when the cited verdicts differ or are unassessed. */
export function promisedBeforeText(
  party: string,
  cited: readonly PromiseRecord[],
  verdictLabels: Record<Value, string>,
): { lead: string; outcome: string } {
  const years = [...new Set(cited.map(electionYear))];
  const lead = `${party} lovade samma sak inför ${years.length > 1 ? 'valen' : 'valet'} ${list(years)}.`;
  const verdicts = new Set(cited.map((p) => p.verdict.value));
  // "har bedömningen Inte bedömt" says nothing, so an unassessed verdict is not stated.
  if (verdicts.size !== 1 || verdicts.has('unassessed')) return { lead, outcome: '' };
  const label = verdictLabels[cited[0].verdict.value];
  const subject =
    cited.length === 1 ? 'Det löftet' : cited.length === 2 ? 'Båda löftena' : 'Alla de löftena';
  return { lead, outcome: `${subject} har bedömningen ”${label}”.` };
}
