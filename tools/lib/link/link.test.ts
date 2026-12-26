import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HD01SOU1_TEXT } from '../riksdag-text.fixtures.ts';
import { createFileCache, createMemoryCache } from './cache.ts';
import { linkConfigSchema, parseLinkConfig, type LinkConfig } from './config.ts';
import { candidatePairs, chamberLines, loadLinkInputs, renderEvidence } from './inputs.ts';
import {
  createApiJudge,
  createFakeJudge,
  createJudge,
  JudgeError,
  isTransientJudgeError,
  judgeFor,
  parseApiJudgement,
  parseClaudeJudgement,
  type Judge,
  type Judgement,
} from './judge.ts';
import { buildLinkPlan, requestKey, type LinkPair, type LinkPromise } from './plan.ts';
import {
  buildAgreementReport,
  collectResults,
  formatAgreementReport,
  isProposal,
} from './report.ts';
import { executeLinkRun } from './run.ts';
import { classifyLinkPlan, runLinkPlan } from './runner.ts';

const config: LinkConfig = parseLinkConfig({
  name: 'test',
  judge: { kind: 'fake', model: 'fake' },
  template_version: 'v1',
  instructions: 'Judge the pair.',
  inputs: {
    promises: { term: '2022-2026', id_prefix: '' },
    pairs: { kind: 'eval-pairs', pairs_file: 'eval/pairs.json' },
  },
  evidence: { max_tokens: 1000, chars_per_token: 3 },
  thresholds: { accept_labels: ['match', 'partial'], min_confidence: 'medium' },
  budget: { max_cost_usd: 1, usd_per_million_tokens: 1 },
});

const promise: LinkPromise = {
  id: 'p1',
  title: 'Förlossningsvård',
  text: 'Satsa på förlossningsvård och mödravård i hela landet.',
};
const promises = new Map([[promise.id, promise]]);
const pair = (id: string, over: Partial<LinkPair> = {}): LinkPair => ({
  id: `p1::${id}`,
  promise_id: 'p1',
  document_id: id,
  document_title: `Doc ${id}`,
  doktyp: 'bet',
  label: null,
  ...over,
});
const evidenceByDoc: Record<string, string> = {
  d1: 'Typ: bet\nTitel: Doc d1\n\nUtskottet föreslår satsning på förlossningsvård och mödravård i landet.',
  d2: 'Typ: dir\nTitel: Doc d2\n\nHelt annat ämne: skogsbruk och jakt.',
  d3: 'Typ: prop\nTitel: Doc d3\n\nFörlossningsvård nämns i förbigående.',
};
const evidenceFor = (p: LinkPair) => evidenceByDoc[p.document_id]!;

describe('config', () => {
  it('parses the committed config and rejects unknown keys', () => {
    const raw = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../link-configs/eval-v1.json'), 'utf8'),
    );
    expect(() => parseLinkConfig(raw)).not.toThrow();
    expect(() => parseLinkConfig({ ...raw, thresholdz: {} })).toThrow();
    expect(linkConfigSchema.safeParse({ ...raw, judge: { kind: 'jev', model: 'x' } }).success).toBe(
      false,
    );
  });

  it('accepts found_by and documents_since on candidates pairs, and rejects a typo key', () => {
    const base = {
      ...config,
      inputs: {
        ...config.inputs,
        pairs: { kind: 'candidates' as const, min_relevance: 0.5, max_per_promise: 5 },
      },
    };
    expect(() => parseLinkConfig(base)).not.toThrow();
    const withNewKeys = {
      ...base,
      inputs: {
        ...base.inputs,
        pairs: { ...base.inputs.pairs, found_by: 'score:run-a', documents_since: '2026-01-01' },
      },
    };
    expect(() => parseLinkConfig(withNewKeys)).not.toThrow();
    const typo = {
      ...base,
      inputs: {
        ...base.inputs,
        pairs: { ...base.inputs.pairs, found_byy: 'score:run-a' },
      },
    };
    expect(() => parseLinkConfig(typo)).toThrow();
  });
});

describe('judges', () => {
  it('fake judge is deterministic and separates matching from unrelated text', async () => {
    const j = createFakeJudge();
    const input = (d: string) => ({ instructions: 'x', promise, evidence: evidenceByDoc[d]! });
    const a = await j.judge(input('d1'));
    expect(await j.judge(input('d1'))).toEqual(a);
    expect(a.judgement.label).toBe('match');
    expect(a.judgement.stage).toBe('definitive');
    expect((await j.judge(input('d2'))).judgement.label).toBe('no_match');
    expect((await j.judge(input('d2'))).judgement.stage).toBe('preparatory');
  });

  it('the claude judge refuses to run with an API key set', () => {
    expect(() => createJudge('claude', 'haiku', { ANTHROPIC_API_KEY: 'sk-x' })).toThrow(
      /subscription/,
    );
    expect(() => createJudge('claude', 'haiku', { ANTHROPIC_AUTH_TOKEN: 'x' })).toThrow(
      /subscription/,
    );
    expect(createJudge('claude', 'haiku', {}).kind).toBe('claude');
  });

  it('the api judge needs the ci-api-billing gate, and unknown kinds fail', () => {
    expect(() => createJudge('api', 'haiku', {})).toThrow(/--ci-api-billing/);
    expect(() =>
      createJudge(
        'api',
        'haiku',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: false },
      ),
    ).toThrow(/--ci-api-billing/);
    expect(
      createJudge(
        'api',
        'claude-haiku-5-5',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: true },
      ).kind,
    ).toBe('api');
    expect(() => createJudge('nope', 'x', {})).toThrow(/unknown judge kind/);
  });

  it('the api judge fails fast on an unpriced model, before any request could be sent', () => {
    // Gate conditions all satisfied; "sonnet" (an Agent SDK alias, not a Messages API model id) has
    // no price-table entry, so this must throw on the price lookup, not reach the judge/network call.
    expect(() =>
      createJudge(
        'api',
        'sonnet',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: true },
      ),
    ).toThrow(/no price table entry/);
  });

  it('a dry run gets a judge that refuses to be called and needs no credentials', async () => {
    const j = judgeFor('api', 'haiku', true, {});
    await expect(j.judge({ instructions: '', promise, evidence: '' })).rejects.toThrow(/dry run/);
  });

  const good: Judgement = {
    label: 'partial',
    stage: 'preparatory',
    confidence: 'high',
    reason: 'r',
  };
  const usage = { input_tokens: 5, output_tokens: 3 };
  it('parses a claude result, summing all token categories', () => {
    const base = { subtype: 'success', is_error: false, structured_output: good, usage };
    const r = parseClaudeJudgement({
      ...base,
      modelUsage: {
        haiku: {
          inputTokens: 1,
          outputTokens: 2,
          cacheReadInputTokens: 3,
          cacheCreationInputTokens: 4,
        },
      },
    });
    expect(r).toEqual({ judgement: good, tokens: 10 });
    expect(parseClaudeJudgement({ ...base, modelUsage: {} }).tokens).toBe(5);
    expect(() =>
      parseClaudeJudgement({ ...base, structured_output: { label: 'maybe' }, modelUsage: {} }),
    ).toThrow(/schema/);
    expect(() =>
      parseClaudeJudgement({
        ...base,
        is_error: true,
        result: 'rate limited',
        api_error_status: 429,
        modelUsage: {},
      }),
    ).toThrow(/429.*rate limited/);
  });

  it('marks a claude error_max_turns as transient, other non-HTTP failures as fatal', () => {
    const failed = (subtype: string) => {
      try {
        parseClaudeJudgement({
          subtype,
          is_error: true,
          errors: ['Reached maximum number of turns (1)'],
          usage,
          modelUsage: {},
        });
      } catch (err) {
        return err;
      }
      throw new Error('expected a throw');
    };
    expect(isTransientJudgeError(failed('error_max_turns'))).toBe(true);
    expect(isTransientJudgeError(failed('error_during_execution'))).toBe(false);
  });

  it('uses the cost the claude result reports', () => {
    const m = (costUSD: number) => ({
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUSD,
    });
    const r = parseClaudeJudgement({
      subtype: 'success',
      is_error: false,
      structured_output: good,
      usage,
      modelUsage: { a: m(0.01), b: m(0.02) },
    } as never);
    expect(r.cost_usd).toBeCloseTo(0.03);
  });

  it('parses an api response that calls the judgement tool', () => {
    const r = parseApiJudgement({
      content: [{ type: 'text' }, { type: 'tool_use', name: 'judgement', input: good }],
      usage: { ...usage, cache_read_input_tokens: 10, cache_creation_input_tokens: null },
    });
    expect(r).toEqual({ judgement: good, tokens: 18 });
    expect(() =>
      parseApiJudgement({
        content: [{ type: 'tool_use', name: 'judgement', input: { label: 'maybe' } }],
        usage,
      }),
    ).toThrow(/no valid judgement/);
  });

  it('raises a clear error when the model replies without calling the judgement tool (tool_choice is auto)', () => {
    expect(() => parseApiJudgement({ content: [], usage })).toThrow(
      /did not call the `judgement` tool/,
    );
    expect(() => parseApiJudgement({ content: [{ type: 'text' }], usage })).toThrow(
      /did not call the `judgement` tool/,
    );
  });

  it('computes cost from real usage at the per-model price when a model is given', () => {
    const r = parseApiJudgement(
      {
        content: [{ type: 'tool_use', name: 'judgement', input: good }],
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          cache_read_input_tokens: 10,
          cache_creation_input_tokens: 5,
        },
      },
      'claude-sonnet-5-5',
    );
    // $2/$10 per MTok input/output, cache read 10%, cache write 125% of input price.
    const expected = (100 * 2 + 50 * 10 + 10 * 0.2 + 5 * 2.5) / 1e6;
    expect(r.cost_usd).toBeCloseTo(expected);
  });

  it('createApiJudge uses a stubbed client, parses tool output and reports real cost', async () => {
    const create = async () => ({
      content: [{ type: 'tool_use', name: 'judgement', input: good }],
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiJudge('claude-haiku-5-5', stub);
    expect(judge.kind).toBe('api');
    const res = await judge.judge({ instructions: 'x', promise, evidence: 'e' });
    expect(res.judgement).toEqual(good);
    expect(res.tokens).toBe(15);
    expect(res.cost_usd).toBeCloseTo((10 * 0.1 + 5 * 0.5) / 1e6);
  });

  it('createApiJudge uses tool_choice auto with a strict tool and instructs the model to always call it', async () => {
    let capturedRequest: Record<string, unknown> | undefined;
    const create = async (req: Record<string, unknown>) => {
      capturedRequest = req;
      return {
        content: [{ type: 'tool_use', name: 'judgement', input: good }],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    };
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiJudge('claude-haiku-5-5', stub);
    await judge.judge({ instructions: 'x', promise, evidence: 'e' });
    expect(capturedRequest?.tool_choice).toEqual({ type: 'auto' });
    const tools = capturedRequest?.tools as Array<{ name: string; strict?: boolean }>;
    expect(tools[0]?.strict).toBe(true);
    expect(capturedRequest?.system).toMatch(/always call/i);
  });

  it('createApiJudge raises a clear error when the model does not call the judgement tool', async () => {
    const create = async () => ({
      content: [{ type: 'text', text: 'I am not calling a tool.' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiJudge('claude-haiku-5-5', stub);
    await expect(judge.judge({ instructions: 'x', promise, evidence: 'e' })).rejects.toThrow(
      /did not call the `judgement` tool/,
    );
  });
});

describe('plan and cache keys', () => {
  const key = (
    c: Pick<LinkConfig, 'judge' | 'template_version' | 'instructions'>,
    p = promise,
    e = 'ev',
  ) => requestKey(c, p, e);

  it('key depends on judge kind, model, template version, promise and evidence text', () => {
    const k = key(config);
    expect(key(config)).toBe(k);
    expect(key({ ...config, judge: { kind: 'claude', model: 'fake' } })).not.toBe(k);
    expect(key({ ...config, judge: { kind: 'fake', model: 'other' } })).not.toBe(k);
    expect(key({ ...config, template_version: 'v2' })).not.toBe(k);
    expect(key({ ...config, instructions: config.instructions + ' edited' })).not.toBe(k);
    expect(key(config, { ...promise, text: 'changed' })).not.toBe(k);
    expect(key(config, promise, 'ev2')).not.toBe(k);
  });

  it('is deterministic, sorted and shares a request between pairs with identical input', () => {
    const pairs = [pair('d2'), pair('d1'), pair('d1b', { document_id: 'd1' })];
    const a = buildLinkPlan(config, pairs, promises, evidenceFor);
    const b = buildLinkPlan(config, [...pairs].reverse(), promises, evidenceFor);
    expect(a.plan_hash).toBe(b.plan_hash);
    expect(a.pairs.map((x) => x.pair.id)).toEqual([...a.pairs.map((x) => x.pair.id)].sort());
    // p1::d1 and p1::d1b show the judge the same evidence under the same promise.
    expect(a.pairs).toHaveLength(3);
    expect(a.requests).toHaveLength(2);
    expect(a.estimated_input_tokens).toBeGreaterThan(0);
  });

  it('rejects a pair whose promise is unknown', () => {
    expect(() =>
      buildLinkPlan(config, [pair('d1', { promise_id: 'zz' })], promises, evidenceFor),
    ).toThrow(/no promise zz/);
  });
});

describe('runner', () => {
  const plan = buildLinkPlan(config, [pair('d1'), pair('d2'), pair('d3')], promises, evidenceFor);
  const base = { instructions: config.instructions, maxCostUsd: 1, usdPerMillionTokens: 1 };

  it('sends everything once, then a re-run is fully cached', async () => {
    const cache = createMemoryCache();
    let calls = 0;
    const fake = createFakeJudge();
    const judge: Judge = { kind: 'fake', judge: (i) => (calls++, fake.judge(i)) };
    const s1 = await runLinkPlan(plan, { ...base, judge, cache });
    expect(s1).toMatchObject({ status: 'complete', sent: 3, cached: 0, remaining: 0 });
    expect(classifyLinkPlan(plan, cache)).toMatchObject({ cached: 3, to_send: 0 });
    const s2 = await runLinkPlan(plan, { ...base, judge, cache });
    expect(s2).toMatchObject({ status: 'complete', sent: 0, cached: 3 });
    expect(calls).toBe(3);
  });

  it('resumes after a failure: completed requests stay cached', async () => {
    const cache = createMemoryCache();
    const fake = createFakeJudge();
    let n = 0;
    const flaky: Judge = {
      kind: 'fake',
      judge: async (i) => {
        if (++n === 2) throw new Error('rate limited');
        return fake.judge(i);
      },
    };
    const s1 = await runLinkPlan(plan, { ...base, judge: flaky, cache, concurrency: 1 });
    expect(s1).toMatchObject({ status: 'failed', sent: 1, remaining: 2, error: 'rate limited' });
    const s2 = await runLinkPlan(plan, { ...base, judge: fake, cache, concurrency: 1 });
    expect(s2).toMatchObject({ status: 'complete', sent: 2, cached: 1 });
  });

  it('skips transient errors (429/529/5xx) and continues, but stops on others', async () => {
    const fake = createFakeJudge();
    const failWith = (err: Error): Judge => {
      let n = 0;
      return {
        kind: 'fake',
        judge: async (i) => (++n === 1 ? Promise.reject(err) : fake.judge(i)),
      };
    };
    for (const status of [429, 529, 503]) {
      const cache = createMemoryCache();
      const s = await runLinkPlan(plan, {
        ...base,
        judge: failWith(new JudgeError('overloaded', status)),
        cache,
        concurrency: 1,
      });
      expect(s).toMatchObject({ status: 'incomplete', sent: 2, skipped: 1, remaining: 1 });
      const s2 = await runLinkPlan(plan, { ...base, judge: fake, cache, concurrency: 1 });
      expect(s2).toMatchObject({ status: 'complete', sent: 1, skipped: 0 });
    }
    const s = await runLinkPlan(plan, {
      ...base,
      judge: failWith(new JudgeError('bad request', 400)),
      cache: createMemoryCache(),
      concurrency: 1,
    });
    expect(s).toMatchObject({ status: 'failed', sent: 0, skipped: 0 });
  });

  it('counts the cost the judge reports instead of the flat price', async () => {
    const fake = createFakeJudge();
    const judge: Judge = {
      kind: 'fake',
      judge: async (i) => ({ ...(await fake.judge(i)), cost_usd: 0.4 }),
    };
    const s = await runLinkPlan(plan, {
      ...base,
      judge,
      cache: createMemoryCache(),
      concurrency: 1,
      maxCostUsd: 0.3,
    });
    // After one request at a reported $0.40 the next estimate is stopped by the $0.30 cap.
    expect(s).toMatchObject({ status: 'budget_exceeded', sent: 1 });
    expect(s.cost_usd).toBeCloseTo(0.4);
  });

  it('stops at the budget guard before spending beyond the cap', async () => {
    const cache = createMemoryCache();
    const s = await runLinkPlan(plan, {
      ...base,
      judge: createFakeJudge(),
      cache,
      concurrency: 1,
      maxCostUsd: plan.requests[0]!.estimated_cost_usd * 1.5,
    });
    expect(s.status).toBe('budget_exceeded');
    expect(s.sent).toBeLessThan(3);
    expect(cache.size()).toBe(s.sent);
  });
});

// Recovery (hemsida-4np.21.9): a run interrupted by the cost cap must be picked up by the next
// invocation without re-sending what the earlier one already paid for, from a REAL disk cache (not
// just the in-memory one `runner`'s own tests use), and independent of the run's own name/id.
describe('recovery (hemsida-4np.21.9)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  function tmpCacheDir(): string {
    const dir = mkdtempSync(resolve(tmpdir(), 'link-recovery-'));
    dirs.push(dir);
    return dir;
  }

  // An empty promise title makes the plan's pre-send ESTIMATE (plan.ts's `requestKey`/token count,
  // which includes the title) exactly equal to the fake judge's ACTUAL reported cost (which does
  // not), so the budget guard's arithmetic below is exact rather than approximate.
  const recoveryPromise: LinkPromise = {
    id: 'pr',
    title: '',
    text: 'Satsa på förlossningsvård och mödravård i hela landet.',
  };
  const recoveryPromises = new Map([[recoveryPromise.id, recoveryPromise]]);
  const recoveryEvidence: Record<string, string> = {
    r1: 'Typ: bet\nTitel: Doc r1\n\nFörlossningsvård är prioriterat i detta dokument.',
    r2: 'Typ: bet\nTitel: Doc r2\n\nMödravård är prioriterat i detta andra dokument.',
    r3: 'Typ: bet\nTitel: Doc r3\n\nHela landet nämns i detta tredje dokumentet.',
  };
  const recoveryPair = (id: string): LinkPair => ({
    id: `pr::${id}`,
    promise_id: 'pr',
    document_id: id,
    document_title: `Doc ${id}`,
    doktyp: 'bet',
    label: null,
  });
  const recoveryEvidenceFor = (p: LinkPair) => recoveryEvidence[p.document_id]!;
  const recoveryPlan = buildLinkPlan(
    config,
    [recoveryPair('r1'), recoveryPair('r2'), recoveryPair('r3')],
    recoveryPromises,
    recoveryEvidenceFor,
  );

  it('two invocations sharing a disk cache dir: capped after N of M, the next sends exactly M-N', async () => {
    const cacheDir = tmpCacheDir();
    const [e1, e2, e3] = recoveryPlan.requests.map((r) => r.estimated_cost_usd);
    // Stops after sending 2 of 3: the cap sits exactly between the running total after 2 sends and
    // what sending the 3rd would cost (the empty-title trick above makes "running total" exact, not
    // an estimate).
    const cap = e1! + e2! + e3! / 2;
    let calls = 0;
    const countingFake: Judge = {
      kind: 'fake',
      judge: (i) => (calls++, createFakeJudge().judge(i)),
    };
    const s1 = await runLinkPlan(recoveryPlan, {
      instructions: config.instructions,
      usdPerMillionTokens: config.budget.usd_per_million_tokens,
      judge: countingFake,
      cache: createFileCache(cacheDir),
      concurrency: 1,
      maxCostUsd: cap,
    });
    expect(s1.status).toBe('budget_exceeded');
    expect(s1.sent).toBe(2);
    expect(s1.remaining).toBe(1);
    expect(calls).toBe(2);

    // Second invocation: a fresh in-process cache object re-opened from the SAME disk directory
    // (simulating a new workflow run that restored the cache via actions/cache), ample budget.
    const s2 = await runLinkPlan(recoveryPlan, {
      instructions: config.instructions,
      usdPerMillionTokens: config.budget.usd_per_million_tokens,
      judge: countingFake,
      cache: createFileCache(cacheDir),
      concurrency: 1,
      maxCostUsd: 1000,
    });
    expect(s2.status).toBe('complete');
    expect(s2.sent).toBe(1); // exactly M-N: the 2 already-judged pairs cost 0 new requests.
    expect(s2.cached).toBe(2);
    expect(calls).toBe(3); // never re-judged the 2 pairs the first invocation already paid for.
  });

  it('the cache key never folds in the run name, so a new GITHUB_RUN_ID still hits the cache', () => {
    // riksdag-incremental.ts names each generated link config `<term>-<since>-<GITHUB_RUN_ID>`; two
    // runs on the same window differ only in that suffix. requestKey must give the same key for both.
    const runA = { ...config, name: '2022-2026-2026-11-17-111111' };
    const runB = { ...config, name: '2022-2026-2026-11-17-999999' };
    expect(requestKey(runA, recoveryPromise, recoveryEvidence.r1!)).toBe(
      requestKey(runB, recoveryPromise, recoveryEvidence.r1!),
    );
  });
});

describe('agreement report', () => {
  const j = (
    label: Judgement['label'],
    stage: Judgement['stage'] = 'definitive',
    confidence: Judgement['confidence'] = 'high',
  ) => ({ label, stage, confidence, reason: 'r' }) satisfies Judgement;
  const results = (m: Record<string, Judgement>) =>
    Object.entries(m).map(([id, judgement]) => ({
      pair_id: id,
      promise_id: 'p1',
      document_id: id,
      judgement,
      proposed: isProposal(judgement, config.thresholds),
    }));

  it('applies the thresholds', () => {
    expect(isProposal(j('match'), config.thresholds)).toBe(true);
    expect(isProposal(j('match', 'definitive', 'low'), config.thresholds)).toBe(false);
    expect(isProposal(j('no_match'), config.thresholds)).toBe(false);
    expect(isProposal(j('contradicts'), config.thresholds)).toBe(false);
  });

  it('counts exact, relevance and stage agreement against the hand labels', () => {
    const pairs = [
      pair('a', { id: 'a', label: 'match', stage: 'definitive' }),
      pair('b', { id: 'b', label: 'partial', stage: 'preparatory' }),
      pair('c', { id: 'c', label: 'no_match' }),
      pair('d', { id: 'd', label: 'no_match' }),
      pair('e', { id: 'e', label: 'contradicts' }),
      pair('f', { id: 'f', label: null }),
      pair('g', { id: 'g', label: 'match' }),
    ];
    const r = buildAgreementReport(
      results({
        a: j('match'),
        b: j('match', 'definitive'),
        c: j('partial'),
        d: j('no_match'),
        e: j('contradicts'),
        f: j('match'),
      }),
      pairs,
    );
    expect(r.compared).toBe(5); // f is unlabelled, g has no judgement
    expect(r.exact_label).toEqual({ agree: 3, share: 0.6 });
    expect(r.relevance).toMatchObject({ tp: 2, fp: 1, fn: 0, tn: 1, precision: 2 / 3, recall: 1 });
    expect(r.stage).toEqual({ compared: 2, agree: 1, share: 0.5 });
    expect(r.proposed).toEqual({
      count: 3,
      hand_relevant: 2,
      hand_no_match: 1,
      hand_contradicts: 0,
    });
    expect(r.confusion.partial).toEqual({ match: 1 });
    expect(r.disagreements.map((d) => d.id)).toEqual(['b', 'c']);
    expect(formatAgreementReport(r)).toContain('3/5 exact');
  });
});

describe('evidence and inputs', () => {
  it('renders a header and sections and cuts at the character budget', () => {
    const doc = {
      dok_id: 'X',
      doktyp: 'bet',
      outcome: 'bifall' as const,
      sections: [
        { heading: 'Förslag', text: 'a'.repeat(200), est_tokens: 67 },
        { heading: '', text: 'b', est_tokens: 1 },
      ],
    };
    const full = renderEvidence(doc, 'Titel', 1000);
    expect(full).toContain('Typ: bet\nTitel: Titel\nDokument-id: X\nBeslut: bifall');
    expect(full).toContain('## Förslag');
    const cut = renderEvidence(doc, 'Titel', 100);
    expect(cut).toHaveLength(100);
    expect(cut).toContain('avkortat');
    expect(renderEvidence({ ...doc, sections: [] }, 'T', 1000)).toContain('ingen utdragen text');
  });

  it('says in the header where the chamber did not follow the committee (hemsida-x1oh)', () => {
    const doc = {
      dok_id: 'H901UbU7',
      doktyp: 'bet',
      outcome: 'bifall' as const,
      chamber: {
        text: 'Kammaren biföll dels reservation 2 under punkt 3, dels i övrigt utskottets förslag.',
        overrides: [
          { punkt: '3', rubrik: 'Digitala nationella prov', winner: 'reservation 2' },
          { punkt: '5', rubrik: '', winner: 'Avslagen' },
          { punkt: '6', rubrik: 'Budget', winner: 'ovrigtyrkande' },
        ],
      },
      sections: [{ heading: 'Förslag', text: 'a', est_tokens: 1 }],
    };
    const text = renderEvidence(doc, 'Titel', 5000);
    expect(text).toContain(
      'Beslut: bifall\nKammarens beslut: Kammaren biföll dels reservation 2 under punkt 3',
    );
    expect(text).toContain(
      'OBS: Under punkt 3 (Digitala nationella prov) blev utskottets förslag inte riksdagens beslut; kammaren biföll reservation 2 i stället.',
    );
    expect(text).toContain(
      'Under punkt 5 blev utskottets förslag inte riksdagens beslut; kammaren avslog utskottets förslag.',
    );
    expect(text).toContain('kammaren biföll ett annat yrkande än utskottets');
    expect(chamberLines({ text: 'X', overrides: [], conflicts: ['3'] })).toContain(
      'OBS: Beslutstexten och uppgifterna per punkt stämmer inte överens för punkt 3 (beslutstexten nämner en reservation, uppgifterna per punkt anger utskottets förslag). Vad som beslutades under den punkten är osäkert.',
    );
    // A plain decision adds nothing, so the evidence text (and its cache keys) stay as before.
    expect(chamberLines({ text: 'Kammaren biföll utskottets förslag.', overrides: [] })).toEqual(
      [],
    );
    expect(chamberLines(undefined)).toEqual([]);
    expect(
      renderEvidence(
        { ...doc, chamber: { text: 'Kammaren biföll utskottets förslag.', overrides: [] } },
        'Titel',
        5000,
      ),
    ).toBe(renderEvidence({ ...doc, chamber: undefined }, 'Titel', 5000));
  });

  it('picks candidates best-first, filters by relevance, type and prefix', () => {
    const c = (dok_id: string, doktyp: string, score: number, relevance?: number) => ({
      dok_id,
      doktyp,
      rm: '2024/25',
      beteckning: 'x',
      datum: '2025-01-01',
      titel: `T ${dok_id}`,
      organ: 'NU',
      url: 'u',
      found_by: ['all-keywords'],
      score,
      ...(relevance === undefined ? {} : { relevance }),
    });
    const files = [
      {
        promise_id: 'val2022-a',
        searched_at: '2026-01-01',
        window: { from: '', tom: '' },
        queries: [],
        candidates: [
          c('A', 'bet', 1, 0.9),
          c('B', 'bet', 3),
          c('C', 'mot', 5, 0.99),
          c('D', 'prop', 2, 0.6),
        ],
      },
      {
        promise_id: 'tido-b',
        searched_at: '2026-01-01',
        window: { from: '', tom: '' },
        queries: [],
        candidates: [c('A', 'bet', 1)],
      },
    ];
    const ids = (o: Parameters<typeof candidatePairs>[1]) =>
      candidatePairs(files, o).map((p) => p.id);
    expect(ids({ prefix: 'val2022-' })).toEqual(['val2022-a::A', 'val2022-a::D', 'val2022-a::B']);
    expect(ids({ prefix: 'val2022-', minRelevance: 0.5 })).toEqual([
      'val2022-a::A',
      'val2022-a::D',
    ]);
    expect(ids({ prefix: '', maxPerPromise: 1 })).toEqual(['val2022-a::A', 'tido-b::A']);
  });

  it('filters candidates by found_by and documents_since, and leaves both unset unchanged', () => {
    const c = (dok_id: string, datum: string, foundBy: string[]) => ({
      dok_id,
      doktyp: 'bet',
      rm: '2024/25',
      beteckning: 'x',
      datum,
      titel: `T ${dok_id}`,
      organ: 'NU',
      url: 'u',
      found_by: foundBy,
      score: 1,
    });
    const files = [
      {
        promise_id: 'tido-a',
        searched_at: '2026-01-01',
        window: { from: '', tom: '' },
        queries: [],
        candidates: [
          c('OLD-KEYWORD', '2023-01-01', ['keyword:x']),
          c('OLD-SCORE', '2023-01-01', ['score:run-a']),
          c('NEW-KEYWORD', '2026-01-01', ['keyword:x']),
          c('NEW-SCORE', '2026-01-01', ['score:run-a']),
        ],
      },
    ];
    const ids = (o: Omit<Parameters<typeof candidatePairs>[1], 'prefix'>) =>
      candidatePairs(files, { prefix: '', ...o })
        .map((p) => p.document_id)
        .sort();
    // Both filters absent: today's behaviour, all four candidates kept.
    expect(ids({})).toEqual(['NEW-KEYWORD', 'NEW-SCORE', 'OLD-KEYWORD', 'OLD-SCORE']);
    // found_by keeps only candidates found by that run.
    expect(ids({ foundBy: 'score:run-a' })).toEqual(['NEW-SCORE', 'OLD-SCORE']);
    // documents_since keeps only candidates for documents dated on/after it.
    expect(ids({ documentsSince: '2025-01-01' })).toEqual(['NEW-KEYWORD', 'NEW-SCORE']);
    // Both together compose (AND).
    expect(ids({ foundBy: 'score:run-a', documentsSince: '2025-01-01' })).toEqual(['NEW-SCORE']);
  });

  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  function fixtureRoot(): string {
    const root = mkdtempSync(resolve(tmpdir(), 'link-test-'));
    dirs.push(root);
    mkdirSync(resolve(root, 'eval'));
    mkdirSync(resolve(root, 'src/data/2022-2026/promises'), { recursive: true });
    writeFileSync(
      resolve(root, 'src/data/2022-2026/promises/p1.json'),
      JSON.stringify({ title: promise.title, description: promise.text }),
    );
    const evalPair = (doc: string, label: string) => ({
      id: `p1::${doc}`,
      promise_id: 'p1',
      promise_title: promise.title,
      promise_text: promise.text,
      promise_quote: '',
      document_id: doc,
      document_title: `Doc ${doc}`,
      document_type: 'bet',
      snippet: '',
      url: '',
      search_score: 1,
      label,
    });
    writeFileSync(
      resolve(root, 'eval/pairs.json'),
      JSON.stringify({
        term: '2022-2026',
        seed: 1,
        pairs: [evalPair('d1', 'match'), evalPair('d2', 'no_match')],
      }),
    );
    return root;
  }

  it('rejects a promise file without a description instead of sending "undefined"', () => {
    const root = fixtureRoot();
    writeFileSync(
      resolve(root, 'src/data/2022-2026/promises/p1.json'),
      JSON.stringify({ title: promise.title }),
    );
    expect(() => loadLinkInputs(config, root, '/text', { readText: () => HD01SOU1_TEXT })).toThrow(
      /description/,
    );
  });

  it('keeps only the promises named in inputs.promises.ids', () => {
    const root = fixtureRoot();
    const only = (ids: string[]) =>
      loadLinkInputs(
        { ...config, inputs: { ...config.inputs, promises: { ...config.inputs.promises, ids } } },
        root,
        '/text',
        { readText: () => HD01SOU1_TEXT },
      ).pairs;
    expect(only(['p1']).map((p) => p.id)).toEqual(['p1::d1', 'p1::d2']);
    expect(only(['other'])).toEqual([]);
  });

  it('runs end to end offline with the fake judge: dry run first, then run, report and resume', async () => {
    const root = fixtureRoot();
    const inputs = loadLinkInputs(config, root, '/text', { readText: () => HD01SOU1_TEXT });
    expect(inputs.pairs.map((p) => p.id)).toEqual(['p1::d1', 'p1::d2']);
    expect(inputs.evidenceFor(inputs.pairs[0]!)).toContain('Typ: bet');
    expect(
      loadLinkInputs(config, root, '/text', { limit: 1, readText: () => HD01SOU1_TEXT }).pairs,
    ).toHaveLength(1);

    const cacheDir = resolve(root, 'cache');
    const runsDir = resolve(root, 'runs');
    const opts = { config, inputs, judge: createFakeJudge(), cacheDir, runsDir };

    const dry = await executeLinkRun({
      ...opts,
      judge: judgeFor('claude', 'haiku', true, {}),
      dryRun: true,
    });
    expect(dry.summary).toBeUndefined();
    expect(dry.status).toMatchObject({ total: 2, cached: 0, to_send: 2 });

    const run = await executeLinkRun(opts);
    expect(run.summary).toMatchObject({ status: 'complete', sent: 2 });
    expect(run.report?.compared).toBe(2);
    const dir = resolve(runsDir, 'test');
    for (const f of ['manifest.json', 'results.json', 'report.json']) {
      expect(JSON.parse(readFileSync(resolve(dir, f), 'utf8'))).toBeTruthy();
    }
    expect(JSON.parse(readFileSync(resolve(dir, 'results.json'), 'utf8')).complete).toBe(true);

    const again = await executeLinkRun(opts);
    expect(again.summary).toMatchObject({ sent: 0, cached: 2 });
  });

  it('collectResults reports pairs without a judgement as missing', () => {
    const plan = buildLinkPlan(config, [pair('d1')], promises, evidenceFor);
    expect(collectResults(plan, createMemoryCache(), config.thresholds)).toEqual({
      results: [],
      missing: 1,
    });
  });
});

describe('ci-incremental link configs (hemsida-4hqz)', () => {
  const configs = ['2022-2026', '2026-2030'].map((term) =>
    parseLinkConfig(
      JSON.parse(
        readFileSync(
          resolve(import.meta.dirname, `../../link-configs/ci-incremental-${term}-v1.json`),
          'utf8',
        ),
      ),
    ),
  );

  it('share one instruction text, which judges a restored level as partial and asks for both levels', () => {
    expect(configs[0]!.instructions).toBe(configs[1]!.instructions);
    for (const c of configs) {
      expect(c.template_version).toBe('v3');
      expect(c.instructions).toContain('only restores an earlier level');
      expect(c.instructions).toContain('is partial, not match');
      expect(c.instructions).toContain(
        'unless the promise itself asks to restore that earlier level or names it as its goal',
      );
      expect(c.instructions).toContain(
        'states the level it changes from and the level it changes to',
      );
    }
  });
});
