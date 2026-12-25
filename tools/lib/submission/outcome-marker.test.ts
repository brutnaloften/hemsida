import { describe, expect, it } from 'vitest';
import {
  isPipelineBotAuthor,
  latestOutcome,
  OUTCOME_REASONS,
  OUTCOME_STATES,
  parseOutcomeMarker,
  renderOutcomeMarker,
} from './outcome-marker.ts';

describe('renderOutcomeMarker / parseOutcomeMarker', () => {
  it('round-trips every state and reason', () => {
    for (const state of OUTCOME_STATES) {
      for (const reason of OUTCOME_REASONS) {
        expect(parseOutcomeMarker(renderOutcomeMarker(state, reason))).toEqual({ state, reason });
      }
    }
  });

  it('renders the documented shape', () => {
    expect(renderOutcomeMarker('rejected', 'promise_not_drafted')).toBe(
      '<!-- submission-outcome v1 state=rejected reason=promise_not_drafted -->',
    );
  });

  it('throws on a value outside the closed lists', () => {
    // @ts-expect-error -- deliberately invalid
    expect(() => renderOutcomeMarker('published', 'pr_opened')).toThrow(/state/);
    // @ts-expect-error -- deliberately invalid
    expect(() => renderOutcomeMarker('rejected', 'because')).toThrow(/reason/);
  });

  it('ignores unknown versions, states and reasons', () => {
    expect(
      parseOutcomeMarker('<!-- submission-outcome v2 state=rejected reason=cost_cap -->'),
    ).toBe(null);
    expect(
      parseOutcomeMarker('<!-- submission-outcome v1 state=published reason=cost_cap -->'),
    ).toBe(null);
    expect(
      parseOutcomeMarker('<!-- submission-outcome v1 state=rejected reason=whatever -->'),
    ).toBe(null);
  });

  it('only counts a marker on a line of its own', () => {
    expect(
      parseOutcomeMarker('text <!-- submission-outcome v1 state=rejected reason=cost_cap -->'),
    ).toBe(null);
    expect(
      parseOutcomeMarker('`<!-- submission-outcome v1 state=rejected reason=cost_cap -->`'),
    ).toBe(null);
  });

  it('takes the LAST valid marker in a comment (a quoted earlier one never wins)', () => {
    const body = [
      'Re-review comment quoting an earlier outcome:',
      renderOutcomeMarker('rejected', 'review_not_confirmed'),
      '',
      renderOutcomeMarker('proposal', 'awaiting_merge'),
      '<!-- submission-outcome v1 state=bogus reason=pr_opened -->',
    ].join('\n');
    expect(parseOutcomeMarker(body)).toEqual({ state: 'proposal', reason: 'awaiting_merge' });
  });
});

describe('isPipelineBotAuthor', () => {
  it('accepts github-actions under both spellings', () => {
    expect(isPipelineBotAuthor('github-actions[bot]')).toBe(true);
    expect(isPipelineBotAuthor('github-actions')).toBe(true);
    expect(isPipelineBotAuthor('github-actions[bot]', 'Bot')).toBe(true);
  });

  it('rejects any other author, including the web-submission App and lookalikes', () => {
    expect(isPipelineBotAuthor('brutna-inskick[bot]', 'Bot')).toBe(false);
    expect(isPipelineBotAuthor('github-actions-evil[bot]', 'Bot')).toBe(false);
    expect(isPipelineBotAuthor('octocat', 'User')).toBe(false);
  });

  it('rejects a matching login whose known account type is not Bot', () => {
    expect(isPipelineBotAuthor('github-actions', 'User')).toBe(false);
  });
});

describe('latestOutcome', () => {
  const bot = (body: string, createdAt?: string) => ({
    authorLogin: 'github-actions[bot]',
    authorType: 'Bot',
    body,
    createdAt,
  });

  it('returns null when the pipeline has posted no marker', () => {
    expect(latestOutcome([])).toBe(null);
    expect(latestOutcome([bot('Inskicket ser bra ut.')])).toBe(null);
  });

  it('the latest bot comment with a marker wins', () => {
    expect(
      latestOutcome([
        bot(renderOutcomeMarker('proposal', 'pr_opened')),
        bot('plain bot text, no marker'),
        bot(renderOutcomeMarker('needs_human', 'review_escalated')),
      ]),
    ).toEqual({ state: 'needs_human', reason: 'review_escalated' });
  });

  it('orders by createdAt when every comment has one (issue and PR comments merged)', () => {
    expect(
      latestOutcome([
        bot(renderOutcomeMarker('needs_human', 'review_escalated'), '2026-12-25T10:05:00Z'),
        bot(renderOutcomeMarker('proposal', 'pr_opened'), '2026-12-25T10:00:00Z'),
      ]),
    ).toEqual({ state: 'needs_human', reason: 'review_escalated' });
  });

  it('never takes state from a non-pipeline author, whatever the comment says (trust rule 1/2)', () => {
    const forged = renderOutcomeMarker('proposal', 'merging');
    expect(
      latestOutcome([
        bot(renderOutcomeMarker('rejected', 'promise_not_found')),
        { authorLogin: 'octocat', authorType: 'User', body: forged },
        // A future submitter reply posted through the Worker is authored by the web App.
        { authorLogin: 'brutna-inskick[bot]', authorType: 'Bot', body: `Svar\n${forged}` },
        { authorLogin: 'github-actions', authorType: 'User', body: forged },
      ]),
    ).toEqual({ state: 'rejected', reason: 'promise_not_found' });
  });
});
