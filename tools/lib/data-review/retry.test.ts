import { describe, expect, it } from 'vitest';
import { createBudget, type Budget } from '../run-budget.ts';
import { createFakeReasoningJudge, type ReasoningJudge } from '../write-reasoning.ts';
import { isRiksdagEvidence, promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
import { createReviewMemoryCache } from './cache.ts';
import { prepareFile, reviewCandidate } from './run.ts';
import { FileJudgementError, type FileJudge, type ReviewConfidence } from './judge.ts';
import { RelabelJudgementError, type RelabelDocument, type RelabelJudge } from './retry-judge.ts';
import { createRelabelMemoryCache } from './retry-cache.ts';
import { EMPTY_HISTORY } from './history.ts';
import type { RevertPlanItem } from './policy.ts';
import type { Finding, RelabelInput } from './types.ts';
import {
  DEFAULT_ACCEPT_CONFIDENCE,
  DEFAULT_MAX_RETRIES,
  estimateAttemptCostUsd,
  runRetries,
  type PreparedRetryFile,
  type RetryResult,
  type RunRetriesOptions,
} from './retry.ts';
import { buildRelabelSystemPrompt } from './retry-prompt.ts';
import { buildReviewSystemPrompt } from './prompt.ts';

const TODAY = '2026-12-05';
const TERM = '2026-2030';

// `<p>SENTENCE</p>` round-trips verbatim through `extractTier1`'s `dir`/`prop`/`sou` extraction
// (plain paragraph join), so a quote copied from these sentences always verifies against the
// candidate's own `documentText` (`./retry-judge.ts`'s `quoteFoundInText`) without this test
// needing to replicate that extraction pipeline itself.
const SENTENCE_P1 =
  'Regeringen foreslar i propositionen nya regler som paverkar bostadsbyggandet under de kommande aren.';
const SENTENCE_S1 =
  'Utredningen har lamnat ett forslag om nya regler for hur bostader ska byggas i hela landet.';
const RAW_BY_DOK_ID: Record<string, string> = {
  P1: `<p>${SENTENCE_P1}</p>`,
  S1: `<p>${SENTENCE_S1}</p>`,
};

async function fetchText(dokId: string): Promise<string | null> {
  return RAW_BY_DOK_ID[dokId] ?? null;
}

function basePromise(overrides: Partial<PromiseRecord> = {}): PromiseRecord {
  return promiseSchema.parse({
    id: 'val2026-x',
    term: TERM,
    title: 'Bygg fler bostäder',
    description: 'Regeringen ska bygga fler bostäder i hela landet.',
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Bostäder och samhällsbyggnad',
    evidence: [],
    verdict: { value: 'unassessed', reasoning: '', date: TODAY, history: [] },
    ...overrides,
  }) as PromiseRecord;
}

function riksdagEvidence(e: {
  kind: string;
  dok_id: string;
  designation: string;
  relevance: 'full' | 'partial' | 'contradicts';
  date?: string;
}): Evidence {
  return {
    kind: e.kind,
    dok_id: e.dok_id,
    designation: e.designation,
    title: `Titel för ${e.dok_id}`,
    date: e.date ?? '2026-10-01',
    url: `https://data.riksdagen.se/dokument/${e.dok_id}.html`,
    relevance: e.relevance,
    note: null,
  } as Evidence;
}

const PROP = riksdagEvidence({
  kind: 'prop',
  dok_id: 'P1',
  designation: 'Prop. 2026/27:12',
  relevance: 'full',
});
const SOU = riksdagEvidence({
  kind: 'sou',
  dok_id: 'S1',
  designation: 'SOU 2026:5',
  relevance: 'full',
});

/** The exact text `createFakeReasoningJudge` always writes — used ONLY by the `same_as_head`
 * test, where head's own reasoning must be byte-identical to what a retry would (re)write. */
const FAKE_REASONING_TEXT =
  'Regeringen har arbetat vidare med frågan under den aktuella perioden. Detta är obekräftat så här dags.';

/** Head's own ORIGINAL reasoning for every other test: deliberately different from
 * `FAKE_REASONING_TEXT`, so a retry whose relabel keeps head's evidence completely unchanged
 * still produces a `candidate` (not `same_as_head`) and reaches the blind review — the real-world
 * case, since write-reasoning always rewrites the text even when the evidence set does not change. */
const HEAD_ORIGINAL_REASONING = 'Det här är den ursprungliga motiveringen, innan omprövningen.';

function headWithDocs(
  docs: Evidence[],
  reasoning: string = HEAD_ORIGINAL_REASONING,
): PromiseRecord {
  return basePromise({
    evidence: docs,
    verdict: {
      value: 'in_progress',
      assessedBy: 'ai',
      reasoning,
      date: TODAY,
      history: [],
    },
  });
}

type HardOrMinorFinding = Finding & { severity: 'hard' | 'minor' };

function finding(
  over: Partial<HardOrMinorFinding> & { category: Finding['category'] },
): HardOrMinorFinding {
  return { severity: 'hard', detail: `${over.category} detail`, ...over };
}

function item(id: string, path: string): RevertPlanItem {
  return { id, path, categories: ['evidence_mismatch'], reason: 'first pass objection' };
}

function reasoningJudge(): ReasoningJudge {
  return createFakeReasoningJudge();
}

function match(
  dokId: string,
  quote: string,
  confidence: ReviewConfidence = 'high',
): RelabelDocument {
  return {
    dok_id: dokId,
    label: 'match',
    stage: 'preparatory',
    confidence,
    reason_en: `kept ${dokId}`,
    quote,
  };
}

function noMatch(dokId: string): RelabelDocument {
  return {
    dok_id: dokId,
    label: 'no_match',
    stage: 'preparatory',
    confidence: 'high',
    reason_en: `dropped ${dokId}`,
    quote: '',
  };
}

/** A `RelabelJudge` whose answer (or thrown error) is chosen per call index, and which records
 * every `RelabelInput` it was given (so a test can inspect what objections attempt N actually
 * saw). */
function sequentialRelabelJudge(
  behaviors: ReadonlyArray<RelabelDocument[] | { error: string; cost_usd?: number }>,
): { judge: RelabelJudge; inputs: RelabelInput[] } {
  let n = 0;
  const inputs: RelabelInput[] = [];
  const judge: RelabelJudge = {
    kind: 'fake-relabel',
    async relabel(input) {
      inputs.push(input.input);
      const behavior = behaviors[Math.min(n, behaviors.length - 1)]!;
      n++;
      if (Array.isArray(behavior)) return { documents: behavior, tokens: 10, cost_usd: 0.01 };
      throw new RelabelJudgementError(behavior.error, behavior.cost_usd);
    },
  };
  return { judge, inputs };
}

/** A `FileJudge` whose answer (or thrown error) is chosen per call index. */
function sequentialReviewJudge(
  behaviors: ReadonlyArray<
    | { findings: HardOrMinorFinding[]; confidence: ReviewConfidence }
    | { error: string; cost_usd?: number }
  >,
): FileJudge {
  let n = 0;
  return {
    kind: 'fake-review',
    async judge() {
      const behavior = behaviors[Math.min(n, behaviors.length - 1)]!;
      n++;
      if ('error' in behavior) throw new FileJudgementError(behavior.error, behavior.cost_usd);
      const decision = behavior.findings.some((f) => f.severity === 'hard')
        ? ('indefensible' as const)
        : ('defensible' as const);
      return {
        findings: behavior.findings,
        confidence: behavior.confidence,
        summary_en: 'fake review',
        decision,
        tokens: 10,
      };
    },
  };
}

function baseRunOpts(over: Partial<RunRetriesOptions> = {}): RunRetriesOptions {
  return {
    items: [],
    preparedById: new Map(),
    relabelJudge: sequentialRelabelJudge([[match('P1', SENTENCE_P1)]]).judge,
    relabelModel: 'claude-sonnet-5-5',
    reasoningJudge: reasoningJudge(),
    reasoningModel: 'claude-sonnet-5-5',
    reviewJudge: sequentialReviewJudge([{ findings: [], confidence: 'high' }]),
    judgeKind: 'fake-review',
    reviewModel: 'claude-opus-5-5',
    reviewCache: createReviewMemoryCache(),
    loadLinkInstructions: () => 'label/stage instructions',
    verdictRulesText: 'verdict rules text',
    fetchText,
    history: EMPTY_HISTORY,
    today: TODAY,
    retryBudget: createBudget(10),
    ...over,
  };
}

function prepared(
  over: Partial<PreparedRetryFile> & { base: PromiseRecord; head: PromiseRecord },
): PreparedRetryFile {
  return {
    path: 'src/data/2026-2030/promises/val2026-x.json',
    term: TERM,
    firstPassFindings: [finding({ category: 'evidence_mismatch' })],
    ...over,
  };
}

function acceptedOf(results: RetryResult[]): RetryResult & { outcome: 'accepted' } {
  const r = results[0]!;
  if (r.outcome !== 'accepted')
    throw new Error(`expected accepted, got ${r.outcome}: ${JSON.stringify(r)}`);
  return r;
}

function revertedOf(results: RetryResult[]): RetryResult & { outcome: 'reverted' } {
  const r = results[0]!;
  if (r.outcome !== 'reverted') throw new Error(`expected reverted, got ${r.outcome}`);
  return r;
}

describe('runRetries', () => {
  it('accepts on attempt 1 when the blind review is defensible at high confidence', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reviewJudge: sequentialReviewJudge([{ findings: [], confidence: 'high' }]),
      }),
    );
    expect(results).toHaveLength(1);
    const accepted = acceptedOf(results);
    expect(accepted.attempt).toBe(1);
    expect(accepted.record.verdict.value).toBe('in_progress');
    expect(accepted.spend_usd).toBeGreaterThan(0);
    expect(accepted.dropped.some((d) => d.dok_id === 'S1')).toBe(true);
    // Per-leg cost breakdown (hemsida-ftjk): every leg this single, successful attempt actually
    // used is individually charged, and the three legs sum to the file's own total spend.
    expect(accepted.relabel_cost_usd).toBeGreaterThan(0);
    expect(accepted.reasoning_cost_usd).toBeGreaterThan(0);
    expect(accepted.review_cost_usd).toBeGreaterThan(0);
    expect(
      accepted.relabel_cost_usd + accepted.reasoning_cost_usd + accepted.review_cost_usd,
    ).toBeCloseTo(accepted.spend_usd, 6);
  });

  it('rejects attempt 1, accepts attempt 2, and attempt 2 is given both objections', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge, inputs } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), match('S1', SENTENCE_S1)],
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    const attempt1HardFinding = finding({
      category: 'evidence_mismatch',
      detail: 'S1 does not support the promise',
    });
    const reviewJudge = sequentialReviewJudge([
      { findings: [attempt1HardFinding], confidence: 'high' },
      { findings: [], confidence: 'high' },
    ]);
    const firstPassFinding = finding({ category: 'unit_error', detail: 'first pass objection' });
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          [
            'a',
            prepared({
              base,
              head,
              path: 'src/data/2026-2030/promises/a.json',
              firstPassFindings: [firstPassFinding],
            }),
          ],
        ]),
        relabelJudge,
        reviewJudge,
      }),
    );
    const accepted = acceptedOf(results);
    expect(accepted.attempt).toBe(2);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]!.objections).toEqual([
      { category: 'unit_error', detail: 'first pass objection', designation: undefined },
    ]);
    expect(inputs[1]!.objections).toEqual([
      { category: 'unit_error', detail: 'first pass objection', designation: undefined },
      {
        category: 'evidence_mismatch',
        detail: 'S1 does not support the promise',
        designation: undefined,
      },
    ]);
    // Two attempts ran: the relabel/reasoning legs must reflect BOTH attempts' charges (not just
    // the one that was finally accepted), while the review leg covers both blind reviews too.
    expect(accepted.relabel_cost_usd).toBeGreaterThan(0);
    expect(accepted.reasoning_cost_usd).toBeGreaterThan(0);
    expect(accepted.review_cost_usd).toBeGreaterThan(0);
    expect(
      accepted.relabel_cost_usd + accepted.reasoning_cost_usd + accepted.review_cost_usd,
    ).toBeCloseTo(accepted.spend_usd, 6);
    // Pin the accumulation itself, not just internal consistency: `sequentialRelabelJudge`'s mock
    // bills a fixed $0.01 per call regardless of attempt, and `inputs.length` above already proved
    // two relabel calls happened. A bug where the leg (and the total) only reflected the LAST
    // attempt's cost instead of accumulating across attempts would still pass every assertion
    // above (both legs still > 0, legs still sum to whatever `spend_usd` turned out to be) but
    // would report ~$0.01 here instead of ~$0.02.
    expect(accepted.relabel_cost_usd).toBeCloseTo(0.01 * inputs.length, 6);
  });

  it('reverts after the last attempt when every attempt is rejected', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), match('S1', SENTENCE_S1)],
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    const reviewJudge = sequentialReviewJudge([
      {
        findings: [finding({ category: 'evidence_mismatch', detail: 'attempt 1 objection' })],
        confidence: 'high',
      },
      {
        findings: [finding({ category: 'unit_error', detail: 'attempt 2 objection' })],
        confidence: 'high',
      },
    ]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reviewJudge,
      }),
    );
    const reverted = revertedOf(results);
    expect(reverted.attempts).toBe(DEFAULT_MAX_RETRIES);
    expect(reverted.reason).toBe('attempt 2 objection');
    expect(reverted.last_review?.decision).toBe('indefensible');
  });

  it('does not accept a defensible-at-medium review (the stricter bar, design R-2iv)', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    const reviewJudge = sequentialReviewJudge([{ findings: [], confidence: 'medium' }]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reviewJudge,
        maxRetries: 1,
      }),
    );
    const reverted = revertedOf(results);
    expect(reverted.attempts).toBe(1);
    expect(reverted.last_review?.decision).toBe('defensible');
    expect(reverted.last_review?.confidence).toBe('medium');
  });

  it('accepting still honours a stricter acceptConfidence override', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    const reviewJudge = sequentialReviewJudge([{ findings: [], confidence: 'high' }]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reviewJudge,
        acceptConfidence: DEFAULT_ACCEPT_CONFIDENCE,
        maxRetries: 1,
      }),
    );
    expect(acceptedOf(results).attempt).toBe(1);
  });

  it('stops with zero review calls when the re-grounded candidate is identical to head', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP], FAKE_REASONING_TEXT);
    const { judge: relabelJudge } = sequentialRelabelJudge([[match('P1', SENTENCE_P1)]]);
    let reviewCalls = 0;
    const reviewJudge: FileJudge = {
      kind: 'fake-review',
      async judge() {
        reviewCalls++;
        throw new Error('must never be called: same_as_head stops before the review step');
      },
    };
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reviewJudge,
      }),
    );
    expect(reviewCalls).toBe(0);
    const reverted = revertedOf(results);
    expect(reverted.reason).toMatch(/identical to the already-flagged head/);
  });

  it('reverts without throwing on a relabel error, charging its reported cost', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([{ error: 'boom', cost_usd: 0.02 }]);
    const budget = createBudget(10);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        retryBudget: budget,
      }),
    );
    const reverted = revertedOf(results);
    expect(reverted.reason).toMatch(/relabel error: boom/);
    expect(reverted.spend_usd).toBeCloseTo(0.02, 6);
    expect(budget.summary().spent_usd).toBeCloseTo(0.02, 6);
    // The whole charge is a relabel cost (the attempt never reached the reasoning or review
    // step), so the breakdown must attribute it entirely to that one leg.
    expect(reverted.relabel_cost_usd).toBeCloseTo(0.02, 6);
    expect(reverted.reasoning_cost_usd).toBe(0);
    expect(reverted.review_cost_usd).toBe(0);
  });

  it('reverts without throwing when buildCandidate itself fails (term mismatch)', async () => {
    const base = basePromise({ term: '2022-2026' });
    const head = headWithDocs([PROP, SOU]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
      }),
    );
    const reverted = revertedOf(results);
    expect(reverted.reason).toMatch(/candidate build failed/);
  });

  it('reverts without throwing when the blind review itself is unjudged (a judge error)', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    const reviewJudge = sequentialReviewJudge([{ error: 'review backend down', cost_usd: 0.01 }]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reviewJudge,
      }),
    );
    const reverted = revertedOf(results);
    expect(reverted.reason).toMatch(/blind review was unjudged/);
    expect(reverted.last_review?.decision).toBe('unjudged');
  });
});

describe('runRetries budget', () => {
  function singleDocPreparedItem(id: string, path: string) {
    const base = basePromise();
    const head = headWithDocs([PROP]);
    return { item: item(id, path), prepared: prepared({ base, head, path }) };
  }

  /** The same pre-send estimate `runRetryForFile` itself checks against (`estimateAttemptCostUsd`),
   * built from the one `PreparedRetryFile` a budget test cares about -- computed here instead of a
   * hardcoded dollar literal (code-reviewer round on hemsida-u73m: a hardcoded constant silently
   * needs re-tuning on every unrelated prompt-length change). `candidates: []` is an approximation
   * (the real loop's non-empty candidate list is built from the review context's documents, not
   * reproduced here), so this is an estimate of the estimate, not an exact replica -- good enough
   * for choosing a budget cap with headroom, not for asserting an exact dollar amount. */
  async function estimateOneAttemptUsd(
    opts: RunRetriesOptions,
    p: { base: PromiseRecord; head: PromiseRecord; path: string; term: string },
  ): Promise<number> {
    const headPrepared = await prepareFile({
      path: p.path,
      id: 'estimate',
      term: p.term,
      base: p.base,
      head: p.head,
      isNewFile: false,
      fetchText: opts.fetchText,
    });
    const relabelInput: RelabelInput = {
      promise: {
        id: p.head.id,
        title: p.head.title,
        description: p.head.description,
        type: p.head.type,
        baseVerdict: p.base.verdict.value,
      },
      candidates: [],
      objections: [],
    };
    return estimateAttemptCostUsd({
      relabelSystemPrompt: buildRelabelSystemPrompt(
        opts.loadLinkInstructions(p.term),
        opts.verdictRulesText,
      ),
      relabelInput,
      relabelModel: opts.relabelModel,
      head: p.head,
      reasoningModel: opts.reasoningModel,
      today: opts.today,
      reviewSystemPrompt: buildReviewSystemPrompt(opts.verdictRulesText),
      reviewContext: headPrepared.context,
      reviewModel: opts.reviewModel,
    });
  }

  it('reverts the exhausted file and every later file (deterministic by path) with the same reason', async () => {
    const a = singleDocPreparedItem('a', 'src/data/2026-2030/promises/a.json');
    const b = singleDocPreparedItem('b', 'src/data/2026-2030/promises/b.json');
    const c = singleDocPreparedItem('c', 'src/data/2026-2030/promises/c.json');
    // A cap of $0 can never cover even attempt 1 of the first file in path order.
    const budget = createBudget(0.0000001);
    const results = await runRetries(
      baseRunOpts({
        items: [b.item, c.item, a.item],
        preparedById: new Map([
          [a.item.id, a.prepared],
          [b.item.id, b.prepared],
          [c.item.id, c.prepared],
        ]),
        retryBudget: budget,
      }),
    );
    // Sorted by path: a, b, c.
    expect(results.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    for (const r of results) {
      expect(r.outcome).toBe('reverted');
      if (r.outcome === 'reverted') {
        expect(r.reason).toBe('retry budget exhausted');
        expect(r.spend_usd).toBe(0);
      }
    }
  });

  it('spends on file a, then exhausts before file b, which reverts with zero extra spend', async () => {
    const a = singleDocPreparedItem('a', 'src/data/2026-2030/promises/a.json');
    const b = singleDocPreparedItem('b', 'src/data/2026-2030/promises/b.json');
    // Enough for file a's one relabel+reasoning+review attempt (headroom above the estimate, since
    // the estimate above is itself an approximation, see `estimateOneAttemptUsd`'s doc), nowhere
    // near enough for a second file's attempt on top of it: derived from `estimateAttemptCostUsd`
    // itself (the same pre-send check `runRetryForFile` applies) rather than a hardcoded dollar
    // literal, so a future prompt-length change does not silently need this re-tuned by hand.
    const baseOpts = baseRunOpts({});
    const oneAttempt = await estimateOneAttemptUsd(baseOpts, a.prepared);
    const budget = createBudget(oneAttempt * 1.5);
    const results = await runRetries(
      baseRunOpts({
        items: [a.item, b.item],
        preparedById: new Map([
          [a.item.id, a.prepared],
          [b.item.id, b.prepared],
        ]),
        retryBudget: budget,
        relabelJudge: sequentialRelabelJudge([[match('P1', SENTENCE_P1)]]).judge,
        reviewJudge: sequentialReviewJudge([{ findings: [], confidence: 'high' }]),
      }),
    );
    expect(results[0]!.id).toBe('a');
    expect(results[0]!.outcome).toBe('accepted');
    expect(results[1]!.id).toBe('b');
    expect(results[1]!.outcome).toBe('reverted');
    if (results[1]!.outcome === 'reverted') {
      expect(results[1]!.reason).toBe('retry budget exhausted');
      expect(results[1]!.spend_usd).toBe(0);
    }
    const total = results.reduce((s, r) => s + r.spend_usd, 0);
    expect(budget.summary().spent_usd).toBeCloseTo(total, 6);
    expect(budget.summary().spent_usd).toBeLessThanOrEqual(0.1);
  });

  it('charges a relabel error that still carries a cost_usd against the retry budget', async () => {
    const a = singleDocPreparedItem('a', 'src/data/2026-2030/promises/a.json');
    const budget = createBudget(10);
    await runRetries(
      baseRunOpts({
        items: [a.item],
        preparedById: new Map([[a.item.id, a.prepared]]),
        relabelJudge: sequentialRelabelJudge([{ error: 'boom', cost_usd: 0.03 }]).judge,
        retryBudget: budget,
      }),
    );
    expect(budget.summary().entries.some((e) => e.cost_usd === 0.03)).toBe(true);
  });

  it('never throws when the reasoning writer is rejected repeatedly against a small cap (code review)', async () => {
    const a = singleDocPreparedItem('a', 'src/data/2026-2030/promises/a.json');
    // A writer whose text is ALWAYS rejected by `reasoningProblems` (it makes an absence claim),
    // so `runReasoningJobs` retries it up to 4 times — each one billed, with no cap of its own
    // unless `buildCandidate` is given one. Before the fix, 3-4 retries at $0.06 each could spend
    // past what was left on the ledger and `Budget.record` would throw once the real cost was
    // charged, crashing the whole run instead of reverting this one file.
    const alwaysRejectedReasoningJudge: ReasoningJudge = {
      kind: 'fake-rejected',
      async write() {
        return { reasoning: 'Detta ämne nämns inte i dokumenten.', cost_usd: 0.06 };
      },
    };
    const budget = createBudget(0.13);
    const results = await runRetries(
      baseRunOpts({
        items: [a.item],
        preparedById: new Map([[a.item.id, a.prepared]]),
        relabelJudge: sequentialRelabelJudge([[match('P1', SENTENCE_P1)]]).judge,
        reasoningJudge: alwaysRejectedReasoningJudge,
        retryBudget: budget,
      }),
    );
    const reverted = revertedOf(results);
    // The small cap is exhausted by `buildCandidate`'s own `maxCostUsd` slice before the writer's
    // 4 retries ever get a chance to run out on their own — reported (and propagated) as a budget
    // exhaustion, not a generic "candidate build failed" (code review round 3, minor b).
    expect(reverted.reason).toBe('retry budget exhausted');
    expect(budget.summary().spent_usd).toBeLessThanOrEqual(0.13);
  });

  it('never throws even when one real reasoning cost lands far above its own pre-send estimate (code review round 2, minor a)', async () => {
    const a = singleDocPreparedItem('a', 'src/data/2026-2030/promises/a.json');
    // A writer that reports a real cost wildly larger than ANY pre-send estimate for a document
    // this small could ever predict (a billing anomaly, in effect) — succeeding on the first try,
    // so this isolates the overrun itself from the repeated-rejection path the previous test
    // already covers. Without the fix, `Budget.record`'s own overspend guard throws here (it must:
    // $100 is nowhere close to what was left plus any reasonable tolerance) and crashes the whole
    // `runRetries` call instead of reverting this one file.
    const absurdlyExpensiveReasoningJudge: ReasoningJudge = {
      kind: 'fake-absurd-cost',
      async write() {
        return {
          reasoning:
            'Regeringen har arbetat vidare med frågan under den aktuella perioden. Detta är obekräftat så här dags.',
          cost_usd: 100,
        };
      },
    };
    const budget = createBudget(0.5);
    const results = await runRetries(
      baseRunOpts({
        items: [a.item],
        preparedById: new Map([[a.item.id, a.prepared]]),
        relabelJudge: sequentialRelabelJudge([[match('P1', SENTENCE_P1)]]).judge,
        reasoningJudge: absurdlyExpensiveReasoningJudge,
        retryBudget: budget,
      }),
    );
    // Must resolve, never throw, and must revert (the real cost could not be charged at all against
    // `record`'s own overspend guard). It must still be recorded via `recordRegardless` (hemsida-50gr)
    // so the ledger reflects the real $100 bill rather than silently losing track of it.
    const reverted = revertedOf(results);
    expect(reverted.reason).toBe('retry budget exhausted');
    expect(budget.summary().spent_usd).toBeGreaterThanOrEqual(100);
    // The overrun is charged to BOTH the file's own `spend_usd` and its `reasoning_cost_usd` leg
    // (PR #402 round 1: before this bead, an overrun on the relabel/reasoning legs was left out of
    // `spend_usd` entirely -- the per-leg accounting change here also made `spend_usd` itself
    // include it, which the three-legs-sum-exactly-to-`spend_usd` invariant above now relies on).
    expect(reverted.spend_usd).toBeGreaterThanOrEqual(100);
    expect(reverted.reasoning_cost_usd).toBeGreaterThanOrEqual(100);
  });

  it('charges a RELABEL overrun to spend_usd and the relabel leg, then reverts', async () => {
    const a = singleDocPreparedItem('a', 'src/data/2026-2030/promises/a.json');
    const budget = createBudget(0.5);
    const results = await runRetries(
      baseRunOpts({
        items: [a.item],
        preparedById: new Map([[a.item.id, a.prepared]]),
        relabelJudge: sequentialRelabelJudge([{ error: 'billed something huge', cost_usd: 100 }])
          .judge,
        retryBudget: budget,
      }),
    );
    const reverted = revertedOf(results);
    expect(reverted.reason).toBe('retry budget exhausted');
    expect(budget.summary().spent_usd).toBeCloseTo(100);
    expect(reverted.spend_usd).toBeCloseTo(100);
    expect(reverted.relabel_cost_usd).toBeCloseTo(100);
    expect(reverted.reasoning_cost_usd).toBe(0);
    expect(reverted.review_cost_usd).toBe(0);
  });

  it('never throws when a billed REVIEW error carries an absurd cost_usd (code review round 3, minor a, run.ts judgeOne)', async () => {
    const a = singleDocPreparedItem('a', 'src/data/2026-2030/promises/a.json');
    // `reviewCandidate` -> `judgeOne` (`./run.ts`) is a FOURTH charge site, not one of the three in
    // `runRetryForFile` itself: a billed review call that throws `FileJudgementError` with a known
    // but wildly oversized `cost_usd` used to crash the whole `runRetries` call the same way the
    // reasoning charge sites did before round 2's fix.
    const absurdlyExpensiveReviewJudge: FileJudge = {
      kind: 'fake-absurd-review-cost',
      async judge() {
        throw new FileJudgementError('review backend billed something huge', 100);
      },
    };
    const budget = createBudget(0.5);
    const results = await runRetries(
      baseRunOpts({
        items: [a.item],
        preparedById: new Map([[a.item.id, a.prepared]]),
        relabelJudge: sequentialRelabelJudge([[match('P1', SENTENCE_P1)]]).judge,
        reviewJudge: absurdlyExpensiveReviewJudge,
        retryBudget: budget,
      }),
    );
    // Recorded via `recordRegardless` (hemsida-50gr) so the ledger reflects the real ~$100 bill
    // rather than silently losing track of it.
    const reverted = revertedOf(results);
    expect(reverted.reason).toBe('retry budget exhausted');
    expect(budget.summary().spent_usd).toBeGreaterThanOrEqual(100);
    // Same disclosure as the reasoning-overrun test above, but for the review leg: the overrun is
    // charged to both `spend_usd` and `review_cost_usd`.
    expect(reverted.spend_usd).toBeGreaterThanOrEqual(100);
    expect(reverted.review_cost_usd).toBeGreaterThanOrEqual(100);
  });
});

describe('runRetries blindness (design R-2iii)', () => {
  it('shows the reviewer only base vs the candidate: no objection text, no retry/attempt wording', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const objectionDetail = 'VERY_DISTINCTIVE_OBJECTION_TEXT_1234';
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    let seenInstructions = '';
    let seenContext: unknown;
    const reviewJudge: FileJudge = {
      kind: 'fake-review',
      async judge(input) {
        seenInstructions = input.instructions;
        seenContext = input.context;
        return {
          findings: [],
          confidence: 'high',
          summary_en: 'ok',
          decision: 'defensible',
          tokens: 10,
        };
      },
    };
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          [
            'a',
            prepared({
              base,
              head,
              path: 'src/data/2026-2030/promises/a.json',
              firstPassFindings: [
                finding({ category: 'evidence_mismatch', detail: objectionDetail }),
              ],
            }),
          ],
        ]),
        relabelJudge,
        reviewJudge,
      }),
    );
    expect(acceptedOf(results).attempt).toBe(1);
    const serializedContext = JSON.stringify(seenContext);
    expect(serializedContext).not.toContain(objectionDetail);
    expect(serializedContext.toLowerCase()).not.toContain('retry');
    expect(serializedContext.toLowerCase()).not.toContain('attempt');
    expect(serializedContext.toLowerCase()).not.toContain('objection');
    expect(seenInstructions.toLowerCase()).not.toContain('retry');
    expect(seenInstructions.toLowerCase()).not.toContain('attempt');
    expect(seenInstructions.toLowerCase()).not.toContain('objection');
  });

  it("the reviewer is never told it's a retry: never shown the original head's own verdict/reasoning", async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const distinctiveHeadReasoning = 'HEAD_ONLY_REASONING_SENTINEL_5678';
    const headWithSentinel = {
      ...head,
      verdict: { ...head.verdict, reasoning: distinctiveHeadReasoning },
    } as PromiseRecord;
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    let seenContext: unknown;
    const reviewJudge: FileJudge = {
      kind: 'fake-review',
      async judge(input) {
        seenContext = input.context;
        return {
          findings: [],
          confidence: 'high',
          summary_en: 'ok',
          decision: 'defensible',
          tokens: 10,
        };
      },
    };
    await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          [
            'a',
            prepared({ base, head: headWithSentinel, path: 'src/data/2026-2030/promises/a.json' }),
          ],
        ]),
        relabelJudge,
        reviewJudge,
      }),
    );
    // The reviewer sees the CANDIDATE's own (rewritten) reasoning as "head" in its context, never
    // the original head's own reasoning this retry exists to get away from.
    expect(JSON.stringify(seenContext)).not.toContain(distinctiveHeadReasoning);
  });

  it("an accepted candidate's cache key equals reviewing the same candidate as a first pass", async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    let judgeCalls = 0;
    const countingReviewJudge: FileJudge = {
      kind: 'fake-review',
      async judge() {
        judgeCalls++;
        return {
          findings: [],
          confidence: 'high',
          summary_en: 'ok',
          decision: 'defensible',
          tokens: 10,
        };
      },
    };
    const sharedReviewCache = createReviewMemoryCache();
    const path = 'src/data/2026-2030/promises/a.json';
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', path)],
        preparedById: new Map([['a', prepared({ base, head, path })]]),
        relabelJudge,
        reviewJudge: countingReviewJudge,
        reviewCache: sharedReviewCache,
      }),
    );
    const accepted = acceptedOf(results);
    expect(judgeCalls).toBe(1);

    // "Committed and reviewed again as a first-pass head file": the SAME candidate, through
    // `reviewCandidate` again, sharing the SAME cache — if the cache key truly matches, this is a
    // hit and the counting judge is never called a second time.
    const confirmation = await reviewCandidate({
      path,
      id: 'a',
      term: TERM,
      base,
      candidate: accepted.record,
      fetchText,
      judge: countingReviewJudge,
      judgeKind: 'fake-review',
      model: 'claude-opus-5-5',
      rulesText: 'verdict rules text',
      cache: sharedReviewCache,
      budget: createBudget(10),
    });
    expect(judgeCalls).toBe(1);
    expect(confirmation.decision).toBe('defensible');
  });

  it('never lets a leaked objection reach the reviewer: an ECHOING writer is caught before any review call', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    const LEAKED_DETAIL = 'REJECTED_BECAUSE_XYZ123 is wrong about this document';
    // A writer that echoes the OBJECTION's own text back into its reasoning (not the whole prompt,
    // which also contains ordinary prompt vocabulary — "Anteckning" — that the EXISTING validator
    // already rejects for an unrelated reason; this isolates the real leak path code review found:
    // the objection note `./retry-candidate.ts`'s `buildObjectionNotes` shows the writer for
    // `false_absence_claim`/`unit_error`/`false_decision_claim` is meant as a hypothesis to check,
    // never to repeat, but nothing stops a model from repeating it anyway).
    const echoingReasoningJudge: ReasoningJudge = {
      kind: 'fake-echo',
      async write(prompt) {
        const m = /tidigare motiveringen: (.*?)\. Kontrollera/s.exec(prompt);
        const leaked = m?.[1] ?? '';
        return { reasoning: `Vanlig motivering om löftet. ${leaked}.`, cost_usd: 0.01 };
      },
    };
    let reviewCalls = 0;
    const reviewJudge: FileJudge = {
      kind: 'fake-review',
      async judge() {
        reviewCalls++;
        throw new Error('must never be called: a leak must stop this attempt before any review');
      },
    };
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          [
            'a',
            prepared({
              base,
              head,
              path: 'src/data/2026-2030/promises/a.json',
              firstPassFindings: [
                finding({ category: 'false_absence_claim', detail: LEAKED_DETAIL }),
              ],
            }),
          ],
        ]),
        relabelJudge,
        reasoningJudge: echoingReasoningJudge,
        reviewJudge,
      }),
    );
    expect(reviewCalls).toBe(0);
    const reverted = revertedOf(results);
    expect(reverted.reason).toMatch(/leaked retry context/);
    // The guard reports a 40-char WINDOW of the leaked text, not necessarily the whole string.
    expect(reverted.reason).toContain(LEAKED_DETAIL.slice(0, 40));
  });

  it('catches a PARTIAL echo of an objection detail (only the first 60 characters)', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    const LEAKED_DETAIL =
      'REJECTED_BECAUSE_XYZ123 is wrong about this document and the designation Bet. 2026/27:CU10 too';
    const partialEchoJudge: ReasoningJudge = {
      kind: 'fake-partial-echo',
      async write(prompt) {
        const m = /tidigare motiveringen: (.*?)\. Kontrollera/s.exec(prompt);
        const leaked = (m?.[1] ?? '').slice(0, 60); // only the FIRST 60 characters, not the whole detail
        return { reasoning: `Vanlig motivering om löftet. ${leaked}`, cost_usd: 0.01 };
      },
    };
    let reviewCalls = 0;
    const reviewJudge: FileJudge = {
      kind: 'fake-review',
      async judge() {
        reviewCalls++;
        throw new Error('must never be called: a partial leak must stop this attempt too');
      },
    };
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          [
            'a',
            prepared({
              base,
              head,
              path: 'src/data/2026-2030/promises/a.json',
              firstPassFindings: [
                finding({ category: 'false_absence_claim', detail: LEAKED_DETAIL }),
              ],
            }),
          ],
        ]),
        relabelJudge,
        reasoningJudge: partialEchoJudge,
        reviewJudge,
      }),
    );
    expect(reviewCalls).toBe(0);
    const reverted = revertedOf(results);
    expect(reverted.reason).toMatch(/leaked retry context/);
    expect(reverted.reason).toMatch(/objection's own detail text/);
  });

  it("catches a PARTIAL echo of the relabel's own reason_en (one clause, evidence_mismatch category)", async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    // `evidence_mismatch` is NOT one of the three REASONING_OBJECTION_CATEGORIES, so this leak can
    // only come through `note_en` (== the relabel's own `reason_en`) feeding `reasoningItemsFor`'s
    // `note` field — never through `buildObjectionNotes`.
    const LEAKED_REASON =
      'this document contradicts the promise and should never be cited as supporting evidence here';
    const partialReasonEchoJudge: ReasoningJudge = {
      kind: 'fake-partial-reason-echo',
      async write(prompt) {
        // Echo only ONE CLAUSE of the note (which `reasoningItemsFor` renders as "Anteckning: ...")
        // — not the whole sentence, and never via the objection-note path at all.
        const m = /Anteckning: (.*?)(?:\n|$)/.exec(prompt);
        const wholeNote = m?.[1] ?? '';
        const clause = wholeNote.slice(0, Math.min(45, wholeNote.length));
        return { reasoning: `Vanlig motivering om löftet. ${clause}`, cost_usd: 0.01 };
      },
    };
    // Override P1's reason_en to the leaked text (the match() helper's default reason is short).
    const relabelWithReason: RelabelJudge = {
      kind: 'fake-relabel-reason',
      async relabel() {
        return {
          documents: [
            { ...match('P1', SENTENCE_P1, 'high'), reason_en: LEAKED_REASON },
            noMatch('S1'),
          ],
          tokens: 10,
          cost_usd: 0.01,
        };
      },
    };
    let reviewCalls = 0;
    const reviewJudge: FileJudge = {
      kind: 'fake-review',
      async judge() {
        reviewCalls++;
        throw new Error(
          'must never be called: a partial reason_en leak must stop this attempt too',
        );
      },
    };
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          [
            'a',
            prepared({
              base,
              head,
              path: 'src/data/2026-2030/promises/a.json',
              firstPassFindings: [finding({ category: 'evidence_mismatch', detail: 'unrelated' })],
            }),
          ],
        ]),
        relabelJudge: relabelWithReason,
        reasoningJudge: partialReasonEchoJudge,
        reviewJudge,
      }),
    );
    expect(reviewCalls).toBe(0);
    const reverted = revertedOf(results);
    expect(reverted.reason).toMatch(/leaked retry context/);
    expect(reverted.reason).toMatch(/relabel's own reason_en/);
  });

  it('does NOT revert a clean candidate whose reasoning happens to use an ordinary Swedish word ("omprövning")', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    // Genuine, non-leaking reasoning that happens to use "omprövning" ("reconsideration") — an
    // ordinary Swedish word unrelated to this project's own retry framing (code review round 2:
    // a flat word-list guard wrongly reverted exactly this shape of clean candidate).
    const ordinaryWordJudge: ReasoningJudge = {
      kind: 'fake-ordinary-word',
      async write() {
        return {
          reasoning:
            'Regeringen har genomfört en omprövning av reglerna för vattenkraften under perioden.',
          cost_usd: 0.01,
        };
      },
    };
    const reviewJudge = sequentialReviewJudge([{ findings: [], confidence: 'high' }]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reasoningJudge: ordinaryWordJudge,
        reviewJudge,
      }),
    );
    expect(acceptedOf(results).attempt).toBe(1);
  });

  it.each([
    'En granskare invände att dokumentet inte stödjer löftet.',
    'Granskaren påpekade att detta är fel.',
    'Tidigare motivering var felaktig på den här punkten.',
    'Invändningen stämmer inte med dokumentets text.',
    'Den förra motiveringen innehöll ett misstag.',
    // Round 4 code review: forms the round-3 stems still missed.
    'Granskarna har noterat flera brister i underlaget.',
    'Den tidigare motiveringens slutsats höll inte.',
    'Tidigare motiveringar har visat sig felaktiga.',
    'Den tidigare angivna motiveringen stämde inte.',
    'Den tidigare,motiveringen var fel.',
    'Granskaren invänder mot detta påstående.',
    'Det har invänts mot detta i efterhand.',
    'De tidigare motiveringarnas slutsatser höll inte.',
  ])(
    'catches a Swedish PARAPHRASE of the retry framing, not just the exact template phrase: %s',
    async (leakedSentence) => {
      const base = basePromise();
      const head = headWithDocs([PROP, SOU]);
      const { judge: relabelJudge } = sequentialRelabelJudge([
        [match('P1', SENTENCE_P1), noMatch('S1')],
      ]);
      const paraphrasingJudge: ReasoningJudge = {
        kind: 'fake-paraphrase',
        async write() {
          return {
            reasoning: `Regeringen har vidtagit åtgärder i frågan. ${leakedSentence}`,
            cost_usd: 0.01,
          };
        },
      };
      let reviewCalls = 0;
      const reviewJudge: FileJudge = {
        kind: 'fake-review',
        async judge() {
          reviewCalls++;
          throw new Error('must never be called: a paraphrased leak must stop this attempt too');
        },
      };
      const results = await runRetries(
        baseRunOpts({
          items: [item('a', 'src/data/2026-2030/promises/a.json')],
          preparedById: new Map([
            [
              'a',
              prepared({
                base,
                head,
                path: 'src/data/2026-2030/promises/a.json',
                firstPassFindings: [
                  finding({ category: 'evidence_mismatch', detail: 'unrelated' }),
                ],
              }),
            ],
          ]),
          relabelJudge,
          reasoningJudge: paraphrasingJudge,
          reviewJudge,
        }),
      );
      expect(reviewCalls).toBe(0);
      const reverted = revertedOf(results);
      expect(reverted.reason).toMatch(/leaked retry context/);
      expect(reverted.reason).toMatch(/retry\/reviewer process framing/);
    },
  );

  it('does NOT revert a clean candidate whose reasoning uses the legitimate plural "invändningar"', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    // "invändningar" ("objections", plural) is a real, legitimate subject-matter word distinct
    // from the "invände"/"invändningen" singular forms the guard matches (code review round 3:
    // confirmed by grep that this plural form occurs in at least one genuine committed promise).
    const pluralWordJudge: ReasoningJudge = {
      kind: 'fake-plural-word',
      async write() {
        return {
          reasoning: 'Regeringen har bemött invändningar från flera remissinstanser i ärendet.',
          cost_usd: 0.01,
        };
      },
    };
    const reviewJudge = sequentialReviewJudge([{ findings: [], confidence: 'high' }]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reasoningJudge: pluralWordJudge,
        reviewJudge,
      }),
    );
    expect(acceptedOf(results).attempt).toBe(1);
  });

  it('does NOT revert a clean candidate whose reasoning uses the ordinary verb "granskar"', async () => {
    const base = basePromise();
    const head = headWithDocs([PROP, SOU]);
    const { judge: relabelJudge } = sequentialRelabelJudge([
      [match('P1', SENTENCE_P1), noMatch('S1')],
    ]);
    // "granskar" ("reviews/examines", a plain verb about an authority's own activity) must stay
    // unmatched — only the NOUN "granskare" and its inflections (granskaren/granskarens/
    // granskares/granskarna/granskarnas) are retry/reviewer-process framing.
    const verbWordJudge: ReasoningJudge = {
      kind: 'fake-verb-word',
      async write() {
        return {
          reasoning: 'Myndigheten granskar ansökningar varje år enligt sitt uppdrag.',
          cost_usd: 0.01,
        };
      },
    };
    const reviewJudge = sequentialReviewJudge([{ findings: [], confidence: 'high' }]);
    const results = await runRetries(
      baseRunOpts({
        items: [item('a', 'src/data/2026-2030/promises/a.json')],
        preparedById: new Map([
          ['a', prepared({ base, head, path: 'src/data/2026-2030/promises/a.json' })],
        ]),
        relabelJudge,
        reasoningJudge: verbWordJudge,
        reviewJudge,
      }),
    );
    expect(acceptedOf(results).attempt).toBe(1);
  });
});
