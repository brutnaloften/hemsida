import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { promiseSchema, type Source } from '../../../src/schema/promise.ts';
import { rejectedCandidateSchema } from '../../../src/schema/rejected.ts';
import { normalizeText } from '../manifesto-extract.ts';
import { createBudget } from '../run-budget.ts';
import {
  buildPromiseDraftSystemPrompt,
  loadPromiseFieldRules,
  type PromiseDraftContext,
} from './promise-prompt.ts';
import {
  buildDraftedRecord,
  createFakePromiseDraftJudge,
  deriveDraftId,
  draftNewPromise,
  type DraftNewPromiseInput,
  estimatePromiseDraftCostUsd,
  findDuplicateSourceQuote,
  findRejectedQuote,
  locateQuote,
  promiseDraftIdPrefix,
  REJECTED_NEW_PROMISE_SENTINEL,
  rejectedQuoteKey,
  titleSlugOrFallback,
} from './promise-draft.ts';

const LONG_QUOTE =
  'Vi kommer att bygga fler bostäder i hela landet och se till att byggandet ökar varje år.';

const SOURCE: Pick<Source, 'id' | 'title' | 'kind' | 'parties' | 'date'> = {
  id: 'valmanifest-2022-m',
  title: 'M:s valmanifest 2022',
  kind: 'manifesto',
  parties: ['M'],
  date: '2022-08-01',
};

function pagesWith(quote: string, page = 2): string[] {
  const pages = ['Sida ett, inget intressant här.', 'placeholder', 'Sida tre, också ointressant.'];
  pages[page - 1] = `Inledande text. ${quote} Avslutande text på sidan.`;
  return pages;
}

describe('locateQuote', () => {
  it('finds an exact quote and reports the correct page', () => {
    const pages = pagesWith(LONG_QUOTE, 2);
    const result = locateQuote(pages, LONG_QUOTE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.match.page).toBe(2);
      expect(result.match.quote).toContain('bygga fler bostäder');
      expect(result.otherPages).toEqual([]);
    }
  });

  it('finds a quote split by a soft-hyphenated line break (join mode)', () => {
    const hyphenated = 'Vi kommer att bygga fler bo­\nstäder i hela landet för alla familjer.';
    const pages = pagesWith(hyphenated, 1);
    const result = locateQuote(
      pages,
      'Vi kommer att bygga fler bostäder i hela landet för alla familjer.',
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.match.loose).toBe(false);
  });

  // hemsida-wylq: PDF text extraction can turn a real hyphen split by a line break into a visible
  // "word- word" artifact once whitespace is collapsed (no newline survives for the soft-hyphen
  // handling above to catch), e.g. the real valmanifest-2022-c page 22 text has "studie-
  // medelsavskrivning" where the printed word is "studiemedelsavskrivning". A visitor who
  // copy-pastes the correctly spelled word must still locate, via the same loose (hyphen/space-
  // insensitive) fallback `quoteMatchKind` already uses for stored candidate quotes.
  it('heals a real hyphen split by a line break via the loose fallback (hemsida-wylq)', () => {
    const artifact =
      'Med hjälp av fler vägar in i läraryrket och studie- medelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
    const pages = pagesWith(artifact, 1);
    const submitted =
      'Med hjälp av fler vägar in i läraryrket och studiemedelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
    const result = locateQuote(pages, submitted);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.match.page).toBe(1);
      expect(result.match.loose).toBe(true);
      // Sliced from the PAGE text, so it keeps the page's own artifact rather than the
      // submitter's clean spelling (see this file's top comment, "Design point 1").
      expect(result.match.quote).toContain('studie- medelsavskrivning');
    }
  });

  it('still rejects when only hyphens/spaces are ignored but the words themselves differ', () => {
    const artifact =
      'Med hjälp av fler vägar in i läraryrket och studie- medelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
    const pages = pagesWith(artifact, 1);
    // Genuinely different word (avdrag, not avskrivning), not just a hyphen/space difference.
    const wrongWord =
      'Med hjälp av fler vägar in i läraryrket och studiemedelsavdrag kan vi rekrytera fler behöriga lärare i hela landet.';
    const result = locateQuote(pages, wrongWord);
    expect(result.ok).toBe(false);
  });

  it('rejects a quote shorter than the minimum length', () => {
    const shortQuote = 'Vi bygger bostäder.'; // well under 40 chars
    expect(shortQuote.length).toBeLessThan(40);
    const pages = pagesWith(shortQuote, 1);
    const result = locateQuote(pages, shortQuote);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasonSv).toMatch(/tecken/);
  });

  it('rejects a quote at exactly 39 collapsed characters (one under MIN_QUOTE_LENGTH)', () => {
    const quote39 = 'x'.repeat(39);
    expect(quote39.length).toBe(39);
    const pages = pagesWith(quote39, 1);
    const result = locateQuote(pages, quote39);
    expect(result.ok).toBe(false);
  });

  it('accepts a quote at exactly 40 collapsed characters (the MIN_QUOTE_LENGTH boundary)', () => {
    const quote40 = 'Vi kommer att bygga fyrtio tecken totalt';
    expect(quote40.length).toBe(40);
    const pages = pagesWith(quote40, 1);
    const result = locateQuote(pages, quote40);
    expect(result.ok).toBe(true);
  });

  it('rejects a paraphrase that never appears verbatim', () => {
    const pages = pagesWith(LONG_QUOTE, 1);
    const paraphrase =
      'Vi tänker satsa på att öka bostadsbyggandet runt om i landet under hela mandatperioden.';
    const result = locateQuote(pages, paraphrase);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasonEn).toMatch(/not found/);
  });

  it('stores the SOURCE text as the quote, not the submitter-provided string', () => {
    const sourceQuote = LONG_QUOTE;
    const pages = pagesWith(sourceQuote, 1);
    // Submitter pastes with extra inner whitespace; the match should still succeed and the
    // stored quote comes from the page text, collapsed, not the submitter's raw spacing.
    const submitted = sourceQuote.replace('fler', 'fler  ');
    const result = locateQuote(pages, submitted);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.match.quote.includes('  ')).toBe(false);
      // Equality, not just "no double space": the stored quote is exactly the source's own
      // (whitespace-collapsed) text, never the submitter's raw (double-spaced) string.
      expect(result.match.quote).toBe(normalizeText(sourceQuote));
      expect(result.match.quote).not.toBe(submitted);
    }
  });

  it('reports other exact-matching pages when the quote appears more than once', () => {
    const pages = pagesWith(LONG_QUOTE, 1);
    pages[2] = `Också här: ${LONG_QUOTE} Upprepat på en annan sida.`;
    const result = locateQuote(pages, LONG_QUOTE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.match.page).toBe(1);
      expect(result.otherPages).toEqual([3]);
    }
  });
});

describe('findDuplicateSourceQuote', () => {
  it('finds a match ignoring incidental whitespace differences (normalised compare)', () => {
    const existing = [{ id: 'val2022-m-existing', source: { quote: LONG_QUOTE } }];
    const withExtraSpace = LONG_QUOTE.replace('fler', 'fler  ');
    expect(findDuplicateSourceQuote(existing, withExtraSpace)).toBe('val2022-m-existing');
  });

  it('returns undefined when nothing matches', () => {
    const existing = [{ id: 'val2022-m-existing', source: { quote: 'something else entirely' } }];
    expect(findDuplicateSourceQuote(existing, LONG_QUOTE)).toBeUndefined();
  });

  // hemsida-wylq: a located quote can be the PAGE's own unhealed line-wrap artifact (via the
  // loose fallback in `locateQuote`), while an already-published promise's stored quote for the
  // SAME underlying passage may be in healed form (or vice versa). The two differ under
  // `normalizeText` alone -- see `src/data/2022-2026/promises/
  // val2022-c-studiemedelsavskrivning-for-fler-behoriga-larare.json`, whose stored quote is the
  // healed "studiemedelsavskrivning" for a page that actually reads "studie- medelsavskrivning".
  // The duplicate check must still catch this, or a resubmission of an already-covered quote
  // reaches the paid model calls.
  it('catches a duplicate when the located quote is unhealed and the stored quote is healed (hemsida-wylq)', () => {
    const unhealedLocatedQuote =
      'Med hjälp av fler vägar in i läraryrket och studie- medelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
    const healedStoredQuote =
      'Med hjälp av fler vägar in i läraryrket och studiemedelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
    const existing = [
      {
        id: 'val2022-c-studiemedelsavskrivning-for-fler-behoriga-larare',
        source: { quote: healedStoredQuote },
      },
    ];
    expect(findDuplicateSourceQuote(existing, unhealedLocatedQuote)).toBe(
      'val2022-c-studiemedelsavskrivning-for-fler-behoriga-larare',
    );
  });
});

describe('rejectedQuoteKey / findRejectedQuote', () => {
  it('finds a prior rejection recorded with the sentinel promise_id and matching key', () => {
    const entry = rejectedCandidateSchema.parse({
      promise_id: REJECTED_NEW_PROMISE_SENTINEL,
      dok_id: rejectedQuoteKey(SOURCE.id, 2, LONG_QUOTE),
      reason: 'inte ett konkret löfte',
    });
    const found = findRejectedQuote([entry], SOURCE.id, 2, LONG_QUOTE);
    expect(found?.reason).toBe('inte ett konkret löfte');
  });

  it('does not match a differently-keyed entry', () => {
    const entry = rejectedCandidateSchema.parse({
      promise_id: REJECTED_NEW_PROMISE_SENTINEL,
      dok_id: rejectedQuoteKey(SOURCE.id, 3, LONG_QUOTE),
    });
    expect(findRejectedQuote([entry], SOURCE.id, 2, LONG_QUOTE)).toBeUndefined();
  });

  it('does not match a normal matcher-rejection entry for an unrelated promise', () => {
    const entry = rejectedCandidateSchema.parse({ promise_id: 'val2022-m-other', dok_id: 'HA123' });
    expect(findRejectedQuote([entry], SOURCE.id, 2, LONG_QUOTE)).toBeUndefined();
  });

  // hemsida-wylq: the key must match across the same unhealed/healed difference a resubmission
  // can hit (see `findDuplicateSourceQuote`'s regression test above).
  it('matches a prior rejection keyed on the healed form when re-submitted unhealed', () => {
    const unhealed =
      'Med hjälp av fler vägar in i läraryrket och studie- medelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
    const healed =
      'Med hjälp av fler vägar in i läraryrket och studiemedelsavskrivning kan vi rekrytera fler behöriga lärare i hela landet.';
    const entry = rejectedCandidateSchema.parse({
      promise_id: REJECTED_NEW_PROMISE_SENTINEL,
      dok_id: rejectedQuoteKey(SOURCE.id, 1, healed),
      reason: 'redan inlämnat',
    });
    const found = findRejectedQuote([entry], SOURCE.id, 1, unhealed);
    expect(found?.reason).toBe('redan inlämnat');
  });
});

describe('promiseDraftIdPrefix / deriveDraftId', () => {
  it('reuses idPrefix for a single-party manifesto source', () => {
    expect(promiseDraftIdPrefix(SOURCE, 'M')).toBe('val2022-m');
  });

  it('falls back to source-id + party for a multi-party source', () => {
    const agreement: Pick<Source, 'id' | 'kind' | 'parties' | 'date'> = {
      id: 'tidoavtalet',
      kind: 'government_agreement',
      parties: ['M', 'KD', 'L'],
      date: '2022-10-14',
    };
    expect(promiseDraftIdPrefix(agreement, 'KD')).toBe('tidoavtalet-kd');
  });

  it('adds a numeric suffix on collision', () => {
    const taken = new Set(['val2022-m-bygg-bostader']);
    expect(deriveDraftId('val2022-m', 'bygg-bostader', taken)).toBe('val2022-m-bygg-bostader-2');
  });
});

describe('titleSlugOrFallback', () => {
  it('slugifies a normal title', () => {
    expect(titleSlugOrFallback('Bygg fler bostäder')).toBe('bygg-fler-bostader');
  });

  it('falls back to a non-empty deterministic slug for a title with no letters or digits', () => {
    const slug = titleSlugOrFallback('!!! — ???');
    expect(slug.length).toBeGreaterThan(0);
    expect(slug).toMatch(/^[a-z0-9-]+$/);
    // Deterministic: the same title always derives the same fallback slug.
    expect(titleSlugOrFallback('!!! — ???')).toBe(slug);
  });
});

describe('buildDraftedRecord', () => {
  it('produces a schema-valid record with verdict unassessed, evidence [], and roles from rolesFor', () => {
    const record = buildDraftedRecord({
      judgement: {
        title: 'Bygg fler bostäder',
        description: 'Partiet vill öka bostadsbyggandet i hela landet.',
        type: 'other_action',
        area: 'Bostäder och samhällsbyggnad',
        committee: 'CU',
        keywords: ['bostäder', 'byggande'],
        quote_confirms_position: true,
        confidence: 'high',
        reason_en: 'clear commitment',
      },
      party: 'M',
      source: SOURCE,
      page: 2,
      quote: LONG_QUOTE,
      term: '2022-2026',
      existingIds: new Set(['val2022-m-other-promise']),
      verdictDate: '2026-12-06',
    });
    expect(() => promiseSchema.parse(record)).not.toThrow();
    expect(record.verdict.value).toBe('unassessed');
    expect(record.evidence).toEqual([]);
    expect(record.roles).toEqual({ M: 'government' });
    expect(record.id).not.toBe('val2022-m-other-promise');
    expect(record.source).toEqual({ id: SOURCE.id, page: 2, quote: LONG_QUOTE });
  });
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const FIELD_RULES = loadPromiseFieldRules(root);
const SYSTEM_PROMPT = buildPromiseDraftSystemPrompt(FIELD_RULES);

function baseInput(over: Partial<DraftNewPromiseInput> = {}): DraftNewPromiseInput {
  return {
    party: 'M',
    source: SOURCE,
    pages: pagesWith(LONG_QUOTE, 2),
    submittedQuote: LONG_QUOTE,
    term: '2022-2026',
    existingPromises: [],
    rejectedCandidates: [],
    existingIds: new Set(),
    verdictDate: '2026-12-06',
    ...over,
  };
}

function deps(overBudgetUsd = 5) {
  return {
    judge: createFakePromiseDraftJudge(),
    systemPrompt: SYSTEM_PROMPT,
    estimateCostUsd: (sp: string, ctx: PromiseDraftContext) =>
      estimatePromiseDraftCostUsd(sp, ctx, 'claude-sonnet-5-5'),
    budget: createBudget(overBudgetUsd),
  };
}

describe('draftNewPromise', () => {
  it('drafts a schema-valid unassessed record for a valid submission with the fake judge', async () => {
    const outcome = await draftNewPromise(baseInput(), deps());
    expect(outcome.kind).toBe('drafted');
    if (outcome.kind === 'drafted') {
      expect(() => promiseSchema.parse(outcome.record)).not.toThrow();
      expect(outcome.record.verdict.value).toBe('unassessed');
      expect(outcome.record.evidence).toEqual([]);
      expect(outcome.record.roles).toEqual({ M: 'government' });
    }
  });

  it('rejects when the party is not among the source parties, with no judge call', async () => {
    let called = false;
    const spyJudge = {
      kind: 'fake',
      judge: async (i: Parameters<ReturnType<typeof createFakePromiseDraftJudge>['judge']>[0]) => {
        called = true;
        return createFakePromiseDraftJudge().judge(i);
      },
    };
    const outcome = await draftNewPromise(baseInput({ party: 'S' }), {
      ...deps(),
      judge: spyJudge,
    });
    expect(outcome.kind).toBe('rejected');
    if (outcome.kind === 'rejected') expect(outcome.reason_sv).toMatch(/parti/i);
    expect(called).toBe(false);
  });

  it('rejects a quote that does not locate, with no judge call', async () => {
    let called = false;
    const spyJudge = {
      kind: 'fake',
      judge: async (i: Parameters<ReturnType<typeof createFakePromiseDraftJudge>['judge']>[0]) => {
        called = true;
        return createFakePromiseDraftJudge().judge(i);
      },
    };
    const outcome = await draftNewPromise(
      baseInput({ submittedQuote: 'detta stämmer inte med källan alls' }),
      { ...deps(), judge: spyJudge },
    );
    expect(outcome.kind).toBe('rejected');
    expect(called).toBe(false);
  });

  it('rejects a duplicate of an existing promise source.quote with no judge call', async () => {
    let called = false;
    const spyJudge = {
      kind: 'fake',
      judge: async (i: Parameters<ReturnType<typeof createFakePromiseDraftJudge>['judge']>[0]) => {
        called = true;
        return createFakePromiseDraftJudge().judge(i);
      },
    };
    const outcome = await draftNewPromise(
      baseInput({
        existingPromises: [{ id: 'val2022-m-existing', source: { quote: LONG_QUOTE } }],
      }),
      { ...deps(), judge: spyJudge },
    );
    expect(outcome.kind).toBe('rejected');
    if (outcome.kind === 'rejected') expect(outcome.reason_sv).toContain('val2022-m-existing');
    expect(called).toBe(false);
  });

  it('rejects an entry already present in rejected-candidates.json with no judge call', async () => {
    let called = false;
    const spyJudge = {
      kind: 'fake',
      judge: async (i: Parameters<ReturnType<typeof createFakePromiseDraftJudge>['judge']>[0]) => {
        called = true;
        return createFakePromiseDraftJudge().judge(i);
      },
    };
    const located = locateQuote(pagesWith(LONG_QUOTE, 2), LONG_QUOTE);
    if (!located.ok) throw new Error('expected the fixture quote to locate');
    const rejectedEntry = rejectedCandidateSchema.parse({
      promise_id: REJECTED_NEW_PROMISE_SENTINEL,
      dok_id: rejectedQuoteKey(SOURCE.id, located.match.page, located.match.quote),
      reason: 'inget konkret åtagande',
    });
    const outcome = await draftNewPromise(baseInput({ rejectedCandidates: [rejectedEntry] }), {
      ...deps(),
      judge: spyJudge,
    });
    expect(outcome.kind).toBe('rejected');
    if (outcome.kind === 'rejected') expect(outcome.reason_sv).toMatch(/granskats och avvisats/);
    expect(called).toBe(false);
  });

  it('aborts cleanly with a distinct budget_exceeded kind (not rejected) on a pre-send estimate above the remaining budget, with no judge call', async () => {
    let called = false;
    const spyJudge = {
      kind: 'fake',
      judge: async (i: Parameters<ReturnType<typeof createFakePromiseDraftJudge>['judge']>[0]) => {
        called = true;
        return createFakePromiseDraftJudge().judge(i);
      },
    };
    const tinyBudgetDeps = { ...deps(0.0000001) };
    const outcome = await draftNewPromise(baseInput(), { ...tinyBudgetDeps, judge: spyJudge });
    expect(outcome.kind).toBe('budget_exceeded');
    if (outcome.kind === 'budget_exceeded') {
      expect(outcome.estimated_usd).toBeGreaterThan(outcome.remaining_usd);
    }
    expect(called).toBe(false);
  });

  it('records the real over-cap cost via recordRegardless (not silently dropped) when the judge succeeds but its real cost overruns Budget.record (hemsida-50gr)', async () => {
    const budget = createBudget(5);
    const base = createFakePromiseDraftJudge();
    const overCostJudge = {
      kind: 'fake',
      judge: async (i: Parameters<ReturnType<typeof createFakePromiseDraftJudge>['judge']>[0]) => {
        const result = await base.judge(i);
        // Far above the $5 cap (plus the default $0.05 tolerance), so `budget.record` throws.
        return { ...result, cost_usd: 100 };
      },
    };
    const outcome = await draftNewPromise(baseInput(), { ...deps(), budget, judge: overCostJudge });
    expect(outcome.kind).toBe('budget_exceeded');
    const summary = budget.summary();
    // The real cost is recorded regardless of the throw, so `spent_usd` reflects it rather than
    // silently under-reporting the money that was actually spent.
    expect(summary.spent_usd).toBe(100);
    expect(summary.entries.some((e) => e.step === 'promise-draft' && e.cost_usd === 100)).toBe(
      true,
    );
  });

  it('never includes any id collision: the derived id avoids existingIds', async () => {
    const located = locateQuote(pagesWith(LONG_QUOTE, 2), LONG_QUOTE);
    if (!located.ok) throw new Error('expected fixture quote to locate');
    const outcome = await draftNewPromise(baseInput(), deps());
    expect(outcome.kind).toBe('drafted');
    if (outcome.kind !== 'drafted') return;
    const again = await draftNewPromise(
      baseInput({ existingIds: new Set([outcome.record.id]) }),
      deps(),
    );
    expect(again.kind).toBe('drafted');
    if (again.kind === 'drafted') expect(again.record.id).not.toBe(outcome.record.id);
  });
});
