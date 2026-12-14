import { describe, expect, it } from 'vitest';
import type { StoreDocument } from '../apply-links.ts';
import type {
  RelabelDocument,
  RelabelJudge,
  RelabelJudgeInput,
  RawRelabelResult,
} from '../data-review/retry-judge.ts';
import { createBudget } from '../run-budget.ts';
import {
  candidateFromDoc,
  draftSubmissionEvidenceLabel,
  swedishRejectionReason,
  type DraftSubmissionEvidenceInput,
} from './evidence-draft.ts';

const LONG_TEXT =
  'Riksdagen biföll förslaget om 1 445 000 kronor till fler bostäder i hela landet, enligt utskottets betänkande.';
const GOOD_QUOTE = 'förslaget om 1 445 000 kronor till fler bostäder';

function doc(overrides: Partial<StoreDocument> = {}): StoreDocument {
  return {
    dok_id: 'abc123',
    doktyp: 'bet',
    rm: '2026/27',
    beteckning: 'CU10',
    titel: 'Bostadsfrågor',
    datum: '2026-10-01',
    url: 'https://data.riksdagen.se/dokument/abc123.html',
    ...overrides,
  };
}

function promise(overrides: Partial<DraftSubmissionEvidenceInput['promise']> = {}) {
  return {
    id: 'val2026-x',
    title: 'Bygg fler bostäder',
    description: 'Beskrivning.',
    type: 'legislative',
    baseVerdict: 'unassessed',
    ...overrides,
  };
}

/** A fixed-output judge for deterministic testing: returns whatever document the test gives it,
 * reporting no cost of its own (so `draftSubmissionEvidenceLabel` falls back to the estimate, same
 * as the `claude`/subscription path). */
function fixedJudge(documents: RelabelDocument[], cost_usd?: number): RelabelJudge {
  return {
    kind: 'fake',
    relabel: async (_input: RelabelJudgeInput): Promise<RawRelabelResult> => ({
      documents,
      tokens: 100,
      ...(cost_usd === undefined ? {} : { cost_usd }),
    }),
  };
}

function input(
  overrides: Partial<DraftSubmissionEvidenceInput> = {},
): DraftSubmissionEvidenceInput {
  return {
    promise: promise(),
    doc: doc(),
    text: LONG_TEXT,
    judge: fixedJudge([
      {
        dok_id: 'abc123',
        label: 'match',
        stage: 'definitive',
        confidence: 'high',
        reason_en: 'Supports the promise.',
        quote: GOOD_QUOTE,
      },
    ]),
    model: 'claude-sonnet-5-5',
    linkInstructions: 'Label definitions.',
    verdictRules: 'Verdict rules.',
    budget: createBudget(10),
    ...overrides,
  };
}

describe('candidateFromDoc', () => {
  it('builds a RelabelCandidate at headRelevance full with the designation derived from the StoreDocument', () => {
    const c = candidateFromDoc(doc(), LONG_TEXT);
    expect(c).toEqual({
      dok_id: 'abc123',
      designation: 'Bet. 2026/27:CU10',
      kind: 'bet',
      title: 'Bostadsfrågor',
      date: '2026-10-01',
      headRelevance: 'full',
      documentText: LONG_TEXT,
    });
  });
});

describe('swedishRejectionReason', () => {
  it('maps every reason verifyAndClamp produces to a distinct Swedish sentence', () => {
    const reasons = [
      'labelled no_match',
      'missing from the relabel output',
      'the quote was not found verbatim in the document text',
      'the quote is only 10 characters, short of the minimum 40',
      'confidence medium is below the minimum high',
    ];
    const mapped = reasons.map(swedishRejectionReason);
    expect(new Set(mapped).size).toBe(reasons.length);
    for (const sv of mapped) expect(sv.length).toBeGreaterThan(0);
  });

  it('falls back to a generic sentence for an unrecognized reason', () => {
    expect(swedishRejectionReason('some new reason text')).toMatch(/kunde inte verifieras/i);
  });
});

describe('draftSubmissionEvidenceLabel', () => {
  it('yields kept for a match with a verbatim quote at high confidence', async () => {
    const outcome = await draftSubmissionEvidenceLabel(input());
    expect(outcome.kind).toBe('kept');
    if (outcome.kind === 'kept') {
      expect(outcome.label.dok_id).toBe('abc123');
      expect(outcome.label.relevance).toBe('full');
    }
  });

  it('yields rejected with a Swedish reason for a paraphrased (unverifiable) quote', async () => {
    const outcome = await draftSubmissionEvidenceLabel(
      input({
        judge: fixedJudge([
          {
            dok_id: 'abc123',
            label: 'match',
            stage: 'definitive',
            confidence: 'high',
            reason_en: 'Supports the promise.',
            quote: 'This is a paraphrase of what the document says, not a verbatim quote at all.',
          },
        ]),
      }),
    );
    expect(outcome.kind).toBe('rejected');
    if (outcome.kind === 'rejected') {
      expect(outcome.reason_en).toBe('the quote was not found verbatim in the document text');
      expect(outcome.reason_sv).toMatch(/citat/i);
    }
  });

  it('yields rejected with a Swedish reason for a quote shorter than 40 characters', async () => {
    const outcome = await draftSubmissionEvidenceLabel(
      input({
        judge: fixedJudge([
          {
            dok_id: 'abc123',
            label: 'match',
            stage: 'definitive',
            confidence: 'high',
            reason_en: 'Supports the promise.',
            quote: 'Riksdagen biföll förslaget',
          },
        ]),
      }),
    );
    expect(outcome.kind).toBe('rejected');
    if (outcome.kind === 'rejected') {
      expect(outcome.reason_en).toMatch(/short of the minimum 40/);
      expect(outcome.reason_sv).toMatch(/för kort/i);
    }
  });

  it('yields rejected with a Swedish reason for medium confidence (bar is high)', async () => {
    const outcome = await draftSubmissionEvidenceLabel(
      input({
        judge: fixedJudge([
          {
            dok_id: 'abc123',
            label: 'match',
            stage: 'definitive',
            confidence: 'medium',
            reason_en: 'Supports the promise.',
            quote: GOOD_QUOTE,
          },
        ]),
      }),
    );
    expect(outcome.kind).toBe('rejected');
    if (outcome.kind === 'rejected') {
      expect(outcome.reason_en).toMatch(/confidence medium is below the minimum high/);
    }
  });

  it('yields rejected with a Swedish reason for no_match', async () => {
    const outcome = await draftSubmissionEvidenceLabel(
      input({
        judge: fixedJudge([
          {
            dok_id: 'abc123',
            label: 'no_match',
            stage: 'definitive',
            confidence: 'high',
            reason_en: 'Not relevant.',
            quote: '',
          },
        ]),
      }),
    );
    expect(outcome.kind).toBe('rejected');
    if (outcome.kind === 'rejected') expect(outcome.reason_en).toBe('labelled no_match');
  });

  it('yields contradicts without affecting the promise verdict path (handled by the caller)', async () => {
    const outcome = await draftSubmissionEvidenceLabel(
      input({
        judge: fixedJudge([
          {
            dok_id: 'abc123',
            label: 'contradicts',
            stage: 'preparatory',
            confidence: 'high',
            reason_en: 'Cuts the promised funding.',
            quote: '',
          },
        ]),
      }),
    );
    expect(outcome.kind).toBe('contradicts');
    if (outcome.kind === 'contradicts') expect(outcome.label.dok_id).toBe('abc123');
  });

  it('yields rejected, not contradicts, for a contradicts label below high confidence (bar is high)', async () => {
    // An already-assessed promise (not unassessed): the worry this guards against is a bad
    // low-confidence contradiction landing on a promise that already has a real verdict.
    const outcome = await draftSubmissionEvidenceLabel(
      input({
        promise: promise({ baseVerdict: 'fulfilled' }),
        judge: fixedJudge([
          {
            dok_id: 'abc123',
            label: 'contradicts',
            stage: 'preparatory',
            confidence: 'medium',
            reason_en: 'Cuts the promised funding.',
            quote: '',
          },
        ]),
      }),
    );
    expect(outcome.kind).toBe('rejected');
    if (outcome.kind === 'rejected') {
      expect(outcome.reason_en).toMatch(/confidence medium is below the minimum high/);
      expect(outcome.reason_sv).toMatch(/inte säker nog/i);
    }
  });

  it('yields failed, distinct from rejected, when the judge throws', async () => {
    const judge: RelabelJudge = {
      kind: 'fake',
      relabel: async () => {
        throw new Error('503 overloaded');
      },
    };
    const outcome = await draftSubmissionEvidenceLabel(input({ judge }));
    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') expect(outcome.reason).toMatch(/503 overloaded/);
  });

  it('refuses without calling the judge when the pre-send estimate exceeds the remaining budget', async () => {
    let called = false;
    const judge: RelabelJudge = {
      kind: 'fake',
      relabel: async () => {
        called = true;
        return { documents: [], tokens: 0 };
      },
    };
    const outcome = await draftSubmissionEvidenceLabel(
      input({ judge, budget: createBudget(0.0000001) }),
    );
    expect(outcome.kind).toBe('budget_exceeded');
    expect(called).toBe(false);
  });

  it('records real spend on the budget when the judge reports a cost', async () => {
    const budget = createBudget(10);
    await draftSubmissionEvidenceLabel(
      input({
        budget,
        judge: fixedJudge(
          [
            {
              dok_id: 'abc123',
              label: 'match',
              stage: 'definitive',
              confidence: 'high',
              reason_en: 'Supports the promise.',
              quote: GOOD_QUOTE,
            },
          ],
          0.01,
        ),
      }),
    );
    expect(budget.summary().spent_usd).toBeCloseTo(0.01, 5);
  });

  it('records the real over-cap cost via recordRegardless (not silently dropped) when the judge succeeds but its real cost overruns Budget.record (hemsida-50gr)', async () => {
    const budget = createBudget(5);
    const outcome = await draftSubmissionEvidenceLabel(
      input({
        budget,
        // Far above the $5 cap (plus the default $0.05 tolerance), so `budget.record` throws
        // inside `recordSpend`, which must fall back to `recordRegardless` rather than drop it.
        judge: fixedJudge(
          [
            {
              dok_id: 'abc123',
              label: 'match',
              stage: 'definitive',
              confidence: 'high',
              reason_en: 'Supports the promise.',
              quote: GOOD_QUOTE,
            },
          ],
          100,
        ),
      }),
    );
    expect(outcome.kind).toBe('kept');
    const summary = budget.summary();
    expect(summary.spent_usd).toBe(100);
    expect(
      summary.entries.some((e) => e.step === 'submission-evidence-relabel' && e.cost_usd === 100),
    ).toBe(true);
  });
});
