/**
 * Red-team pass (hemsida-fngu.16, attack class 6: budget-exhaustion / DoS) against
 * `./ledger.ts`'s daily-cap check, and documentation of why the many-rapid-submissions/
 * many-concurrent-reviews race is closed in the WORKFLOWS, not in this module.
 *
 * Attempted:
 *  1. A submitter posting FORGED `<!-- submission-cost usd=... -->` markers on their own issue, to
 *     either inflate the ledger (denying service to others) or deflate it (hiding their own real
 *     spend) -- `sumRecentCost` only counts markers from a bot-authored comment (`isBotLogin`); a
 *     submitter's own comment is simply never read, forged marker or not.
 *  2. A submission crafted to look "cheap" per request but repeated many times inside the 24h
 *     window, trying to accumulate past the daily cap before the bot's own next posted marker
 *     would reflect it -- `exceedsDailyCap`'s check is RESERVATION-based (worst case
 *     `perSubmissionCapUsd`, not actual spend), checked and refused BEFORE any model call, so the
 *     ledger is never allowed to be read "stale" relative to spending that already happened.
 *  3. The real TOCTOU race this reservation logic alone cannot rule out -- many submissions/
 *     reviews processed fully IN PARALLEL would each read the same `spentUsd` before any of them
 *     completes and posts its own marker, so N parallel runs could each independently decide
 *     "spentUsd + cap <= dailyCap" and all proceed, together overspending by up to
 *     (N-1)*perSubmissionCapUsd. This module's own pure functions cannot prevent that on their
 *     own (confirmed below: `exceedsDailyCap` genuinely says "proceed" for every one of N
 *     identical simultaneous reads).
 *
 *     **The workflows are what prevent it (hemsida-wb9e):** every job that reads and spends from
 *     this ledger (`submission-process.yml`'s `process`, `submission-review.yml`'s `review`,
 *     however it is invoked) shares the `user-submission` concurrency group with `queue: max`, so
 *     only one is ever between its ledger read and its cost marker.
 *     `tools/submission-concurrency.workflow.test.ts` asserts that; `ledger.test.ts` alone would
 *     not catch a change that weakened it.
 */
import { describe, expect, it } from 'vitest';
import { exceedsDailyCap, sumRecentCost, type LedgerItemLike } from './ledger.ts';

const NOW = new Date('2026-12-07T12:00:00Z');

function itemWithComment(authorLogin: string, body: string, updatedAt = NOW): LedgerItemLike {
  return {
    number: 1,
    updatedAt: updatedAt.toISOString(),
    closedAt: null,
    labels: [],
    comments: [{ authorLogin, body }],
  };
}

describe('red-team: budget-exhaustion / DoS (attack class 6)', () => {
  it('a forged cost marker from the SUBMITTER (not the bot) is never counted, however large', () => {
    const items = [itemWithComment('attacker', '<!-- submission-cost usd=999999 -->')];
    expect(sumRecentCost(items, NOW)).toBe(0);
  });

  it('a forged cost marker from a near-miss bot-login spelling is not counted (only the exact bot account, either REST or GraphQL spelling, counts)', () => {
    const items = [
      itemWithComment('github-actions-evil', '<!-- submission-cost usd=5 -->'),
      itemWithComment('github--actions[bot]', '<!-- submission-cost usd=5 -->'),
    ];
    expect(sumRecentCost(items, NOW)).toBe(0);
  });

  it('a submitter cannot deflate the ledger either: their own fake LOW marker on the bot-looking login still only counts if the login genuinely matches, and a genuine bot marker is summed regardless of how the submitter tries to word the surrounding comment text', () => {
    const items = [
      itemWithComment(
        'github-actions[bot]',
        'Some unrelated text <!-- submission-cost usd=1.2345 --> more text claiming this is wrong',
      ),
    ];
    expect(sumRecentCost(items, NOW)).toBeCloseTo(1.2345, 4);
  });

  it('exceedsDailyCap refuses BEFORE spending, using the worst-case per-submission cap, not the (unknown-ahead-of-time) real cost', () => {
    // Already at $9.50 of a $10 daily cap; the next submission's worst case is $2 (the default
    // per-submission cap) -- must refuse even though the run might have ended up costing only a
    // few cents.
    expect(exceedsDailyCap(9.5, 2, 10)).toBe(true);
    // Exactly at the cap is allowed (inclusive boundary, per this function's own doc).
    expect(exceedsDailyCap(8, 2, 10)).toBe(false);
  });

  it('relies on workflow serialization (hemsida-wb9e): N simultaneous reads of the same stale ledger each independently decide "proceed"', () => {
    // Simulates N submissions all computed from the SAME `items` snapshot (as if they were
    // processed in parallel, each having fetched the ledger before any of them posted its own
    // cost marker back) -- every one of them sees the same `spentUsd` and so every one of them
    // independently passes the check, even though running all N for real would overspend the cap.
    const spentUsd = sumRecentCost(
      [itemWithComment('github-actions[bot]', '<!-- submission-cost usd=7 -->')],
      NOW,
    );
    const perSubmissionCapUsd = 2;
    const dailyCapUsd = 10;
    const decisions = Array.from({ length: 5 }, () =>
      exceedsDailyCap(spentUsd, perSubmissionCapUsd, dailyCapUsd),
    );
    // Every single one of the 5 "simultaneous" checks says "do not refuse" against the identical
    // stale snapshot -- this module's pure math has no way to see the others, which is why every
    // ledger-reading job must share one concurrency group (see this file's module doc).
    expect(decisions.every((refuse) => refuse === false)).toBe(true);
  });
});
