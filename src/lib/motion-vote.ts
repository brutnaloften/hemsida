import type { DecisionVote, VoteRow } from '../schema/decision.ts';
import type { YrkandePoint } from '../schema/motion.ts';

/**
 * A point's vote seen from a yrkande: rows of `[for, against, abstain, absent]`. Null when the vote
 * says nothing about the yrkande; it is then shown only as the vote on the point.
 */
export function motionVote(
  point: Pick<YrkandePoint, 'support'>,
  vote: Pick<DecisionVote, 'parties' | 'other' | 'totals'>,
): Pick<DecisionVote, 'parties' | 'other' | 'totals'> | null {
  if (!point.support) return null;
  const flip = point.support === 'nej';
  const side = ([yes, no, abstain, absent]: VoteRow): VoteRow =>
    flip ? [no, yes, abstain, absent] : [yes, no, abstain, absent];
  return {
    parties: Object.fromEntries(
      Object.entries(vote.parties).map(([party, row]) => [party, side(row)]),
    ),
    ...(vote.other ? { other: side(vote.other) } : {}),
    totals: side(vote.totals),
  };
}
