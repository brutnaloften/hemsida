/** The list row of a decision, pure so it can be tested without Astro. */
import {
  mainPoint,
  partyStance,
  touchedPromises,
  voteSides,
  type PartyRef,
  type PromiseIndex,
} from '@/lib/decision-page';
import type { DecisionRowData } from '@/lib/decision-filter';
import { tallyNote, winnerNote } from '@/lib/decision-text';
import type { Decision, DecisionVote } from '@/schema/decision';

/** Whether the parties that take a side in the vote do not all take the same. */
function isSplit(vote: DecisionVote): boolean {
  const stances = Object.values(vote.parties).map((row) => partyStance(row));
  return new Set(stances.filter((s) => s !== undefined && s !== 'absent')).size > 1;
}

/** Carried with more against than for, or stopped with more for than against. */
function resultContradictsTally(outcome: Decision['outcome'], [yes, no]: readonly number[]) {
  return outcome === 'adopted' ? yes! < no! : yes! > no!;
}

export function decisionRow(
  d: Decision,
  parties: readonly PartyRef[],
  index: PromiseIndex,
  handlers: ReadonlyMap<string, number>,
  headline?: string,
): DecisionRowData {
  const touched = touchedPromises(d, index, handlers);
  const main = mainPoint(d);
  const vote = main?.vote;
  let shown: Pick<DecisionRowData, 'totals' | 'sides' | 'note'> = {};
  if (main && vote) {
    const bySide = voteSides(vote.parties, parties);
    const on = (value: string) =>
      bySide.find((s) => s.value === value)?.parties.map((p) => p.party) ?? [];
    const note = [
      // A chamber vote's rule only where the tally alone would mislead.
      d.chamber_vote && !resultContradictsTally(d.outcome, vote.totals)
        ? undefined
        : tallyNote(d, main),
      winnerNote(main, d.laws.length > 0),
      vote.about === 'reasoning' ? 'Omröstningen gäller motiveringen.' : undefined,
    ]
      .filter(Boolean)
      .join(' ');
    shown = {
      totals: vote.totals,
      sides: [on('yes'), on('no'), on('abstain')],
      ...(note && { note }),
    };
  }
  return {
    id: d.id,
    title: d.title,
    ...(headline && { headline }),
    date: d.date,
    committee: d.committee,
    designation: d.chamber_vote ? `prot. ${d.chamber_vote.protocol}` : `${d.rm}:${d.beteckning}`,
    outcome: d.outcome,
    ...(d.chamber_vote && { chamber_vote: { kind: d.chamber_vote.kind } }),
    promises: touched.same.length + touched.against.length,
    ...shown,
    votes: d.points.filter((p) => p.method === 'vote').length,
    ...(d.points.length > 0 &&
      d.points.every((p) => p.method === 'acclamation') && { quiet: true as const }),
    ...(d.points.some((p) => p.vote && isSplit(p.vote)) && { split: true as const }),
    text: d.proposals.map((p) => p.designation).join(' '),
  };
}
