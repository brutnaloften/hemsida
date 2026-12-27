import { describe, expect, it } from 'vitest';
import { retrySlots, selectRetries, type DeferredIssue } from './retry.ts';
import { budgetDeferrals, mayProceed, WITHDRAWN_BODY } from './withdrawal.ts';

const BOT = 'brutna-inskick[bot]';
const NOW = Date.parse('2026-12-27T12:00:00Z');
const DEFERRED = '<!-- submission-outcome v1 state=deferred reason=daily_budget -->';
const PROPOSAL = '<!-- submission-outcome v1 state=proposal reason=pr_opened -->';

const comment = (body: string, hoursAgo: number, login = 'github-actions[bot]') => ({
  user: { login, type: login.endsWith('[bot]') ? 'Bot' : 'User' },
  body,
  created_at: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
});

function issue(number: number, over: Partial<DeferredIssue> = {}): DeferredIssue {
  return {
    number,
    state: 'open',
    user: { login: BOT, type: 'Bot' },
    labels: ['user-submission', 'web-submission'],
    body: '### Typ',
    comments: [comment(DEFERRED, 24)],
    ...over,
  };
}

const select = (issues: DeferredIssue[], slots = 10) =>
  selectRetries(issues, { webBotLogin: BOT, nowMs: NOW, slots });

describe('selectRetries', () => {
  it('picks open web issues deferred by the budget, longest waiting first, up to the slots', () => {
    const issues = [
      issue(1, { comments: [comment(DEFERRED, 20)] }),
      issue(2, { comments: [comment(DEFERRED, 48)] }),
      issue(3, { comments: [comment(DEFERRED, 30)] }),
    ];
    expect(select(issues)).toEqual([2, 3, 1]);
    expect(select(issues, 1)).toEqual([2]);
    expect(select(issues, 0)).toEqual([]);
  });

  it('skips everything else', () => {
    expect(
      select([
        issue(1, { state: 'closed' }),
        issue(2, { user: { login: 'octocat', type: 'User' } }),
        issue(3, { body: WITHDRAWN_BODY }),
        issue(4, { comments: [comment(DEFERRED, 24), comment(PROPOSAL, 1)] }),
        issue(5, { comments: [comment(DEFERRED, 1)] }),
        issue(6, { comments: [comment(DEFERRED, 24, 'octocat')] }),
        issue(7, { comments: [] }),
        issue(8, { comments: [96, 72, 48, 24].map((h) => comment(DEFERRED, h)) }),
      ]),
    ).toEqual([]);
  });

  it('is inert without a configured bot', () => {
    expect(selectRetries([issue(1)], { webBotLogin: undefined, nowMs: NOW, slots: 5 })).toEqual([]);
  });
});

describe('retrySlots', () => {
  it('reserves at most half the daily cap, less what is spent', () => {
    expect(retrySlots(0, 2, 10)).toBe(2);
    expect(retrySlots(2, 2, 10)).toBe(1);
    expect(retrySlots(4, 2, 10)).toBe(0);
  });

  it('always allows one on an idle day, if a run fits the cap at all', () => {
    expect(retrySlots(0, 8, 10)).toBe(1);
    expect(retrySlots(1, 8, 10)).toBe(0);
    expect(retrySlots(0, 12, 10)).toBe(0);
  });
});

describe('withdrawal', () => {
  const withdrawn = issue(1, { body: `${WITHDRAWN_BODY}\n`, state: 'closed' });

  it('blocks a withdrawn web issue, and nothing else by its text', () => {
    expect(mayProceed(withdrawn, { webBotLogin: BOT, autoRetry: false })).toBe(false);
    const human = { ...withdrawn, user: { login: 'octocat', type: 'User' } };
    expect(mayProceed(human, { webBotLogin: BOT, autoRetry: false })).toBe(true);
  });

  it('requires an open issue for an automatic retry only', () => {
    const closed = issue(1, { state: 'closed' });
    expect(mayProceed(closed, { webBotLogin: BOT, autoRetry: true })).toBe(false);
    expect(mayProceed(closed, { webBotLogin: BOT, autoRetry: false })).toBe(true);
  });

  it('counts deferrals and tells whether the latest outcome is one', () => {
    expect(budgetDeferrals([comment(DEFERRED, 3), comment(DEFERRED, 1)]).count).toBe(2);
    expect(budgetDeferrals([comment(PROPOSAL, 1), comment(DEFERRED, 3)]).since).toBeNull();
  });
});
