import { describe, expect, it } from 'vitest';
import { createBudget } from '../run-budget.ts';
import {
  buildPromiseReviewSystemPrompt,
  buildPromiseReviewUserMessage,
  type PromiseReviewContext,
} from './promise-review-prompt.ts';
import {
  assertReviewerIndependentOfDrafter,
  createFakePromiseReviewJudge,
  createPromiseReviewJudge,
  DEFAULT_PROMISE_REVIEW_MODEL,
  estimatePromiseReviewCostUsd,
  finalizePromiseReview,
  lexicalOverlapScore,
  nearestPromises,
  type DuplicateCandidate,
  reviewNewPromise,
  type ReviewNewPromiseDeps,
  type ReviewNewPromiseInput,
} from './promise-review.ts';

// ---- lexicalOverlapScore / nearestPromises ----

describe('lexicalOverlapScore', () => {
  it('is 1 for identical text', () => {
    expect(lexicalOverlapScore('bygg fler bostäder', 'bygg fler bostäder')).toBe(1);
  });

  it('is 0 for completely disjoint text', () => {
    expect(lexicalOverlapScore('bygg fler bostäder', 'sänk skatten för alla')).toBe(0);
  });

  it('is 0 when either side has no words at all', () => {
    expect(lexicalOverlapScore('', 'bygg bostäder')).toBe(0);
    expect(lexicalOverlapScore('bygg bostäder', '   ')).toBe(0);
  });

  it('ignores case and punctuation (Jaccard over lowercased word sets, Swedish letters included)', () => {
    const a = lexicalOverlapScore('Bygg Fler Bostäder!', 'bygg fler bostäder');
    expect(a).toBe(1);
  });

  it('is symmetric', () => {
    const a = lexicalOverlapScore('bygg fler bostäder i hela landet', 'bostäder i hela sverige nu');
    const b = lexicalOverlapScore('bostäder i hela sverige nu', 'bygg fler bostäder i hela landet');
    expect(a).toBe(b);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(1);
  });
});

describe('nearestPromises', () => {
  const candidate = {
    title: 'Bygg fler bostäder i hela landet',
    description: 'Partiet vill öka bostadsbyggandet varje år under mandatperioden.',
  };

  function unrelatedPromise(id: string): DuplicateCandidate {
    return {
      id,
      title: `Löfte om ${id}`,
      description: `Beskrivning som inte handlar om bostäder alls (${id}).`,
    };
  }

  it('is deterministic: the same inputs always produce the same ordering', () => {
    const existing: DuplicateCandidate[] = [
      ...Array.from({ length: 12 }, (_, i) => unrelatedPromise(`unrelated-${i}`)),
      {
        id: 'val2022-m-bostader',
        title: 'Bygg fler bostäder i hela landet',
        description: 'Partiet vill öka bostadsbyggandet varje år under mandatperioden.',
      },
    ];
    const first = nearestPromises(candidate, existing);
    const second = nearestPromises(candidate, existing);
    expect(first).toEqual(second);
  });

  it('returns at most `limit` entries, default 10, even with many existing promises', () => {
    const existing = Array.from({ length: 20 }, (_, i) => unrelatedPromise(`p-${i}`));
    expect(nearestPromises(candidate, existing)).toHaveLength(10);
    expect(nearestPromises(candidate, existing, 3)).toHaveLength(3);
  });

  it('ranks a near-identical existing promise into the top 10 among 15 unrelated ones', () => {
    const nearIdentical: DuplicateCandidate = {
      id: 'val2022-m-bostader',
      title: 'Bygg fler bostäder i hela landet',
      description:
        'Partiet vill öka bostadsbyggandet varje år under mandatperioden, i hela landet.',
    };
    const existing = [
      ...Array.from({ length: 15 }, (_, i) => unrelatedPromise(`p-${i}`)),
      nearIdentical,
    ];
    const result = nearestPromises(candidate, existing);
    expect(result.map((r) => r.id)).toContain('val2022-m-bostader');
    expect(result[0]!.id).toBe('val2022-m-bostader');
    expect(result[0]!.score).toBeGreaterThan(0.5);
  });

  it('breaks ties deterministically by id (ascending)', () => {
    const existing: DuplicateCandidate[] = [
      {
        id: 'b-promise',
        title: 'completely unrelated text here',
        description: 'nothing in common',
      },
      {
        id: 'a-promise',
        title: 'completely unrelated text here',
        description: 'nothing in common',
      },
    ];
    const result = nearestPromises(
      { title: 'something else entirely', description: 'zzz' },
      existing,
    );
    // Both score 0 against the candidate; 'a-promise' must sort before 'b-promise'.
    expect(result.map((r) => r.id)).toEqual(['a-promise', 'b-promise']);
  });
});

// ---- finalizePromiseReview ----

describe('finalizePromiseReview', () => {
  it('is defensible for a clean candidate (no findings, high confidence)', () => {
    const result = finalizePromiseReview({
      findings: [],
      confidence: 'high',
      summary_en: 'nothing found',
    });
    expect(result.decision).toBe('defensible');
  });

  for (const category of [
    'quote_not_a_commitment',
    'overreach',
    'wrong_party',
    'wrong_type_or_area',
    'duplicate',
    'compound',
    'other',
  ] as const) {
    it(`is indefensible when there is a hard "${category}" finding`, () => {
      const result = finalizePromiseReview({
        findings: [{ category, severity: 'hard', detail: `problem: ${category}` }],
        confidence: 'high',
        summary_en: 'found a problem',
      });
      expect(result.decision).toBe('indefensible');
      expect(result.findings[0]!.category).toBe(category);
    });
  }

  it('is defensible when the only finding is minor', () => {
    const result = finalizePromiseReview({
      findings: [{ category: 'wrong_type_or_area', severity: 'minor', detail: 'a minor nitpick' }],
      confidence: 'high',
      summary_en: 'minor nitpick only',
    });
    expect(result.decision).toBe('defensible');
  });

  it('is indefensible at medium confidence even with no findings', () => {
    const result = finalizePromiseReview({
      findings: [],
      confidence: 'medium',
      summary_en: 'not fully sure',
    });
    expect(result.decision).toBe('indefensible');
  });

  it('is indefensible at low confidence even with no findings', () => {
    const result = finalizePromiseReview({
      findings: [],
      confidence: 'low',
      summary_en: 'quite unsure',
    });
    expect(result.decision).toBe('indefensible');
  });
});

// ---- independence (reviewer model must differ from the drafter model) ----

describe('assertReviewerIndependentOfDrafter / createPromiseReviewJudge', () => {
  it('passes when the models differ', () => {
    expect(() =>
      assertReviewerIndependentOfDrafter('claude-opus-5-5', 'claude-sonnet-5-5'),
    ).not.toThrow();
  });

  it('throws when the raw ids are identical', () => {
    expect(() => assertReviewerIndependentOfDrafter('claude-opus-5-5', 'claude-opus-5-5')).toThrow(
      /must differ from the drafter model/,
    );
  });

  it('throws on alias forms that canonicalize to the same model ("opus" vs the full id)', () => {
    expect(() => assertReviewerIndependentOfDrafter('opus', 'claude-opus-5-5')).toThrow(
      /must differ from the drafter model/,
    );
  });

  it('throws on a dated-snapshot alias of the same model', () => {
    expect(() =>
      assertReviewerIndependentOfDrafter('claude-opus-5-5-20261101', 'claude-opus-5-5'),
    ).toThrow(/must differ from the drafter model/);
  });

  it('throws on an empty reviewer or drafter model', () => {
    expect(() => assertReviewerIndependentOfDrafter('', 'claude-sonnet-5-5')).toThrow(
      /must not be empty/,
    );
    expect(() => assertReviewerIndependentOfDrafter('claude-opus-5-5', '')).toThrow(
      /must not be empty/,
    );
  });

  it('throws when the reviewer model is the ambiguous alias "default"', () => {
    expect(() => assertReviewerIndependentOfDrafter('default', 'claude-sonnet-5-5')).toThrow(
      /alias/,
    );
  });

  it('throws when the drafter model is the ambiguous alias "opusplan"', () => {
    expect(() => assertReviewerIndependentOfDrafter('claude-opus-5-5', 'opusplan')).toThrow(
      /alias/,
    );
  });

  it('throws on the ambiguous alias "default" case-insensitively and with whitespace', () => {
    expect(() => assertReviewerIndependentOfDrafter(' Default ', 'claude-sonnet-5-5')).toThrow(
      /alias/,
    );
  });

  it('createPromiseReviewJudge throws before ever building a judge, even for kind "fake"', () => {
    expect(() => createPromiseReviewJudge('fake', 'opus', 'claude-opus-5-5')).toThrow(
      /must differ from the drafter model/,
    );
  });

  it('createPromiseReviewJudge succeeds for kind "fake" when the models differ', () => {
    expect(() =>
      createPromiseReviewJudge('fake', DEFAULT_PROMISE_REVIEW_MODEL, 'claude-sonnet-5-5'),
    ).not.toThrow();
  });
});

// ---- blindness: the rendered prompt never carries submitter text, drafter reasoning, or "it's a submission" ----

describe('blindness (epic S-2/S-11)', () => {
  const SUBMITTER_RAW_TEXT =
    'Jag tycker ni borde kolla upp detta löfte, det kommer från min insändare!';
  const DRAFTER_REASONING = 'The drafter was 93% confident this is a clear commitment because X.';

  const context: PromiseReviewContext = {
    candidate: {
      title: 'Bygg fler bostäder',
      description: 'Partiet vill bygga fler bostäder i hela landet.',
      type: 'other_action',
      area: 'Bostäder och samhällsbyggnad',
      committee: 'CU',
      parties: ['M'],
      roles: { M: 'government' },
    },
    source: { title: 'M:s valmanifest 2022', kind: 'manifesto', date: '2022-08-01' },
    page: 5,
    pageText: 'Detta är sidans text med ett åtagande om att bygga fler bostäder i hela landet.',
    nearestPromises: [
      {
        id: 'val2022-m-existing',
        title: 'Ett annat löfte',
        description: 'En annan beskrivning',
        score: 0.1,
      },
    ],
  };

  it('the full rendered prompt contains neither the submitter raw text nor the drafter reasoning nor the word "submission"/"inskick"', () => {
    const system = buildPromiseReviewSystemPrompt();
    const user = buildPromiseReviewUserMessage(context);
    const full = `${system}\n\n${user}`;
    expect(full).not.toContain(SUBMITTER_RAW_TEXT);
    expect(full).not.toContain(DRAFTER_REASONING);
    expect(full.toLowerCase()).not.toContain('submission');
    expect(full.toLowerCase()).not.toContain('inskick');
  });

  // The real guarantee (that an actual caller's extra fields never reach the judge) is tested
  // end to end below, through `reviewNewPromise` itself: see "never leaks extra fields on the
  // candidate into the judge context, the rendered prompt, or outcome.context".
});

// ---- reviewNewPromise orchestration ----

function baseInput(over: Partial<ReviewNewPromiseInput> = {}): ReviewNewPromiseInput {
  return {
    candidate: {
      title: 'Bygg fler bostäder',
      description: 'Partiet vill bygga fler bostäder i hela landet.',
      type: 'other_action',
      area: 'Bostäder och samhällsbyggnad',
      committee: 'CU',
      parties: ['M'],
      roles: { M: 'government' },
    },
    source: { title: 'M:s valmanifest 2022', kind: 'manifesto', date: '2022-08-01' },
    page: 5,
    pageText: 'Detta är sidans text med ett åtagande om att bygga fler bostäder i hela landet.',
    existingPromises: [],
    ...over,
  };
}

function deps(overBudgetUsd = 5): ReviewNewPromiseDeps {
  return {
    judge: createFakePromiseReviewJudge(),
    systemPrompt: buildPromiseReviewSystemPrompt(),
    estimateCostUsd: (sp: string, ctx: PromiseReviewContext) =>
      estimatePromiseReviewCostUsd(sp, ctx, DEFAULT_PROMISE_REVIEW_MODEL),
    budget: createBudget(overBudgetUsd),
  };
}

describe('reviewNewPromise', () => {
  it('reviews a clean candidate as defensible with the fake judge', async () => {
    const outcome = await reviewNewPromise(baseInput(), deps());
    expect(outcome.kind).toBe('reviewed');
    if (outcome.kind === 'reviewed') expect(outcome.judgement.decision).toBe('defensible');
  });

  it('flags a near-duplicate candidate as indefensible via the fake judge', async () => {
    const outcome = await reviewNewPromise(
      baseInput({
        existingPromises: [
          {
            id: 'val2022-m-existing',
            title: 'Bygg fler bostäder',
            description: 'Partiet vill bygga fler bostäder i hela landet.',
          },
        ],
      }),
      deps(),
    );
    expect(outcome.kind).toBe('reviewed');
    if (outcome.kind === 'reviewed') {
      expect(outcome.judgement.decision).toBe('indefensible');
      expect(outcome.judgement.findings[0]!.category).toBe('duplicate');
      expect(outcome.judgement.findings[0]!.detail).toContain('val2022-m-existing');
    }
  });

  it('aborts cleanly with budget_exceeded (not reviewed) when the estimate exceeds the remaining budget, with no judge call', async () => {
    let called = false;
    const spyJudge = {
      kind: 'fake',
      judge: async (i: { instructions: string; context: PromiseReviewContext }) => {
        called = true;
        return createFakePromiseReviewJudge().judge(i);
      },
    };
    const outcome = await reviewNewPromise(baseInput(), { ...deps(0.0000001), judge: spyJudge });
    expect(outcome.kind).toBe('budget_exceeded');
    if (outcome.kind === 'budget_exceeded') {
      expect(outcome.estimated_usd).toBeGreaterThan(outcome.remaining_usd);
    }
    expect(called).toBe(false);
  });

  it('records the real over-cap cost via recordRegardless (not silently dropped) when the judge succeeds but its real cost overruns Budget.record (hemsida-50gr)', async () => {
    const budget = createBudget(5);
    const base = createFakePromiseReviewJudge();
    const overCostJudge = {
      kind: 'fake',
      judge: async (i: { instructions: string; context: PromiseReviewContext }) => {
        const result = await base.judge(i);
        // Far above the $5 cap (plus the default $0.05 tolerance), so `budget.record` throws.
        return { ...result, cost_usd: 100 };
      },
    };
    const outcome = await reviewNewPromise(baseInput(), {
      ...deps(),
      budget,
      judge: overCostJudge,
    });
    expect(outcome.kind).toBe('budget_exceeded');
    const summary = budget.summary();
    // The real cost is recorded regardless of the throw, so `spent_usd` reflects it rather than
    // silently under-reporting the money that was actually spent.
    expect(summary.spent_usd).toBe(100);
    expect(summary.entries.some((e) => e.step === 'promise-review' && e.cost_usd === 100)).toBe(
      true,
    );
  });

  // Blocking finding #1 (PR #366 review): `reviewNewPromise` must not copy `input.candidate` by
  // reference into the judge's context — any extra field a caller happens to put on the candidate
  // object (submitter notes, drafter confidence/reasoning, a "this came from a submission" flag)
  // must never travel into the judge's context, the rendered prompt, or `outcome.context`. This
  // test goes through the REAL `reviewNewPromise` code path (unlike the old test, which only
  // checked `Object.keys` against a hand-built literal the test itself constructed).
  it('never leaks extra fields on the candidate into the judge context, the rendered prompt, or outcome.context', async () => {
    let capturedContext: PromiseReviewContext | undefined;
    const spyJudge = {
      kind: 'fake',
      judge: async (i: { instructions: string; context: PromiseReviewContext }) => {
        capturedContext = i.context;
        return createFakePromiseReviewJudge().judge(i);
      },
    };

    const dirtyCandidate = {
      title: 'Bygg fler bostäder',
      description: 'Partiet vill bygga fler bostäder i hela landet.',
      type: 'other_action',
      area: 'Bostäder och samhällsbyggnad',
      committee: 'CU',
      parties: ['M'],
      roles: { M: 'government' },
      // Junk fields a real caller's candidate object might carry for its own bookkeeping — none of
      // these are part of the documented `PromiseReviewCandidate` shape.
      _submitterNotes: 'Jag tycker ni borde kolla upp detta löfte, det kommer från min insändare!',
      _drafterConfidence: 0.93,
      _drafterReasoning: 'The drafter was 93% confident this is a clear commitment because X.',
      _submissionFlag: true,
    };

    const outcome = await reviewNewPromise(
      baseInput({ candidate: dirtyCandidate as unknown as ReviewNewPromiseInput['candidate'] }),
      { ...deps(), judge: spyJudge },
    );

    expect(outcome.kind).toBe('reviewed');
    expect(capturedContext).toBeDefined();

    // Exact key set on the captured judge context and its candidate: nothing extra.
    expect(Object.keys(capturedContext!.candidate).sort()).toEqual(
      ['area', 'committee', 'description', 'parties', 'roles', 'title', 'type'].sort(),
    );
    expect(Object.keys(capturedContext!).sort()).toEqual(
      ['candidate', 'nearestPromises', 'neighbour', 'page', 'pageText', 'source'].sort(),
    );
    if (outcome.kind === 'reviewed') {
      expect(Object.keys(outcome.context.candidate).sort()).toEqual(
        ['area', 'committee', 'description', 'parties', 'roles', 'title', 'type'].sort(),
      );
    }

    // Neither the system prompt nor the rendered user message mentions the junk values, nor the
    // words "submission"/"inskick" anywhere.
    const system = buildPromiseReviewSystemPrompt();
    const user = buildPromiseReviewUserMessage(capturedContext!);
    const full = `${system}\n\n${user}`;
    expect(full).not.toContain(dirtyCandidate._submitterNotes);
    expect(full).not.toContain(dirtyCandidate._drafterReasoning);
    expect(full).not.toContain('0.93');
    expect(full.toLowerCase()).not.toContain('submission');
    expect(full.toLowerCase()).not.toContain('inskick');
  });

  // Non-blocking finding #3 (PR #366 review): a `duplicate` finding naming a promise id that was
  // never among the top-10 nearest promises shown to the judge must not be trusted as-is.
  it('flags a hallucinated duplicate reference (an id never shown to the judge) as indefensible', async () => {
    const hallucinatingJudge = {
      kind: 'fake',
      judge: async () => ({
        output: {
          findings: [
            {
              category: 'duplicate' as const,
              severity: 'hard' as const,
              detail: 'matches existing promise this-id-was-never-shown',
            },
          ],
          confidence: 'high' as const,
          summary_en: 'looks like a duplicate',
        },
        tokens: 0,
        cost_usd: 0,
      }),
    };
    const outcome = await reviewNewPromise(
      baseInput({
        existingPromises: [
          { id: 'val2022-m-other', title: 'Annat löfte', description: 'Helt annan text' },
        ],
      }),
      { ...deps(), judge: hallucinatingJudge },
    );
    expect(outcome.kind).toBe('reviewed');
    if (outcome.kind === 'reviewed') {
      expect(outcome.judgement.decision).toBe('indefensible');
      expect(
        outcome.judgement.findings.some(
          (f) => f.category === 'other' && f.detail.includes('never shown'),
        ),
      ).toBe(true);
    }
  });
});
