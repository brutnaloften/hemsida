import { describe, expect, it } from 'vitest';
import {
  computeEscapedSubmissionKey,
  countReviewRuns,
  exceedsDailyCap,
  findActiveRejection,
  isBotLogin,
  REJECTED_LABEL,
  stripConfirmationBlock,
  SUBMISSION_REVIEW_MARKER,
  sumRecentCost,
  toLedgerItem,
  type LedgerCommentLike,
  type LedgerItemLike,
  type RawGhListItem,
} from './ledger.ts';
import { CONFIRM_MARKER } from './confirm.ts';

const NOW = new Date('2026-12-06T12:00:00Z');

function item(overrides: Partial<LedgerItemLike>): LedgerItemLike {
  return {
    number: 1,
    updatedAt: NOW.toISOString(),
    closedAt: null,
    labels: ['user-submission'],
    comments: [],
    ...overrides,
  };
}

describe('toLedgerItem', () => {
  it('flattens labels to names and comments to authorLogin/body, using the GraphQL login spelling ("github-actions", no [bot] suffix) that gh issue/pr list --json comments actually returns', () => {
    // `gh issue/pr list --json comments` is GraphQL-backed, not the REST API: GraphQL reports the
    // bot's login as "github-actions" with no "[bot]" suffix. A fixture spelled "github-actions[bot]"
    // here would not match what this code actually receives in production.
    const raw: RawGhListItem = {
      number: 7,
      updatedAt: '2026-12-06T10:00:00Z',
      closedAt: null,
      labels: [{ name: 'user-submission' }],
      comments: [{ author: { login: 'github-actions' }, body: 'hi' }],
    };
    expect(toLedgerItem(raw)).toEqual({
      number: 7,
      updatedAt: '2026-12-06T10:00:00Z',
      closedAt: null,
      labels: ['user-submission'],
      comments: [{ authorLogin: 'github-actions', body: 'hi' }],
    });
  });

  it('feeds a real gh-API-shaped payload through toLedgerItem into sumRecentCost end to end', () => {
    // Regression coverage for the real data shape: build the LedgerItemLike via toLedgerItem
    // (not by hand), so a future change to either function's assumptions about the author login
    // spelling is caught here.
    const raw: RawGhListItem = {
      number: 7,
      updatedAt: NOW.toISOString(),
      closedAt: null,
      labels: [{ name: 'user-submission' }],
      comments: [
        { author: { login: 'github-actions' }, body: '<!-- submission-cost usd=1.5000 -->' },
      ],
    };
    expect(sumRecentCost([toLedgerItem(raw)], NOW)).toBeCloseTo(1.5);
  });
});

describe('sumRecentCost', () => {
  it('sums bot-authored cost markers within the last 24h', () => {
    const items: LedgerItemLike[] = [
      item({
        updatedAt: NOW.toISOString(),
        comments: [
          { authorLogin: 'github-actions[bot]', body: '<!-- submission-cost usd=1.5000 -->' },
        ],
      }),
      item({
        number: 2,
        updatedAt: NOW.toISOString(),
        comments: [
          { authorLogin: 'github-actions[bot]', body: '<!-- submission-cost usd=0.2500 -->' },
        ],
      }),
    ];
    expect(sumRecentCost(items, NOW)).toBeCloseTo(1.75);
  });

  it('ignores markers outside the 24h window', () => {
    const stale = new Date(NOW.getTime() - 25 * 60 * 60 * 1000);
    const items: LedgerItemLike[] = [
      item({
        updatedAt: stale.toISOString(),
        comments: [
          { authorLogin: 'github-actions[bot]', body: '<!-- submission-cost usd=5.0000 -->' },
        ],
      }),
    ];
    expect(sumRecentCost(items, NOW)).toBe(0);
  });

  it('sums markers authored under the GraphQL login spelling ("github-actions", no [bot] suffix) -- gh issue/pr list --json comments is GraphQL-backed and reports the bot without the REST suffix', () => {
    const items: LedgerItemLike[] = [
      item({
        comments: [{ authorLogin: 'github-actions', body: '<!-- submission-cost usd=1.5000 -->' }],
      }),
    ];
    expect(sumRecentCost(items, NOW)).toBeCloseTo(1.5);
  });

  it('ignores markers not authored by github-actions[bot] -- a submitter cannot inflate or deflate the ledger', () => {
    const items: LedgerItemLike[] = [
      item({
        comments: [
          { authorLogin: 'some-random-user', body: '<!-- submission-cost usd=99.0000 -->' },
        ],
      }),
    ];
    expect(sumRecentCost(items, NOW)).toBe(0);
  });

  it('ignores comments with no cost marker at all', () => {
    const items: LedgerItemLike[] = [
      item({ comments: [{ authorLogin: 'github-actions[bot]', body: 'just a comment' }] }),
    ];
    expect(sumRecentCost(items, NOW)).toBe(0);
  });
});

describe('exceedsDailyCap', () => {
  it('refuses when spent + per-submission cap would exceed the daily cap', () => {
    expect(exceedsDailyCap(9, 2, 10)).toBe(true);
  });

  it('allows spending exactly up to the daily cap (boundary is inclusive of the cap)', () => {
    expect(exceedsDailyCap(8, 2, 10)).toBe(false);
  });

  it('allows when well under the cap', () => {
    expect(exceedsDailyCap(0, 2, 10)).toBe(false);
  });
});

describe('stripConfirmationBlock', () => {
  it('strips everything from the confirm marker onward', () => {
    const body = `### Löfte\nfoo\n\n${CONFIRM_MARKER}\n- [x] Jag förstår...`;
    expect(stripConfirmationBlock(body)).toBe('### Löfte\nfoo\n\n');
  });

  it('returns the body unchanged when there is no confirm marker', () => {
    expect(stripConfirmationBlock('### Löfte\nfoo')).toBe('### Löfte\nfoo');
  });
});

describe('computeEscapedSubmissionKey', () => {
  function evidenceBody(dokId: string): string {
    return [
      '### Typ av inskick',
      'Nytt belägg för ett befintligt löfte',
      '',
      '### Löfte (länk till löftessidan eller löftets id)',
      'kd-miljardinvesteringar-infrastruktur',
      '',
      '### Källor (en URL eller ett dok_id per rad, högst 5)',
      dokId,
      '',
      '### Övrigt',
      'some notes',
    ].join('\n');
  }

  it('computes the same key regardless of a trailing confirmation block', () => {
    const plain = evidenceBody('HB03123');
    const withConfirm = `${plain}\n\n${CONFIRM_MARKER}\n- [x] Jag förstår att...`;
    expect(computeEscapedSubmissionKey(withConfirm)).toBe(computeEscapedSubmissionKey(plain));
  });

  it('returns null for a body that does not parse into a submission', () => {
    expect(computeEscapedSubmissionKey('not a real submission body at all')).toBeNull();
  });
});

describe('findActiveRejection', () => {
  const key = 'promise=foo dok=BAR123';
  function rejectedItem(closedAt: string, matchingKey = key): LedgerItemLike {
    return item({
      number: 42,
      labels: ['user-submission', REJECTED_LABEL],
      closedAt,
      comments: [
        { authorLogin: 'github-actions[bot]', body: `<!-- submission-key ${matchingKey} -->` },
      ],
    });
  }

  it('refuses a resubmission within 90 days', () => {
    const closed = new Date(NOW.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString();
    expect(findActiveRejection([rejectedItem(closed)], key, NOW)).toEqual({
      number: 42,
      closedAt: closed,
    });
  });

  it('refuses at exactly the 90-day boundary (inclusive)', () => {
    const closed = new Date(NOW.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
    expect(findActiveRejection([rejectedItem(closed)], key, NOW)).not.toBeNull();
  });

  it('does not refuse at 91 days', () => {
    const closed = new Date(NOW.getTime() - 91 * 24 * 60 * 60 * 1000).toISOString();
    expect(findActiveRejection([rejectedItem(closed)], key, NOW)).toBeNull();
  });

  it('ignores an item without the submission-rejected label', () => {
    const closed = new Date(NOW.getTime() - 1 * 24 * 60 * 60 * 1000).toISOString();
    const notRejected = item({
      labels: ['user-submission'],
      closedAt: closed,
      comments: [{ authorLogin: 'github-actions[bot]', body: `<!-- submission-key ${key} -->` }],
    });
    expect(findActiveRejection([notRejected], key, NOW)).toBeNull();
  });

  it('ignores an item that is not closed', () => {
    const open = rejectedItem(NOW.toISOString());
    open.closedAt = null;
    expect(findActiveRejection([open], key, NOW)).toBeNull();
  });

  it('ignores a non-matching key', () => {
    const closed = new Date(NOW.getTime() - 1 * 24 * 60 * 60 * 1000).toISOString();
    expect(findActiveRejection([rejectedItem(closed, 'promise=other dok=X')], key, NOW)).toBeNull();
  });

  it('matches a submission-key marker authored under the GraphQL login spelling ("github-actions", no [bot] suffix)', () => {
    const closed = new Date(NOW.getTime() - 1 * 24 * 60 * 60 * 1000).toISOString();
    const graphqlSpelled = item({
      number: 43,
      labels: ['user-submission', REJECTED_LABEL],
      closedAt: closed,
      comments: [{ authorLogin: 'github-actions', body: `<!-- submission-key ${key} -->` }],
    });
    expect(findActiveRejection([graphqlSpelled], key, NOW)).toEqual({
      number: 43,
      closedAt: closed,
    });
  });

  it("ignores a submission-key marker not authored by the bot -- a submitter could otherwise plant a comment mentioning another submission's key to falsely block it", () => {
    const closed = new Date(NOW.getTime() - 1 * 24 * 60 * 60 * 1000).toISOString();
    const planted = item({
      number: 44,
      labels: ['user-submission', REJECTED_LABEL],
      closedAt: closed,
      comments: [{ authorLogin: 'some-random-user', body: `<!-- submission-key ${key} -->` }],
    });
    expect(findActiveRejection([planted], key, NOW)).toBeNull();
  });
});

describe('isBotLogin', () => {
  it('matches both the REST ("github-actions[bot]") and GraphQL ("github-actions") spellings', () => {
    expect(isBotLogin('github-actions[bot]')).toBe(true);
    expect(isBotLogin('github-actions')).toBe(true);
  });

  it('does not match an unrelated login, including one a submitter could pick to impersonate it', () => {
    expect(isBotLogin('some-random-user')).toBe(false);
    expect(isBotLogin('github-actions-pretender')).toBe(false);
  });
});

describe('countReviewRuns', () => {
  function comment(overrides: Partial<LedgerCommentLike>): LedgerCommentLike {
    return { authorLogin: 'github-actions', body: '', ...overrides };
  }

  it('counts bot comments carrying the submission-review marker', () => {
    const comments = [
      comment({ body: `Some review notes.\n\n${SUBMISSION_REVIEW_MARKER}` }),
      comment({ body: `More review notes.\n\n${SUBMISSION_REVIEW_MARKER}` }),
      comment({ body: 'An unrelated bot comment.' }),
    ];
    expect(countReviewRuns(comments)).toBe(2);
  });

  it('never counts a marker planted by a non-bot commenter', () => {
    const comments = [comment({ authorLogin: 'some-random-user', body: SUBMISSION_REVIEW_MARKER })];
    expect(countReviewRuns(comments)).toBe(0);
  });

  it('matches the REST ("[bot]") bot-login spelling too', () => {
    const comments = [
      comment({ authorLogin: 'github-actions[bot]', body: SUBMISSION_REVIEW_MARKER }),
    ];
    expect(countReviewRuns(comments)).toBe(1);
  });
});
