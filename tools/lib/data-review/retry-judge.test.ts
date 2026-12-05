import { describe, expect, it } from 'vitest';
import {
  createApiRelabelJudge,
  createFakeRelabelJudge,
  createRelabelJudge,
  parseApiRelabelJudgement,
  quoteFoundInText,
  RelabelJudgementError,
  verifyAndClamp,
  type RelabelDocument,
} from './retry-judge.ts';
import type { RelabelCandidate, RelabelInput } from './types.ts';

function candidate(overrides: Partial<RelabelCandidate> = {}): RelabelCandidate {
  return {
    dok_id: 'abc123',
    designation: 'Bet. 2026/27:CU10',
    kind: 'bet',
    title: 'Bostadsfrågor',
    date: '2026-10-01',
    headRelevance: 'full',
    documentText: 'Riksdagen biföll förslaget om 1 445 000 kronor till fler bostäder.',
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
    quote: 'förslaget om 1 445 000 kronor',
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

describe('quoteFoundInText', () => {
  it('finds an exact substring', () => {
    expect(quoteFoundInText('fler bostäder', candidate().documentText)).toBe(true);
  });

  it('is insensitive to whitespace differences', () => {
    const text = 'Riksdagen   biföll\nförslaget om fler bostäder.';
    expect(quoteFoundInText('biföll förslaget om fler', text)).toBe(true);
  });

  it('matches Swedish digit-grouping variants (thousands space vs decimal comma)', () => {
    const text = 'Anslaget höjs med 1 445 000 kronor för budgetåret.';
    expect(quoteFoundInText('höjs med 1,445,000 kronor', text)).toBe(true);
    expect(quoteFoundInText('höjs med 1445000 kronor', text)).toBe(true);
  });

  it('rejects a quote not present in the text', () => {
    expect(quoteFoundInText('this text is nowhere in the document', candidate().documentText)).toBe(
      false,
    );
  });

  it('rejects an empty quote', () => {
    expect(quoteFoundInText('', candidate().documentText)).toBe(false);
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

  it('drops a document whose quote is not found verbatim, and lists it in quote_failures', () => {
    const result = verifyAndClamp(
      [doc({ quote: 'something that is not in the text at all' })],
      [candidate()],
      { minConfidence: 'medium' },
    );
    expect(result.kept).toEqual([]);
    expect(result.quote_failures).toEqual(['abc123']);
    expect(result.dropped).toEqual([
      { dok_id: 'abc123', reason: 'the quote was not found verbatim in the document text' },
    ]);
  });

  it('matches a quote even with whitespace/digit-grouping differences from the stored text', () => {
    const result = verifyAndClamp(
      [doc({ quote: '1,445,000 kronor' })],
      [candidate({ documentText: 'Beloppet är 1 445 000 kronor enligt förslaget.' })],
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

  it('property: the kept set is always a subset of the candidates, and relevance never exceeds head', () => {
    const relevances: Array<RelabelCandidate['headRelevance']> = ['full', 'partial'];
    const labels: RelabelDocument['label'][] = ['match', 'partial', 'contradicts', 'no_match'];
    const confidences: RelabelDocument['confidence'][] = ['high', 'medium', 'low'];
    const rank = { full: 1, partial: 0 } as const;

    for (let i = 0; i < 200; i++) {
      const candidates = Array.from({ length: 3 }, (_, n) =>
        candidate({
          dok_id: `d${n}`,
          headRelevance: relevances[Math.floor(Math.random() * relevances.length)]!,
          documentText: `document text number ${n} with some filler content that is long enough.`,
        }),
      );
      const documents = candidates
        .filter(() => Math.random() > 0.2) // sometimes a document is omitted entirely
        .map((c) => {
          const label = labels[Math.floor(Math.random() * labels.length)]!;
          const quote =
            label === 'match' || label === 'partial'
              ? Math.random() > 0.5
                ? c.documentText.slice(0, 20)
                : 'a quote that will never be found in the text'
              : '';
          return doc({
            dok_id: c.dok_id,
            label,
            quote,
            confidence: confidences[Math.floor(Math.random() * confidences.length)]!,
          });
        });

      const result = verifyAndClamp(documents, candidates, { minConfidence: 'medium' });
      const byId = new Map(candidates.map((c) => [c.dok_id, c]));
      for (const k of result.kept) {
        const c = byId.get(k.dok_id);
        expect(c).toBeDefined();
        expect(rank[k.relevance]).toBeLessThanOrEqual(rank[c!.headRelevance]);
      }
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
                  quote: 'förslaget om 1 445 000 kronor',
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
});

describe('createFakeRelabelJudge', () => {
  it('labels no_match a document named in a hard objection, keeps the rest at head relevance', async () => {
    const judge = createFakeRelabelJudge();
    const objectedCandidate = candidate({ dok_id: 'objected', designation: 'Bet. 2026/27:CU10' });
    const keptCandidate = candidate({
      dok_id: 'kept',
      designation: 'Prop. 2026/27:50',
      headRelevance: 'partial',
      documentText: 'Some long enough document text for the partial candidate.',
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
});

describe('createRelabelJudge', () => {
  it('refuses when the relabel model equals the reviewer model', () => {
    expect(() => createRelabelJudge('fake', 'claude-sonnet-5-5', 'claude-sonnet-5-5', {})).toThrow(
      /must differ from the reviewer model/,
    );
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
