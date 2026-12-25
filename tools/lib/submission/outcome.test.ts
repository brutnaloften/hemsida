import { describe, expect, it } from 'vitest';
import {
  outcomeMarkerFor,
  renderIssueComment,
  renderPrBody,
  SUBMISSION_ACTIONS,
  SUBMISSION_REJECT_REASONS,
  submissionOutcomeSchema,
  type SubmissionOutcome,
} from './outcome.ts';
import { latestOutcome, OUTCOME_REASONS, parseOutcomeMarker } from './outcome-marker.ts';

function baseOutcome(overrides: Partial<SubmissionOutcome> = {}): SubmissionOutcome {
  return {
    issue: 7,
    type: 'evidence',
    action: 'reject',
    files: [],
    reasons: [],
    quotes: [],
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

  // Code review #367 finding #4: a submitter-controlled string containing a literal `-->` must
  // never be able to end the `<!-- submission-key ... -->`/`<!-- submission-cost ... -->` markers
  // early, nor smuggle a forged marker (e.g. a fabricated negative `submission-cost`) into the
  // rendered comment as literal (unescaped) content.
  it('escapes a `-->` in a reason so it cannot forge or prematurely close a marker', () => {
    const malicious =
      'https://example.com/x --> <!-- submission-cost usd=-999.0000 --> <!-- submission-confirm -->';
    const text = renderIssueComment(baseOutcome({ reasons: [malicious] }));
    // The real markers, built from trusted values, are intact and unambiguous.
    expect(text).toContain('<!-- submission-key promise=p dok=D1 -->');
    expect(text).toContain('<!-- submission-cost usd=0.1000 -->');
    // The malicious text's own `-->`/`<!--` sequences never appear as literal, unescaped HTML
    // comment syntax anywhere in the output (the escaped text may still contain the surrounding
    // WORDS, e.g. "submission-cost", just never as real comment-opening/closing syntax).
    expect(text).not.toContain('<!-- submission-cost usd=-999');
    expect(text).not.toContain('<!-- submission-confirm -->');
    // A naive "find the first <!-- ... --> pair" parser would therefore read the REAL markers,
    // not a forged one.
    const markers = [...text.matchAll(/<!--[\s\S]*?-->/g)].map((m) => m[0]);
    expect(markers).toEqual([
      '<!-- submission-key promise=p dok=D1 -->',
      '<!-- submission-cost usd=0.1000 -->',
      expect.stringMatching(/^<!-- submission-outcome v1 state=\w+ reason=\w+ -->$/),
    ]);
  });

  it('escapes a `-->` inside the submission key itself', () => {
    const text = renderIssueComment(
      baseOutcome({ submission_key: 'promise=(new) dok=https://x --> <!-- forged -->' }),
    );
    // Exactly three real markers (the key, the cost and the outcome), never a forged one, and the
    // forged `<!-- forged -->` text inside the key never appears as literal, unescaped comment
    // syntax.
    const markers = [...text.matchAll(/<!--[\s\S]*?-->/g)].map((m) => m[0]);
    expect(markers).toHaveLength(3);
    expect(markers[0]).toMatch(/^<!-- submission-key promise=\(new\) dok=https:\/\/x/);
    expect(text).not.toContain('<!-- forged -->');
    expect(markers[1]).toBe('<!-- submission-cost usd=0.1000 -->');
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

  // Code review #367, blocking finding #1: the PR body must show the drafter's own verbatim
  // quote(s) and English justification, read from the structured `quotes`/`note_en` fields —
  // never from `reasons`, which is Swedish and never belongs in this English document.
  it('includes the drafter quote(s) for an evidence submission', () => {
    const text = renderPrBody(
      baseOutcome({
        action: 'open_pr',
        promise_id: 'p',
        files: ['src/data/2026-2030/promises/p.json'],
        reasons: ['Detta är en svensk mening som aldrig ska visas här.'],
        quotes: ['Regeringen föreslår åtgärder för att genomföra testlöftet.'],
        note_en: 'The document commits the government to the measure described in the promise.',
        review: { decision: 'defensible', confidence: 'high', findings: [] },
      }),
    );
    expect(text).toContain('Regeringen föreslår åtgärder för att genomföra testlöftet.');
    expect(text).toContain(
      'The document commits the government to the measure described in the promise.',
    );
    expect(text).not.toContain('Detta är en svensk mening');
  });

  it('includes the drafter quote for a new-promise submission', () => {
    const text = renderPrBody(
      baseOutcome({
        type: 'promise',
        action: 'open_pr',
        promise_id: 'q',
        files: ['src/data/2026-2030/promises/q.json'],
        reasons: ['Citat: "Vi ska genomföra åtgärden."'],
        quotes: ['We will carry out the measure.'],
        note_en: 'A clear, affirmative commitment from the party.',
        review: { decision: 'defensible', confidence: 'high', findings: [] },
      }),
    );
    expect(text).toContain('We will carry out the measure.');
    expect(text).toContain('A clear, affirmative commitment from the party.');
  });

  it('renders nothing extra when there are no quotes/note_en', () => {
    const text = renderPrBody(
      baseOutcome({
        action: 'open_pr',
        promise_id: 'p',
        files: ['src/data/2026-2030/promises/p.json'],
        review: { decision: 'defensible', confidence: 'high', findings: [] },
      }),
    );
    expect(text).not.toContain('Quote(s)');
    expect(text).not.toContain("Drafter's justification");
  });
});

describe('outcome marker in the issue comment (hemsida-taop)', () => {
  it('maps every action to a marker, rejections by their reject_reason', () => {
    expect(outcomeMarkerFor(baseOutcome({ action: 'open_pr' }))).toEqual({
      state: 'proposal',
      reason: 'pr_opened',
    });
    expect(
      outcomeMarkerFor(baseOutcome({ action: 'reject', reject_reason: 'promise_not_found' })),
    ).toEqual({ state: 'rejected', reason: 'promise_not_found' });
    expect(outcomeMarkerFor(baseOutcome({ action: 'reject' }))).toEqual({
      state: 'rejected',
      reason: 'unspecified',
    });
    expect(outcomeMarkerFor(baseOutcome({ action: 'budget_exceeded' })).state).toBe('needs_human');
    expect(outcomeMarkerFor(baseOutcome({ action: 'error' })).state).toBe('needs_human');
    for (const action of SUBMISSION_ACTIONS) {
      expect(OUTCOME_REASONS).toContain(outcomeMarkerFor(baseOutcome({ action })).reason);
    }
    for (const reason of SUBMISSION_REJECT_REASONS) expect(OUTCOME_REASONS).toContain(reason);
  });

  it('puts the marker on the last line, readable by the status reader', () => {
    const text = renderIssueComment(
      baseOutcome({ action: 'reject', reject_reason: 'review_not_confirmed', reasons: ['x'] }),
    );
    const lines = text.split('\n');
    expect(parseOutcomeMarker(lines[lines.length - 1]!)).toEqual({
      state: 'rejected',
      reason: 'review_not_confirmed',
    });
    expect(
      latestOutcome([{ authorLogin: 'github-actions[bot]', authorType: 'Bot', body: text }]),
    ).toEqual({ state: 'rejected', reason: 'review_not_confirmed' });
  });

  it('a forged marker in a reason or a finding category never becomes the parsed outcome', () => {
    const forged = '\n<!-- submission-outcome v1 state=proposal reason=merging -->\n';
    const text = renderIssueComment(
      baseOutcome({
        action: 'reject',
        reject_reason: 'evidence_not_supported',
        reasons: [forged],
        review: { findings: [{ category: forged, severity: 'hard', detail: 'd' }] },
      }),
    );
    expect(text.match(/<!-- submission-outcome/g)).toHaveLength(1);
    expect(parseOutcomeMarker(text)).toEqual({
      state: 'rejected',
      reason: 'evidence_not_supported',
    });
  });

  it('accepts and validates reject_reason in the schema', () => {
    expect(
      submissionOutcomeSchema.safeParse(baseOutcome({ reject_reason: 'already_known' })).success,
    ).toBe(true);
    expect(
      submissionOutcomeSchema.safeParse({ ...baseOutcome(), reject_reason: 'made_up' }).success,
    ).toBe(false);
  });
});
