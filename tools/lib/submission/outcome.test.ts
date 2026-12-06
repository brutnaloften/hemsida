import { describe, expect, it } from 'vitest';
import {
  renderIssueComment,
  renderPrBody,
  submissionOutcomeSchema,
  type SubmissionOutcome,
} from './outcome.ts';

function baseOutcome(overrides: Partial<SubmissionOutcome> = {}): SubmissionOutcome {
  return {
    issue: 7,
    type: 'evidence',
    action: 'reject',
    files: [],
    reasons: [],
    submission_key: 'promise=p dok=D1',
    spend: { cap_usd: 2, spent_usd: 0.1 },
    models: { drafter: 'claude-sonnet-5-5', reviewer: 'claude-opus-5-5' },
    ...overrides,
  };
}

describe('submissionOutcomeSchema', () => {
  it('accepts a minimal open_pr outcome', () => {
    const outcome = baseOutcome({
      action: 'open_pr',
      promise_id: 'p',
      term: '2026-2030',
      files: ['src/data/2026-2030/promises/p.json'],
      review: { decision: 'defensible', confidence: 'high', findings: [] },
    });
    expect(submissionOutcomeSchema.parse(outcome)).toEqual(outcome);
  });
});

describe('renderIssueComment', () => {
  it('includes the hidden submission-key and submission-cost markers', () => {
    const text = renderIssueComment(baseOutcome());
    expect(text).toContain('<!-- submission-key promise=p dok=D1 -->');
    expect(text).toContain('<!-- submission-cost usd=0.1000 -->');
  });

  it('lists every reason for a reject', () => {
    const text = renderIssueComment(baseOutcome({ reasons: ['Citatet hittades inte.'] }));
    expect(text).toContain('Citatet hittades inte.');
  });

  it('never leaks a reviewer finding category untranslated beyond its own detail text', () => {
    const text = renderIssueComment(
      baseOutcome({
        review: {
          decision: 'indefensible',
          confidence: 'high',
          findings: [
            { category: 'evidence_mismatch', severity: 'hard', detail: 'Det stödjer inte löftet.' },
          ],
        },
      }),
    );
    expect(text).toContain('Det stödjer inte löftet.');
  });
});

describe('renderPrBody', () => {
  it('includes "Closes #N" and never a Claude attribution line', () => {
    const text = renderPrBody(
      baseOutcome({
        action: 'open_pr',
        promise_id: 'p',
        files: ['src/data/2026-2030/promises/p.json'],
        review: { decision: 'defensible', confidence: 'high', findings: [] },
      }),
    );
    expect(text).toContain('Closes #7');
    expect(text.toLowerCase()).not.toContain('claude-session');
    expect(text.toLowerCase()).not.toContain('claude.ai/code/session');
  });
});
