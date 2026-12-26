import { describe, expect, it } from 'vitest';
import {
  assertNotAmbiguousModelAlias,
  canonicalModelId,
  createApiRelabelJudge,
  createFakeRelabelJudge,
  createRelabelJudge,
  MIN_QUOTE_LENGTH,
  parseApiRelabelJudgement,
  quoteFoundInText,
  RelabelJudgementError,
  verifyAndClamp,
  type RelabelDocument,
  parseClaudeRelabelJudgement,
} from './retry-judge.ts';
import type { RelabelCandidate, RelabelInput, RelabelStage } from './types.ts';
import { isTransientJudgeError } from '../link/judge.ts';

const LONG_TEXT =
  'Riksdagen biföll förslaget om 1 445 000 kronor till fler bostäder i hela landet, enligt utskottets betänkande.';
// A quote copied verbatim from LONG_TEXT, well over MIN_QUOTE_LENGTH (40) characters.
const GOOD_QUOTE = 'förslaget om 1 445 000 kronor till fler bostäder';

function candidate(overrides: Partial<RelabelCandidate> = {}): RelabelCandidate {
  return {
    dok_id: 'abc123',
    designation: 'Bet. 2026/27:CU10',
    kind: 'bet',
    title: 'Bostadsfrågor',
    date: '2026-10-01',
    headRelevance: 'full',
    documentText: LONG_TEXT,
    ...overrides,
  };
}

function doc(overrides: Partial<RelabelDocument> = {}): RelabelDocument {
  return {
    dok_id: 'abc123',
    label: 'match',
    stage: 'definitive',
    confidence: 'high',
    reason_en: 'Supports the promise.',
    quote: GOOD_QUOTE,
    ...overrides,
  };
}

function input(overrides: Partial<RelabelInput> = {}): RelabelInput {
  return {
    promise: {
      id: 'val2026-x',
      title: 'Bygg fler bostäder',
      type: 'legislative',
      description: 'Beskrivning.',
      baseVerdict: 'unassessed',
    },
    candidates: [candidate()],
    objections: [],
    ...overrides,
  };
}

describe('canonicalModelId provider prefix, suffixes and invisible characters', () => {
  it('treats a provider-prefixed, doubly suffixed or zero-width-padded id as the same model', () => {
    for (const id of [
      'anthropic/claude-opus-5-5',
      'claude-opus-5-5[1m][1m]',
      'claude-opus-5-5\u200b',
    ]) {
      expect(canonicalModelId(id)).toBe('claude-opus-5-5');
    }
  });

  it.each(['anthropic/default', 'default\u200b', 'default[1m][1m]'])(
    'refuses %j as an ambiguous alias',
    (id) => {
      expect(() => assertNotAmbiguousModelAlias(id, 'relabel')).toThrow(/is an alias/);
    },
  );
});

describe('quoteFoundInText', () => {
  it('rejects a number quote cut off at a decimal separator inside a longer number', () => {
    const text = 'Regeringen avsätter för perioden sammanlagt upp till 15,5 miljarder kronor.';
    const quote = 'Regeringen avsätter för perioden sammanlagt upp till 15,';
    expect(quoteFoundInText(quote, text)).toBe(false);
    const leading = ',5 miljarder kronor under de kommande åren till vägar.';
    expect(
      quoteFoundInText(
        leading,
        'sammanlagt 15,5 miljarder kronor under de kommande åren till vägar.',
      ),
    ).toBe(false);
  });

  it('accepts a number quote ending in a comma that is ordinary punctuation', () => {
    const quote = 'Regeringen avsätter för perioden sammanlagt upp till 15,';
    expect(quoteFoundInText(quote, `${quote} vilket redovisas nedan.`)).toBe(true);
  });

  it('finds an exact substring at least MIN_QUOTE_LENGTH long', () => {
    expect(quoteFoundInText(GOOD_QUOTE, LONG_TEXT)).toBe(true);
    expect(GOOD_QUOTE.length).toBeGreaterThanOrEqual(MIN_QUOTE_LENGTH);
  });

  it('is insensitive to whitespace differences', () => {
    const text = 'Riksdagen   biföll\nförslaget om fler bostäder i hela landet enligt betänkandet.';
    expect(quoteFoundInText('biföll förslaget om fler bostäder i hela landet', text)).toBe(true);
  });

  it('matches a thousands amount re-spaced by extraction (space grouping only)', () => {
    const text = 'Anslaget höjs med 1 445 000 kronor för budgetåret enligt förslaget nedan.';
    // The quote has the amount concatenated (no spaces); the text has it space-grouped.
    const quote = 'höjs med 1445000 kronor för budgetåret enligt förslaget';
    expect(quoteFoundInText(quote, text)).toBe(true);
  });

  it('rejects a quote not present in the text', () => {
    expect(
      quoteFoundInText(
        'this text is nowhere in the document at all, not even a little bit',
        LONG_TEXT,
      ),
    ).toBe(false);
  });

  it('rejects an empty quote', () => {
    expect(quoteFoundInText('', LONG_TEXT)).toBe(false);
  });

  it('rejects a quote shorter than MIN_QUOTE_LENGTH even if it is a real substring', () => {
    // "Riksdagen" alone is a genuine substring of LONG_TEXT, but far too short to establish a label
    // on its own (code review round 1: a one-word quote verified against almost any document).
    expect(quoteFoundInText('Riksdagen', LONG_TEXT)).toBe(false);
  });

  // Code review round 1 on this bead: the original normalizer stripped ANY punctuation between
  // digits (comma included), which let genuinely different Swedish numbers compare equal. A comma
  // is always the DECIMAL separator in Swedish, never a thousands one, so it must never be touched.
  describe('never conflates different numbers (code review round 1 repro cases)', () => {
    it('"15 miljarder" does not verify against "1,5 miljarder"', () => {
      const text = 'Regeringen föreslår en satsning på 1,5 miljarder kronor över tre år framöver.';
      const quote = 'en satsning på 15 miljarder kronor över tre år framöver';
      expect(quoteFoundInText(quote, text)).toBe(false);
    });

    it('"1000" does not verify against "1,000"', () => {
      const text = 'Beloppet uppgår enligt förslaget till 1,000 kronor per hushåll och månad.';
      const quote = 'Beloppet uppgår enligt förslaget till 1000 kronor per hushåll och månad';
      expect(quoteFoundInText(quote, text)).toBe(false);
    });

    it('a quote spanning a year and an unrelated amount does not verify against their concatenation', () => {
      const text = 'Satsningen beskrivs i budgeten för år 2023, 15 miljoner kronor har avsatts.';
      const quote = 'Satsningen beskrivs i budgeten för år 202315 miljoner kronor har avsatts';
      expect(quoteFoundInText(quote, text)).toBe(false);
    });
  });

  // Code review round 3 on this bead.
  describe('round 3 repro cases', () => {
    it('padding cannot inflate a too-short quote past MIN_QUOTE_LENGTH', () => {
      const text = 'Riksdagen avslog förslaget.';
      expect(quoteFoundInText('Riksdagen' + ' '.repeat(40), text)).toBe(false);
      expect(quoteFoundInText('Riksdagen' + '\n'.repeat(40), text)).toBe(false);
      expect(quoteFoundInText('Riksdagen' + ' '.repeat(40), text)).toBe(false);
    });

    it('a 40+ char quote does not verify against a longer number it is only a tail/substring of', () => {
      const text =
        'Regeringen föreslår att 0,15 miljarder kronor till försvaret under år 2024 avsätts.';
      const quote = '15 miljarder kronor till försvaret under år 2024';
      expect(quote.length).toBeGreaterThanOrEqual(40);
      expect(quoteFoundInText(quote, text)).toBe(false);
    });

    it('a 40+ char quote does not verify against a larger thousands-grouped number containing it', () => {
      const text = 'Anslaget höjs med 1 500 miljoner kronor enligt förslaget i propositionen.';
      const quote = '500 miljoner kronor enligt förslaget i propositionen';
      expect(quote.length).toBeGreaterThanOrEqual(40);
      expect(quoteFoundInText(quote, text)).toBe(false);
    });

    it('still matches a genuine amount at a real word/number boundary', () => {
      const text = 'Anslaget höjs med 500 miljoner kronor enligt förslaget i propositionen.';
      const quote = '500 miljoner kronor enligt förslaget i propositionen';
      expect(quoteFoundInText(quote, text)).toBe(true);
    });
  });

  // Code review round 4 on this bead: the round-3 digit-adjacency fix itself over-rejected.
  describe('round 4 repro cases', () => {
    it('a quote ending at a number right before a sentence-final period still matches', () => {
      const text =
        'Regeringen föreslår en ökad satsning på försvaret under år 2024. Vidare föreslås andra åtgärder.';
      const quote = 'en ökad satsning på försvaret under år 2024';
      expect(quote.length).toBeGreaterThanOrEqual(40);
      expect(quoteFoundInText(quote, text)).toBe(true);
    });

    it('a quote ending at a number right before a comma-then-clause still matches', () => {
      const text =
        'Riksdagen antog propositionen under hösten år 2024, vilket innebär nya regler för alla.';
      const quote = 'antog propositionen under hösten år 2024';
      expect(quote.length).toBeGreaterThanOrEqual(40);
      expect(quoteFoundInText(quote, text)).toBe(true);
    });

    it('still rejects a quote that really is mid-decimal (digit on the far side of the period)', () => {
      const text =
        'Beloppet uppgår enligt förslaget i sin helhet till 2024.5 miljoner kronor idag.';
      const quote = 'uppgår enligt förslaget i sin helhet till 2024';
      expect(quote.length).toBeGreaterThanOrEqual(40);
      expect(quoteFoundInText(quote, text)).toBe(false);
    });

    it('still rejects a quote that really is mid-decimal (digit on the far side of a decimal comma)', () => {
      const text = 'Beloppet uppgår enligt förslaget i sin helhet till 15,5 miljarder kronor idag.';
      const quote = 'uppgår enligt förslaget i sin helhet till 15';
      expect(quote.length).toBeGreaterThanOrEqual(40);
      expect(quoteFoundInText(quote, text)).toBe(false);
    });

    it('merges a thousands grouping even when immediately followed by a unit with no space ("500kr")', () => {
      const text = 'Beloppet höjs enligt förslaget nedan med 1 500kr per invånare och månad i år.';
      // The quote has the amount concatenated with its unit (no space); the text has it space-grouped.
      const quote = 'höjs enligt förslaget nedan med 1500kr per invånare och månad i år';
      expect(quoteFoundInText(quote, text)).toBe(true);
    });

    it('does NOT let "500kr" verify against a larger "1 500kr" via the same merge', () => {
      const text =
        'Beloppet höjs enligt förslaget nedan med 1 500kr per invånare och månad under hela riket.';
      const quote = '500kr per invånare och månad under hela riket';
      expect(quote.length).toBeGreaterThanOrEqual(40);
      expect(quoteFoundInText(quote, text)).toBe(false);
    });
  });
});

describe('verifyAndClamp', () => {
  it('keeps a match on a head-full document at full when the quote verifies', () => {
    const result = verifyAndClamp([doc()], [candidate({ headRelevance: 'full' })], {
      minConfidence: 'medium',
    });
    expect(result.kept).toEqual([
      {
        dok_id: 'abc123',
        relevance: 'full',
        stage: 'definitive',
        confidence: 'high',
        note_en: 'Supports the promise.',
      },
    ]);
    expect(result.dropped).toEqual([]);
  });

  it('clamps a match on a head-partial document down to partial, never upgrading', () => {
    const result = verifyAndClamp(
      [doc({ label: 'match' })],
      [candidate({ headRelevance: 'partial' })],
      {
        minConfidence: 'medium',
      },
    );
    expect(result.kept).toEqual([
      {
        dok_id: 'abc123',
        relevance: 'partial',
        stage: 'definitive',
        confidence: 'high',
        note_en: 'Supports the promise.',
      },
    ]);
  });

  it('keeps a partial on a head-full document at partial (never re-promoted)', () => {
    const result = verifyAndClamp(
      [doc({ label: 'partial' })],
      [candidate({ headRelevance: 'full' })],
      { minConfidence: 'medium' },
    );
    expect(result.kept[0]?.relevance).toBe('partial');
  });

  it('clamps a reported stage down to the head stage, never promoting it', () => {
    const result = verifyAndClamp(
      [doc({ stage: 'definitive' })],
      [candidate({ headStage: 'preparatory' })],
      { minConfidence: 'medium' },
    );
    expect(result.kept[0]?.stage).toBe('preparatory');
  });

  it('keeps a reported stage at or below the head stage unchanged', () => {
    const result = verifyAndClamp(
      [doc({ stage: 'background' })],
      [candidate({ headStage: 'preparatory' })],
      { minConfidence: 'medium' },
    );
    expect(result.kept[0]?.stage).toBe('background');
  });

  it('falls back to a kind-derived stage ceiling when the candidate has no head stage at all (round 3)', () => {
    // candidate()'s kind is 'bet', whose derived ceiling is 'definitive' itself, so this stays
    // unclamped...
    const bet = verifyAndClamp([doc({ stage: 'definitive' })], [candidate()], {
      minConfidence: 'medium',
    });
    expect(bet.kept[0]?.stage).toBe('definitive');

    // ...but a non-'bet' kind (e.g. 'prop') has a 'preparatory' ceiling, so a reported 'definitive'
    // IS clamped even with no explicit headStage (code review round 3: before this fix, clampStage
    // had no real effect at all, since no caller sets headStage today).
    const prop = verifyAndClamp([doc({ stage: 'definitive' })], [candidate({ kind: 'prop' })], {
      minConfidence: 'medium',
    });
    expect(prop.kept[0]?.stage).toBe('preparatory');
  });

  it('drops a document whose quote is not found verbatim, and lists it in quote_failures', () => {
    const result = verifyAndClamp(
      [doc({ quote: 'something that is not in the text at all, not even a little bit of it' })],
      [candidate()],
      { minConfidence: 'medium' },
    );
    expect(result.kept).toEqual([]);
    expect(result.quote_failures).toEqual(['abc123']);
    expect(result.dropped).toEqual([
      { dok_id: 'abc123', reason: 'the quote was not found verbatim in the document text' },
    ]);
  });

  it('drops a match/partial document whose quote is shorter than MIN_QUOTE_LENGTH, with its own reason', () => {
    const result = verifyAndClamp([doc({ quote: 'Riksdagen' })], [candidate()], {
      minConfidence: 'medium',
    });
    expect(result.kept).toEqual([]);
    expect(result.quote_failures).toEqual(['abc123']);
    expect(result.dropped).toEqual([
      { dok_id: 'abc123', reason: 'the quote is only 9 characters, short of the minimum 40' },
    ]);
  });

  it('matches a quote even with whitespace/thousands-spacing differences from the stored text', () => {
    const result = verifyAndClamp(
      [doc({ quote: 'enligt förslaget nedan 1445000 kronor för hela riket och landets framtid' })],
      [
        candidate({
          documentText:
            'Beloppet är enligt förslaget nedan 1 445 000 kronor för hela riket och landets framtid.',
        }),
      ],
      { minConfidence: 'medium' },
    );
    expect(result.kept).toHaveLength(1);
    expect(result.quote_failures).toEqual([]);
  });

  it('drops a document missing from the model output entirely', () => {
    const result = verifyAndClamp([], [candidate(), candidate({ dok_id: 'other' })], {
      minConfidence: 'medium',
    });
    expect(result.kept).toEqual([]);
    expect(result.dropped).toEqual([
      { dok_id: 'abc123', reason: 'missing from the relabel output' },
      { dok_id: 'other', reason: 'missing from the relabel output' },
    ]);
  });

  it('ignores a dok_id that is not one of the candidates', () => {
    const result = verifyAndClamp([doc({ dok_id: 'unknown-doc' })], [candidate()], {
      minConfidence: 'medium',
    });
    expect(result.ignored).toEqual(['unknown-doc']);
    expect(result.kept).toEqual([]);
    // The real candidate is still reported missing, since the model never answered for it.
    expect(result.dropped).toEqual([
      { dok_id: 'abc123', reason: 'missing from the relabel output' },
    ]);
  });

  it('reports a duplicate dok_id rather than silently skipping it', () => {
    const result = verifyAndClamp(
      [doc(), doc({ reason_en: 'a second, different answer' })],
      [candidate()],
      { minConfidence: 'medium' },
    );
    expect(result.duplicates).toEqual(['abc123']);
    // The first entry for the id still wins.
    expect(result.kept).toEqual([
      {
        dok_id: 'abc123',
        relevance: 'full',
        stage: 'definitive',
        confidence: 'high',
        note_en: 'Supports the promise.',
      },
    ]);
  });

  it('drops a label below the minimum confidence', () => {
    const result = verifyAndClamp([doc({ confidence: 'low' })], [candidate()], {
      minConfidence: 'medium',
    });
    expect(result.kept).toEqual([]);
    expect(result.dropped).toEqual([
      { dok_id: 'abc123', reason: 'confidence low is below the minimum medium' },
    ]);
  });

  it('keeps a label at exactly the minimum confidence', () => {
    const result = verifyAndClamp([doc({ confidence: 'medium' })], [candidate()], {
      minConfidence: 'medium',
    });
    expect(result.kept).toHaveLength(1);
  });

  it('drops a no_match document with a plain reason', () => {
    const result = verifyAndClamp([doc({ label: 'no_match', quote: '' })], [candidate()], {
      minConfidence: 'medium',
    });
    expect(result.dropped).toEqual([{ dok_id: 'abc123', reason: 'labelled no_match' }]);
    expect(result.contradicts).toEqual([]);
  });

  it('drops a contradicts document from kept evidence but always surfaces it, never hidden', () => {
    const result = verifyAndClamp(
      [doc({ label: 'contradicts', quote: '', reason_en: 'Works against the promise.' })],
      [candidate()],
      { minConfidence: 'medium' },
    );
    expect(result.kept).toEqual([]);
    expect(result.dropped).toEqual([]);
    expect(result.contradicts).toEqual([
      { dok_id: 'abc123', reason: 'Works against the promise.' },
    ]);
  });

  it('surfaces a contradicts label as contradicts even at low confidence, never folded into dropped', () => {
    const result = verifyAndClamp(
      [
        doc({
          label: 'contradicts',
          quote: '',
          confidence: 'low',
          reason_en: 'Works against the promise, low confidence.',
        }),
      ],
      [candidate()],
      { minConfidence: 'medium' },
    );
    expect(result.contradicts).toEqual([
      { dok_id: 'abc123', reason: 'Works against the promise, low confidence.' },
    ]);
    expect(result.dropped).toEqual([]);
  });

  // Deterministic, seeded PRNG (mulberry32) so a failure is reproducible rather than flaky.
  function mulberry32(seed: number): () => number {
    let a = seed;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('property: kept is always a subset of candidates, relevance/stage never exceed head, nothing is silently dropped', () => {
    const rnd = mulberry32(20261205);
    const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rnd() * arr.length)]!;

    const relevances: Array<RelabelCandidate['headRelevance']> = ['full', 'partial'];
    const stages: RelabelStage[] = ['definitive', 'preparatory', 'background'];
    const labels: RelabelDocument['label'][] = ['match', 'partial', 'contradicts', 'no_match'];
    const confidences: RelabelDocument['confidence'][] = ['high', 'medium', 'low'];
    const relevanceRank = { full: 1, partial: 0 } as const;
    const stageRank = { definitive: 2, preparatory: 1, background: 0 } as const;

    for (let i = 0; i < 500; i++) {
      const candidates = Array.from({ length: 3 }, (_, n) =>
        candidate({
          dok_id: `d${n}`,
          headRelevance: pick(relevances),
          headStage: rnd() > 0.3 ? pick(stages) : undefined,
          documentText: `document text number ${n} with some filler content that is long enough to hold a real quote.`,
        }),
      );

      // Sometimes duplicate an entry, sometimes add an entry for an id that is not a candidate.
      let documents = candidates
        .filter(() => rnd() > 0.2) // sometimes a document is omitted entirely
        .map((c) => {
          const label = pick(labels);
          const r = rnd();
          const quote =
            label === 'match' || label === 'partial'
              ? r < 0.25
                ? c.documentText.slice(0, 20) // a real substring, but too short to verify
                : r < 0.5
                  ? c.documentText.slice(0, 55) // a real, long-enough substring
                  : 'a quote that will never be found in the text, long enough to try'
              : '';
          return doc({
            dok_id: c.dok_id,
            label,
            quote,
            confidence: pick(confidences),
            stage: pick(stages),
          });
        });
      if (documents.length && rnd() > 0.7) documents = [...documents, documents[0]!]; // duplicate
      if (rnd() > 0.7) documents = [...documents, doc({ dok_id: 'not-a-candidate' })]; // unknown id

      const result = verifyAndClamp(documents, candidates, { minConfidence: 'medium' });
      const byId = new Map(candidates.map((c) => [c.dok_id, c]));

      for (const k of result.kept) {
        const c = byId.get(k.dok_id);
        expect(c).toBeDefined();
        expect(relevanceRank[k.relevance]).toBeLessThanOrEqual(relevanceRank[c!.headRelevance]);
        if (k.stage !== undefined && c!.headStage !== undefined) {
          expect(stageRank[k.stage]).toBeLessThanOrEqual(stageRank[c!.headStage]);
        }
      }

      // Every candidate ends up in exactly one of kept/dropped/contradicts (never silently nowhere),
      // unless it was never answered for at all, in which case it is "missing" in dropped too.
      const accountedFor = new Set([
        ...result.kept.map((k) => k.dok_id),
        ...result.dropped.map((d) => d.dok_id),
        ...result.contradicts.map((d) => d.dok_id),
      ]);
      for (const c of candidates) expect(accountedFor.has(c.dok_id)).toBe(true);
    }
  });
});

describe('parseApiRelabelJudgement', () => {
  it('parses a valid reply', () => {
    const result = parseApiRelabelJudgement(
      {
        content: [
          {
            type: 'tool_use',
            name: 'relabel',
            input: {
              documents: [
                {
                  dok_id: 'abc123',
                  label: 'match',
                  stage: 'definitive',
                  confidence: 'high',
                  reason_en: 'ok',
                  quote: GOOD_QUOTE,
                },
              ],
            },
          },
        ],
        usage: { input_tokens: 10, output_tokens: 10 },
      },
      'claude-sonnet-5-5',
    );
    expect(result.documents).toHaveLength(1);
    expect(result.cost_usd).toBeGreaterThan(0);
  });

  it('throws when the model never calls the tool, still carrying real cost', () => {
    try {
      parseApiRelabelJudgement(
        { content: [{ type: 'text' }], usage: { input_tokens: 100, output_tokens: 50 } },
        'claude-sonnet-5-5',
      );
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RelabelJudgementError);
      expect((err as RelabelJudgementError).cost_usd).toBeGreaterThan(0);
      expect((err as Error).message).toMatch(/did not call the `relabel` tool/);
    }
  });

  it('throws on invalid tool input, still carrying real cost', () => {
    try {
      parseApiRelabelJudgement(
        {
          content: [{ type: 'tool_use', name: 'relabel', input: { documents: 'nope' } }],
          usage: { input_tokens: 10, output_tokens: 10 },
        },
        'claude-sonnet-5-5',
      );
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RelabelJudgementError);
      expect((err as RelabelJudgementError).cost_usd).toBeGreaterThan(0);
    }
  });

  it('rejects a match document with an empty quote at the schema level', () => {
    try {
      parseApiRelabelJudgement(
        {
          content: [
            {
              type: 'tool_use',
              name: 'relabel',
              input: {
                documents: [
                  {
                    dok_id: 'abc123',
                    label: 'match',
                    stage: 'definitive',
                    confidence: 'high',
                    reason_en: 'ok',
                    quote: '',
                  },
                ],
              },
            },
          ],
          usage: { input_tokens: 10, output_tokens: 10 },
        },
        'claude-sonnet-5-5',
      );
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RelabelJudgementError);
    }
  });
});

describe('createApiRelabelJudge', () => {
  it('uses tool_choice auto with a strict tool and instructs the model to always call it', async () => {
    let capturedRequest: Record<string, unknown> | undefined;
    const create = async (req: Record<string, unknown>) => {
      capturedRequest = req;
      return {
        content: [
          {
            type: 'tool_use',
            name: 'relabel',
            input: { documents: [] },
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    };
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiRelabelJudge('claude-sonnet-5-5', stub);
    const res = await judge.relabel({ instructions: 'be a producer', input: input() });
    expect(capturedRequest?.tool_choice).toEqual({ type: 'auto' });
    const tools = capturedRequest?.tools as Array<{ name: string; strict?: boolean }>;
    expect(tools[0]?.name).toBe('relabel');
    expect(tools[0]?.strict).toBe(true);
    expect(capturedRequest?.system).toMatch(/always call/i);
    expect(res.documents).toEqual([]);
  });

  it('sends a caller-supplied userMessage verbatim instead of buildRelabelUserMessage (epic hemsida-fngu S-3)', async () => {
    let capturedRequest: Record<string, unknown> | undefined;
    const create = async (req: Record<string, unknown>) => {
      capturedRequest = req;
      return {
        content: [{ type: 'tool_use', name: 'relabel', input: { documents: [] } }],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    };
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiRelabelJudge('claude-sonnet-5-5', stub);
    await judge.relabel({
      instructions: 'be a producer',
      input: input(),
      userMessage: 'a one-document submission prompt',
    });
    const messages = capturedRequest?.messages as Array<{ content: string }>;
    expect(messages[0]?.content).toBe('a one-document submission prompt');
    expect(messages[0]?.content).not.toMatch(/Head relevance/);
  });
});

describe('createFakeRelabelJudge', () => {
  it('labels no_match a document named in a hard objection, keeps the rest at head relevance', async () => {
    const judge = createFakeRelabelJudge();
    const objectedCandidate = candidate({ dok_id: 'objected', designation: 'Bet. 2026/27:CU10' });
    const keptCandidate = candidate({
      dok_id: 'kept',
      designation: 'Prop. 2026/27:50',
      headRelevance: 'partial',
      documentText:
        'Some long enough document text for the partial candidate, well past forty characters.',
    });
    const res = await judge.relabel({
      instructions: 'x',
      input: input({
        candidates: [objectedCandidate, keptCandidate],
        objections: [
          {
            category: 'false_decision_claim',
            detail: 'objection',
            designation: 'Bet. 2026/27:CU10',
          },
        ],
      }),
    });
    const objected = res.documents.find((d) => d.dok_id === 'objected');
    const kept = res.documents.find((d) => d.dok_id === 'kept');
    expect(objected?.label).toBe('no_match');
    expect(objected?.quote).toBe('');
    expect(kept?.label).toBe('partial');
    expect(kept?.confidence).toBe('high');
    expect(kept?.quote).toBe(keptCandidate.documentText.slice(0, 60));
  });

  it('is deterministic (same input, same output)', async () => {
    const judge = createFakeRelabelJudge();
    const a = await judge.relabel({ instructions: 'x', input: input() });
    const b = await judge.relabel({ instructions: 'x', input: input() });
    expect(a.documents).toEqual(b.documents);
  });

  it('accepts an optional userMessage override without changing the labelled documents (epic hemsida-fngu S-3)', async () => {
    const judge = createFakeRelabelJudge();
    const withoutOverride = await judge.relabel({ instructions: 'x', input: input() });
    const withOverride = await judge.relabel({
      instructions: 'x',
      input: input(),
      userMessage: 'short',
    });
    expect(withOverride.documents).toEqual(withoutOverride.documents);
    // The token estimate is derived from the actual message sent, so a much shorter override
    // message produces a smaller estimate than the default rendering.
    expect(withOverride.tokens).toBeLessThan(withoutOverride.tokens);
  });
});

describe('canonicalModelId', () => {
  it('lowercases and trims', () => {
    expect(canonicalModelId(' Claude-Opus-5-5 ')).toBe(canonicalModelId('claude-opus-5-5'));
  });

  it('de-aliases a bare Agent SDK alias to the full id', () => {
    expect(canonicalModelId('opus')).toBe(canonicalModelId('claude-opus-5-5'));
    expect(canonicalModelId('sonnet')).toBe(canonicalModelId('claude-sonnet-5-5'));
  });

  it('strips a trailing dated snapshot suffix', () => {
    expect(canonicalModelId('claude-opus-5-5-20261101')).toBe(canonicalModelId('claude-opus-5-5'));
  });

  it('strips a trailing context-window suffix (round 3)', () => {
    expect(canonicalModelId('claude-opus-5-5[1m]')).toBe(canonicalModelId('claude-opus-5-5'));
    expect(canonicalModelId('opus[1m]')).toBe(canonicalModelId('claude-opus-5-5'));
  });

  it('treats genuinely different models as different', () => {
    expect(canonicalModelId('claude-opus-5-5')).not.toBe(canonicalModelId('claude-sonnet-5-5'));
  });
});

describe('createRelabelJudge', () => {
  it('refuses when the relabel model equals the reviewer model', () => {
    expect(() => createRelabelJudge('fake', 'claude-sonnet-5-5', 'claude-sonnet-5-5', {})).toThrow(
      /must differ from the reviewer model/,
    );
  });

  // Code review round 1 on this bead: a plain `===` on the raw strings let each of these bypass the
  // independence check.
  describe('refuses a disguised match to the reviewer model (code review round 1 repro cases)', () => {
    it('a different case of the same id', () => {
      expect(() =>
        createRelabelJudge('fake', 'Claude-Sonnet-5-5', 'claude-sonnet-5-5', {}),
      ).toThrow(/must differ from the reviewer model/);
    });

    it('an Agent SDK alias of the same model', () => {
      expect(() => createRelabelJudge('fake', 'sonnet', 'claude-sonnet-5-5', {})).toThrow(
        /must differ from the reviewer model/,
      );
    });

    it('incidental surrounding whitespace', () => {
      expect(() =>
        createRelabelJudge('fake', ' claude-sonnet-5-5 ', 'claude-sonnet-5-5', {}),
      ).toThrow(/must differ from the reviewer model/);
    });

    it('a dated snapshot suffix of the reviewer model', () => {
      expect(() =>
        createRelabelJudge('fake', 'claude-sonnet-5-5-20261101', 'claude-sonnet-5-5', {}),
      ).toThrow(/must differ from the reviewer model/);
    });
  });

  // Code review round 3 on this bead: these bypasses were not caught by round 2's fix.
  describe('refuses a disguised match or an ambiguous/empty model (code review round 3 repro cases)', () => {
    it('a context-window suffix on either id', () => {
      expect(() => createRelabelJudge('fake', 'sonnet[1m]', 'claude-sonnet-5-5', {})).toThrow(
        /must differ from the reviewer model/,
      );
      expect(() =>
        createRelabelJudge('fake', 'claude-sonnet-5-5', 'claude-sonnet-5-5[1m]', {}),
      ).toThrow(/must differ from the reviewer model/);
    });

    it('the ambiguous alias "default" as the relabel model, fails closed even against an unrelated reviewer model', () => {
      expect(() => createRelabelJudge('fake', 'default', 'claude-opus-5-5', {})).toThrow(
        /resolves to whatever the caller's own/,
      );
    });

    it('the ambiguous alias "opusplan" as the relabel model', () => {
      expect(() => createRelabelJudge('fake', 'opusplan', 'claude-opus-5-5', {})).toThrow(
        /resolves to whatever the caller's own/,
      );
    });

    // Round 4: round 3 only checked `model`, not `reviewerModel`, even though review-data-pr.ts
    // takes the reviewer model as the same kind of free-form --model string.
    it('the ambiguous alias "default"/"opusplan" as the REVIEWER model too', () => {
      expect(() => createRelabelJudge('fake', 'claude-sonnet-5-5', 'default', {})).toThrow(
        /resolves to whatever the caller's own/,
      );
      expect(() => createRelabelJudge('fake', 'claude-sonnet-5-5', 'opusplan', {})).toThrow(
        /resolves to whatever the caller's own/,
      );
    });

    it('a context-window suffix with a space before the bracket (round 4: strip-then-trim)', () => {
      expect(() =>
        createRelabelJudge('fake', 'claude-sonnet-5-5 [1m]', 'claude-sonnet-5-5', {}),
      ).toThrow(/must differ from the reviewer model/);
      expect(canonicalModelId('claude-sonnet-5-5 [1m]')).toBe(
        canonicalModelId('claude-sonnet-5-5'),
      );
    });

    it('an empty relabel model', () => {
      expect(() => createRelabelJudge('fake', '', 'claude-opus-5-5', {})).toThrow(
        /relabel model must not be empty/,
      );
    });

    it('an empty reviewer model (never compares equal-by-emptiness to another empty string)', () => {
      expect(() => createRelabelJudge('fake', 'claude-sonnet-5-5', '', {})).toThrow(
        /reviewer model must not be empty/,
      );
      expect(() => createRelabelJudge('fake', '', '', {})).toThrow(
        /relabel model must not be empty/,
      );
    });
  });

  it('allows genuinely different models through', () => {
    expect(() =>
      createRelabelJudge('fake', 'claude-sonnet-5-5', 'claude-opus-5-5', {}),
    ).not.toThrow();
  });

  it('the claude kind refuses ANTHROPIC_API_KEY', () => {
    expect(() =>
      createRelabelJudge('claude', 'claude-sonnet-5-5', 'claude-opus-5-5', {
        ANTHROPIC_API_KEY: 'sk-x',
      }),
    ).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('the claude kind refuses ANTHROPIC_AUTH_TOKEN', () => {
    expect(() =>
      createRelabelJudge('claude', 'claude-sonnet-5-5', 'claude-opus-5-5', {
        ANTHROPIC_AUTH_TOKEN: 'tok',
      }),
    ).toThrow(/ANTHROPIC_AUTH_TOKEN/);
  });

  it('the api kind is gated by assertCiApiBilling', () => {
    expect(() =>
      createRelabelJudge(
        'api',
        'claude-sonnet-5-5',
        'claude-opus-5-5',
        {},
        { ciApiBilling: false },
      ),
    ).toThrow(/ci-api-billing/);
  });

  it('an unknown kind throws', () => {
    expect(() => createRelabelJudge('bogus', 'claude-sonnet-5-5', 'claude-opus-5-5', {})).toThrow(
      /unknown relabel judge kind/,
    );
  });

  it('the fake kind works regardless of model/reviewerModel env', () => {
    expect(() =>
      createRelabelJudge('fake', 'claude-sonnet-5-5', 'claude-opus-5-5', {}),
    ).not.toThrow();
  });
});

describe('parseClaudeRelabelJudgement on error_max_turns', () => {
  it('marks the error as transient', () => {
    let error: unknown;
    try {
      parseClaudeRelabelJudgement({
        subtype: 'error_max_turns',
        is_error: true,
        errors: ['max turns'],
      } as unknown as Parameters<typeof parseClaudeRelabelJudgement>[0]);
    } catch (e) {
      error = e;
    }
    expect(isTransientJudgeError(error)).toBe(true);
  });
});
