import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SFS_JUDGE_INSTRUCTIONS,
  SFS_JUDGE_TEMPLATE_VERSION,
  splitByEarlierRun,
  splitForRecheck,
  RECHECK_LAW_SECTION_CHARS,
  resultsWithFileVersion,
  extractLawSections,
  normalizeLawTitle,
  buildPrompt,
  changedProposal,
  collectResults,
  coverageSchema,
  createApiCoverageJudge,
  createCoverageJudge,
  createFakeCoverageJudge,
  createMemoryCoverageCache,
  estimateCostUsd,
  SFS_JUDGE_MAX_OUTPUT_TOKENS,
  judgeKey,
  parseApiCoverage,
  parseClaudeCoverage,
  planSfsPairs,
  renderTier1,
  runRequests,
  JudgeError,
  type CoverageCache,
  type CoverageJudge,
  type PlannablePromise,
  type SfsRequest,
} from './sfs-judge.ts';
import type { SfsLaw } from './sfs-register.ts';
import { SWEDISH_COPY_RULES } from './swedish-copy-rules.ts';

const law = (sfs: string, extra: Partial<SfsLaw> = {}): SfsLaw => ({
  sfs,
  title: `Lag (${sfs}) om något`,
  base_sfs: sfs,
  omfattning: null,
  ikraft: '2025-01-01',
  props: [],
  bets: [],
  rskr: [],
  url: 'x',
  ...extra,
});
const sfs = {
  laws: {
    'sfs-2025-1': law('2025:1', { bets: ['2024/25:JuU1', '2024/25:XX9'] }),
    'sfs-2025-2': law('2025:2'),
    'sfs-2025-3': law('2025:3'),
  },
  byProp: { P1: ['sfs-2025-1', 'sfs-2025-2'], P2: ['sfs-2025-2'], P3: ['sfs-2025-3'] },
};
const prom = (
  id: string,
  type: string,
  evidence: PlannablePromise['evidence'],
): PlannablePromise => ({
  id,
  type,
  title: id,
  description: 'd',
  evidence,
});
const propEv = (dok_id: string, relevance = 'full') => ({ kind: 'prop', dok_id, relevance });
const docs = [{ dok_id: 'BET1', doktyp: 'bet', rm: '2024/25', beteckning: 'JuU1' }];

describe('planSfsPairs', () => {
  it('plans one pair per (promise, law) for legislative promises only', () => {
    const pairs = planSfsPairs(
      [
        prom('a', 'legislative', [propEv('P1'), propEv('P2', 'partial')]),
        prom('b', 'budget', [propEv('P1')]),
        prom('c', 'legislative', [propEv('P9')]),
        prom('d', 'legislative', [{ kind: 'sou', dok_id: 'P1', relevance: 'full' }]),
      ],
      sfs,
      docs,
    );
    expect(pairs.map((p) => p.id)).toEqual(['a::sfs-2025-1', 'a::sfs-2025-2']);
    // sfs-2025-2 is reached through both linked props; one pair
    expect(pairs[1]!.prop_ids).toEqual(['P1', 'P2']);
    expect(pairs[0]!.bet_ids).toEqual(['BET1']);
  });

  it('ignores props linked as contradicts, honours filters and limit', () => {
    const ps = [
      prom('x-1', 'legislative', [propEv('P3', 'contradicts')]),
      prom('x-2', 'legislative', [propEv('P3')]),
      prom('y-1', 'legislative', [propEv('P1')]),
    ];
    expect(planSfsPairs(ps, sfs, docs).map((p) => p.id)).toEqual([
      'x-2::sfs-2025-3',
      'y-1::sfs-2025-1',
      'y-1::sfs-2025-2',
    ]);
    expect(planSfsPairs(ps, sfs, docs, { idPrefix: 'y-' })).toHaveLength(2);
    expect(planSfsPairs(ps, sfs, docs, { only: 'x-2' })).toHaveLength(1);
    expect(planSfsPairs(ps, sfs, docs, { limit: 1 })).toHaveLength(1);
  });

  it('with --since drops laws reached only through propositions older than the cutoff', () => {
    const datedDocs = [
      { dok_id: 'P1', doktyp: 'prop', rm: '2022/23', beteckning: 'X1', datum: '2023-01-01' },
      { dok_id: 'P2', doktyp: 'prop', rm: '2023/24', beteckning: 'X2', datum: '2024-06-01' },
    ];
    // sfs-2025-1 is reached only through P1 (old); sfs-2025-2 through both P1 and P2.
    const ps = [prom('a', 'legislative', [propEv('P1'), propEv('P2')])];
    const withoutSince = planSfsPairs(ps, sfs, datedDocs);
    expect(withoutSince.map((p) => p.id)).toEqual(['a::sfs-2025-1', 'a::sfs-2025-2']);
    const withSince = planSfsPairs(ps, sfs, datedDocs, { since: '2024-01-01' });
    expect(withSince.map((p) => p.id)).toEqual(['a::sfs-2025-2']);
    // hemsida-q9f6: the kept law keeps its full prop_ids, the same as a run without --since.
    expect(withSince[0]!.prop_ids).toEqual(['P1', 'P2']);
    expect(withSince[0]).toEqual(withoutSince[1]);
    expect(withSince.length).toBeLessThanOrEqual(withoutSince.length);
  });

  it('with --since fails loud on a linked proposition with no date (hemsida-q9f6)', () => {
    const docs = [
      { dok_id: 'P1', doktyp: 'prop', rm: '2022/23', beteckning: 'X1' },
      { dok_id: 'P2', doktyp: 'prop', rm: '2023/24', beteckning: 'X2', datum: '2024-06-01' },
    ];
    const ps = [prom('a', 'legislative', [propEv('P1')])];
    expect(() => planSfsPairs(ps, sfs, docs, { since: '2024-01-01' })).toThrow(/P1.*no date/);
    // Without --since the date is not needed.
    expect(planSfsPairs(ps, sfs, docs)).toHaveLength(2);
  });

  it('with laws adds a newly issued law of an already linked proposition, past ids and since (hemsida-8acj)', () => {
    const datedDocs = [
      { dok_id: 'P1', doktyp: 'prop', rm: '2022/23', beteckning: 'X1', datum: '2023-01-01' },
      { dok_id: 'P2', doktyp: 'prop', rm: '2023/24', beteckning: 'X2', datum: '2024-06-01' },
      { dok_id: 'P3', doktyp: 'prop', rm: '2023/24', beteckning: 'X3', datum: '2023-02-01' },
    ];
    const ps = [
      prom('a', 'legislative', [propEv('P2')]),
      // P1 was linked long before the window, so --since alone never plans its laws again.
      prom('b', 'legislative', [propEv('P1')]),
      prom('c', 'legislative', [propEv('P3')]),
      prom('d', 'budget', [propEv('P1')]),
    ];
    const opts = { since: '2024-01-01', ids: new Set(['a']) };
    expect(planSfsPairs(ps, sfs, datedDocs, opts).map((p) => p.id)).toEqual(['a::sfs-2025-2']);
    const withLaws = planSfsPairs(ps, sfs, datedDocs, { ...opts, laws: new Set(['sfs-2025-1']) });
    // b reaches the new law through its old P1; c's law is not new, d is not legislative.
    expect(withLaws.map((p) => p.id)).toEqual(['a::sfs-2025-2', 'b::sfs-2025-1']);
    expect(withLaws[1]!.prop_ids).toEqual(['P1']);
    // A promise outside ids can still not get an old law that is not in the set.
    expect(withLaws.some((p) => p.id === 'b::sfs-2025-2')).toBe(false);
    // idPrefix and only still apply to the added pairs.
    expect(
      planSfsPairs(ps, sfs, datedDocs, { ...opts, laws: new Set(['sfs-2025-1']), only: 'a' }),
    ).toHaveLength(1);
  });
});

describe('prompt and key', () => {
  const input = {
    promise: { title: 'Skärpta straff', description: 'Beskrivning', quote: 'Citat' },
    law: law('2025:1', { omfattning: 'ändr. 1 §', ikraft: '2025-07-01' }),
    propTexts: [{ designation: 'Prop. 2024/25:1', text: 'Förslag text' }],
  };
  it('contains promise, law, proposition and optional bet', () => {
    const p = buildPrompt(input);
    for (const s of [
      'Skärpta straff',
      'Citat',
      'Rubrik: Lag (2025:1)',
      '2025-07-01',
      'Prop. 2024/25:1',
      'ändr. 1 §',
    ])
      expect(p).toContain(s);
    expect(p).not.toContain('UTSKOTTETS');
    expect(
      buildPrompt({ ...input, betProposal: { designation: 'Bet. 2024/25:JuU1', text: 'T' } }),
    ).toContain('UTSKOTTETS FÖRSLAG');
  });

  it('gives the date the promise was made only when it is known (hemsida-k75u)', () => {
    expect(buildPrompt(input)).not.toContain('Löftet gavs');
    const p = buildPrompt({ ...input, promise: { ...input.promise, madeOn: '2026-07-03' } });
    expect(p).toContain('Citat ur överenskommelsen: Citat\nLöftet gavs: 2026-07-03\n\nLAG');
  });

  it('measures a level change from the promise and carries the swedish-copy rules (hemsida-k75u, hemsida-o5t0)', () => {
    expect(SFS_JUDGE_INSTRUCTIONS).toContain(
      'mät ändringen från den nivå som gällde när löftet gavs',
    );
    expect(SFS_JUDGE_INSTRUCTIONS).toContain('har ingen nettoförändring och är none');
    expect(SFS_JUDGE_INSTRUCTIONS).toContain('ett löfte om att återställa en tidigare nivå');
    expect(SFS_JUDGE_INSTRUCTIONS.endsWith(SWEDISH_COPY_RULES)).toBe(true);
  });

  it('cache key includes the judge kind, so a fake run never fills real keys', () => {
    const p = buildPrompt(input);
    expect(judgeKey('fake', 'm', p, SFS_JUDGE_INSTRUCTIONS)).not.toBe(
      judgeKey('claude', 'm', p, SFS_JUDGE_INSTRUCTIONS),
    );
  });

  it('cache key changes with model, instructions and prompt text', () => {
    const p = buildPrompt(input);
    const k = judgeKey('claude', 'm', p, SFS_JUDGE_INSTRUCTIONS);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(judgeKey('claude', 'm', p, SFS_JUDGE_INSTRUCTIONS)).toBe(k);
    expect(judgeKey('claude', 'm2', p, SFS_JUDGE_INSTRUCTIONS)).not.toBe(k);
    expect(judgeKey('claude', 'm', p + 'x', SFS_JUDGE_INSTRUCTIONS)).not.toBe(k);
    expect(judgeKey('claude', 'm', p, SFS_JUDGE_INSTRUCTIONS + 'x')).not.toBe(k);
  });

  it('renderTier1 puts the proposal first and cuts', () => {
    const t = renderTier1(
      [
        { heading: 'sammanfattning', text: 'S' },
        { heading: 'förslag till riksdagsbeslut', text: 'F' },
      ],
      1000,
    );
    expect(t.indexOf('F')).toBeLessThan(t.indexOf('S'));
    expect(renderTier1([{ heading: '', text: 'x'.repeat(50) }], 10)).toContain('avkortat');
  });

  it('changedProposal only returns a passage that changes the bill', () => {
    const plain = [
      { heading: '', text: 'Utskottets förslag till riksdagsbeslut Riksdagen antar förslaget.' },
    ];
    expect(changedProposal(plain, 500)).toBeNull();
    const changed = [
      {
        heading: '',
        text: 'Sammanfattning. Utskottets förslag till riksdagsbeslut Riksdagen antar förslaget med de ändringar som följer av utskottets förslag.',
      },
    ];
    expect(changedProposal(changed, 500)).toMatch(/^Utskottets förslag/);
    // no heading: nothing, even when the text mentions a change
    expect(
      changedProposal(
        [{ heading: '', text: 'Bifall med de ändringar som följer av bilagan.' }],
        500,
      ),
    ).toBeNull();
  });
});

describe('schema and claude parsing', () => {
  const ok = {
    coverage: 'partial',
    confidence: 'high',
    covered_sv: 'a',
    missing_sv: 'b',
    reason: 'r',
  };
  const msg = (structured_output: unknown, over: object = {}) => ({
    subtype: 'success',
    is_error: false,
    structured_output,
    modelUsage: {
      m: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadInputTokens: 1,
        cacheCreationInputTokens: 2,
        costUSD: 0.01,
      },
    },
    usage: { input_tokens: 10 },
    ...over,
  });
  it('parses a valid result with tokens and cost', () => {
    const r = parseClaudeCoverage(msg(ok));
    expect(r.coverage.coverage).toBe('partial');
    expect(r.tokens).toBe(18);
    expect(r.cost_usd).toBe(0.01);
  });
  it('rejects a bad label and extra keys', () => {
    expect(() => parseClaudeCoverage(msg({ ...ok, coverage: 'most' }))).toThrow(/schema/);
    expect(coverageSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
  it('carries the status of an API error', () => {
    try {
      parseClaudeCoverage(
        msg(undefined, { is_error: true, api_error_status: 429, result: 'slow' }),
      );
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(JudgeError);
      expect((e as JudgeError).status).toBe(429);
    }
  });
  it('refuses an API key for the claude judge', () => {
    expect(() => createCoverageJudge('claude', 'm', { ANTHROPIC_API_KEY: 'k' })).toThrow(
      /subscription/,
    );
    expect(createCoverageJudge('fake', 'm').kind).toBe('fake');
  });

  it('the api judge needs the ci-api-billing gate', () => {
    expect(() => createCoverageJudge('api', 'm', {})).toThrow(/--ci-api-billing/);
    expect(() =>
      createCoverageJudge(
        'api',
        'm',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: false },
      ),
    ).toThrow(/--ci-api-billing/);
    expect(
      createCoverageJudge(
        'api',
        'claude-sonnet-5-5',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: true },
      ).kind,
    ).toBe('api');
  });

  it('the api judge fails fast on an unpriced model, before any request could be sent', () => {
    // Gate conditions all satisfied; "sonnet" (an Agent SDK alias, not a Messages API model id) has
    // no price-table entry, so this must throw on the price lookup, not reach the judge/network call.
    expect(() =>
      createCoverageJudge(
        'api',
        'sonnet',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: true },
      ),
    ).toThrow(/no price table entry/);
  });

  it('parses an api response from the forced tool call, with cost from real usage including cache tokens', () => {
    const r = parseApiCoverage(
      {
        content: [{ type: 'text' }, { type: 'tool_use', name: 'coverage', input: ok }],
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          cache_read_input_tokens: 10,
          cache_creation_input_tokens: 5,
        },
      },
      'claude-sonnet-5-5',
    );
    expect(r.coverage).toEqual(ok);
    expect(r.tokens).toBe(165);
    // $2/$10 per MTok input/output, cache read 10%, cache write 125% of input price.
    const expected = (100 * 2 + 50 * 10 + 10 * 0.2 + 5 * 2.5) / 1e6;
    expect(r.cost_usd).toBeCloseTo(expected);
  });

  it('rejects a malformed api response', () => {
    expect(() =>
      parseApiCoverage(
        {
          content: [{ type: 'tool_use', name: 'coverage', input: { coverage: 'maybe' } }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        'claude-sonnet-5-5',
      ),
    ).toThrow(/no valid coverage judgement/);
  });

  it('raises a clear error when the model replies without calling the coverage tool (tool_choice is auto)', () => {
    expect(() =>
      parseApiCoverage(
        { content: [], usage: { input_tokens: 1, output_tokens: 1 } },
        'claude-sonnet-5-5',
      ),
    ).toThrow(/did not call the `coverage` tool/);
    expect(() =>
      parseApiCoverage(
        {
          content: [{ type: 'text' }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        'claude-sonnet-5-5',
      ),
    ).toThrow(/did not call the `coverage` tool/);
  });

  it('createApiCoverageJudge uses a stubbed client, parses tool output and reports real cost', async () => {
    const create = async () => ({
      content: [{ type: 'tool_use', name: 'coverage', input: ok }],
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiCoverageJudge('claude-haiku-5-5', stub);
    expect(judge.kind).toBe('api');
    const res = await judge.judge('prompt', 'instructions');
    expect(res.coverage).toEqual(ok);
    expect(res.tokens).toBe(15);
    expect(res.cost_usd).toBeCloseTo((10 * 0.1 + 5 * 0.5) / 1e6);
  });

  it('createApiCoverageJudge uses tool_choice auto with a strict tool and instructs the model to always call it', async () => {
    let capturedRequest: Record<string, unknown> | undefined;
    const create = async (req: Record<string, unknown>) => {
      capturedRequest = req;
      return {
        content: [{ type: 'tool_use', name: 'coverage', input: ok }],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    };
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiCoverageJudge('claude-haiku-5-5', stub);
    await judge.judge('prompt', 'instructions');
    expect(capturedRequest?.tool_choice).toEqual({ type: 'auto' });
    const tools = capturedRequest?.tools as Array<{ name: string; strict?: boolean }>;
    expect(tools[0]?.strict).toBe(true);
    expect(capturedRequest?.system).toMatch(/always call/i);
  });

  it('createApiCoverageJudge raises a clear error when the model does not call the coverage tool', async () => {
    const create = async () => ({
      content: [{ type: 'text', text: 'I am not calling a tool.' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiCoverageJudge('claude-haiku-5-5', stub);
    await expect(judge.judge('prompt', 'instructions')).rejects.toThrow(
      /did not call the `coverage` tool/,
    );
  });
});

describe('runRequests', () => {
  const mk = (id: string, cost: number): SfsRequest => ({
    pair: { id, promise_id: 'p', sfs_key: 'sfs-2025-1', prop_ids: [], bet_ids: [] },
    key: id.padEnd(64, '0'),
    prompt: `LAG\nRubrik: Lag om skärpta straff för bidragsbrott\nTitel: Skärpta straff bidragsbrott ${id}`,
    estimated_cost_usd: cost,
  });
  it('sends uncached requests once, then serves them from the cache', async () => {
    const cache = createMemoryCoverageCache();
    const reqs = [mk('a', 0.01), mk('b', 0.01)];
    const judge = createFakeCoverageJudge();
    const run = () =>
      runRequests(reqs, { judge, instructions: 'i', cache, maxCostUsd: 1, concurrency: 2 });
    expect((await run()).sent).toBe(2);
    const again = await run();
    expect(again.sent).toBe(0);
    expect(again.cached).toBe(2);
    const { results, missing } = collectResults(reqs, cache, sfs.laws);
    expect(missing).toBe(0);
    expect(results.map((r) => r.id)).toEqual(['a', 'b']);
  });
  it('stops at the budget cap', async () => {
    const cache = createMemoryCoverageCache();
    const s = await runRequests([mk('a', 0.6), mk('b', 0.6)], {
      judge: createFakeCoverageJudge(),
      instructions: 'i',
      cache,
      maxCostUsd: 1,
      concurrency: 1,
    });
    expect(s.status).toBe('budget_exceeded');
    expect(s.sent).toBe(1);
  });
  it('reports running spend after each request', async () => {
    const spends: number[] = [];
    const judge = {
      kind: 'x',
      judge: async () => ({
        coverage: {
          coverage: 'none' as const,
          confidence: 'low' as const,
          covered_sv: '',
          missing_sv: '',
          reason: 'r',
        },
        tokens: 1,
        cost_usd: 0.1,
      }),
    };
    await runRequests([mk('a', 0.1), mk('b', 0.1)], {
      judge,
      instructions: 'i',
      cache: createMemoryCoverageCache(),
      maxCostUsd: 1,
      concurrency: 1,
      onSpend: (c) => spends.push(c),
    });
    expect(spends).toHaveLength(2);
    expect(spends[1]).toBeCloseTo(0.2);
  });
  it('skips transient errors and fails on others', async () => {
    const mkJudge = (status: number | undefined) => ({
      kind: 'x',
      judge: async () => {
        throw new JudgeError('boom', status);
      },
    });
    const base = { instructions: 'i', maxCostUsd: 1 };
    const t = await runRequests([mk('a', 0.01)], {
      ...base,
      judge: mkJudge(529),
      cache: createMemoryCoverageCache(),
    });
    expect(t.status).toBe('incomplete');
    expect(t.skipped).toBe(1);
    const f = await runRequests([mk('a', 0.01)], {
      ...base,
      judge: mkJudge(400),
      cache: createMemoryCoverageCache(),
    });
    expect(f.status).toBe('failed');
  });
  it('skips an error_max_turns request and judges the rest', async () => {
    const fake = createFakeCoverageJudge();
    const cache = createMemoryCoverageCache();
    const s = await runRequests([mk('a', 0.01), mk('b', 0.01)], {
      judge: {
        kind: 'x',
        judge: async (prompt, instructions) => {
          if (!prompt.endsWith(' a')) return fake.judge(prompt, instructions);
          return parseClaudeCoverage({
            subtype: 'error_max_turns',
            is_error: true,
            errors: ['Reached maximum number of turns (3)'],
            modelUsage: {},
            usage: { input_tokens: 0 },
          });
        },
      },
      instructions: 'i',
      cache,
      maxCostUsd: 1,
      concurrency: 1,
    });
    expect(s).toMatchObject({ status: 'incomplete', sent: 1, skipped: 1 });
    expect(s.error).toMatch(/error_max_turns/);
    expect(cache.has(mk('a', 0.01).key)).toBe(false);
  });
  it('estimates a positive cost', () => {
    expect(estimateCostUsd('x'.repeat(3000), 'y'.repeat(3000))).toBeGreaterThan(0);
  });
  it('reserves the worst-case output (max_tokens), not a short-output guess (hemsida-m6te)', () => {
    // Empty input: what is left is the output reservation alone, 1.5 x max_tokens at $15/MTok.
    expect(estimateCostUsd('', '')).toBeCloseTo(1.5 * SFS_JUDGE_MAX_OUTPUT_TOKENS * (15 / 1e6), 10);
    expect(SFS_JUDGE_MAX_OUTPUT_TOKENS).toBe(1024);
  });
});

// Recovery (hemsida-4np.21.9): an interrupted judge-sfs run is picked up by the next invocation
// without re-judging, from a REAL disk cache dir (not just the in-memory one `runRequests`'s own
// tests use above), independent of the run's own name (judge-sfs.ts's `--name` only scopes the
// manifest.json cumulative-spend file, never the cache key).
describe('recovery (hemsida-4np.21.9)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  function fileCoverageCache(dir: string): CoverageCache {
    const path = (k: string) => resolve(dir, `${k}.json`);
    return {
      has: (k) => existsSync(path(k)),
      get: (k) =>
        existsSync(path(k))
          ? {
              coverage: coverageSchema.parse(
                (JSON.parse(readFileSync(path(k), 'utf8')) as { coverage: unknown }).coverage,
              ),
              tokens: (JSON.parse(readFileSync(path(k), 'utf8')) as { tokens: number }).tokens,
            }
          : undefined,
      put: (k, e) => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(path(k), JSON.stringify(e));
      },
    };
  }

  const mk = (id: string, cost: number): SfsRequest => ({
    pair: { id, promise_id: 'p', sfs_key: 'sfs-2025-1', prop_ids: [], bet_ids: [] },
    key: id.padEnd(64, '0'),
    prompt: `LAG\nRubrik: Lag om skärpta straff för bidragsbrott\nTitel: Skärpta straff bidragsbrott ${id}`,
    estimated_cost_usd: cost,
  });

  it('two invocations sharing a disk cache dir: capped after N of M, the next sends exactly M-N', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'sfs-judge-recovery-'));
    dirs.push(dir);
    const [a, b, c] = [mk('a1', 0.2), mk('a2', 0.2), mk('a3', 0.2)];
    let calls = 0;
    const judge: CoverageJudge = {
      kind: 'fake',
      judge: async (p, i) => (calls++, createFakeCoverageJudge().judge(p, i)),
    };
    // Cap sits between "2 sent" (0.4) and "2 sent + the 3rd" (0.6): stops after exactly 2 of 3.
    const s1 = await runRequests([a, b, c], {
      judge,
      instructions: 'i',
      cache: fileCoverageCache(dir),
      maxCostUsd: 0.5,
      concurrency: 1,
    });
    expect(s1.status).toBe('budget_exceeded');
    expect(s1.sent).toBe(2);
    expect(calls).toBe(2);

    // Second invocation, standing in for a new run (a different --name / GITHUB_RUN_ID): a fresh
    // cache object re-opened from the SAME disk directory, ample budget.
    const s2 = await runRequests([a, b, c], {
      judge,
      instructions: 'i',
      cache: fileCoverageCache(dir),
      maxCostUsd: 100,
      concurrency: 1,
    });
    expect(s2.status).toBe('complete');
    expect(s2.sent).toBe(1); // exactly M-N: the 2 already-judged pairs cost 0 new requests.
    expect(s2.cached).toBe(2);
    expect(calls).toBe(3); // never re-judged the 2 pairs the first invocation already paid for.
  });

  it('judgeKey has no run-name parameter at all, so it cannot fold a run name into the cache key', () => {
    // judgeKey(kind, model, prompt, instructions) takes exactly these 4 inputs — there is no 5th
    // slot for a run name/id to ever leak into, unlike a hypothetical judgeKey(..., runName). The
    // determinism check below is real coverage because of that arity: it is only safe to assert
    // "always the same key" BECAUSE there is nothing else the call could vary by.
    expect(judgeKey.length).toBe(4);
    const prompt = 'LAG\nRubrik: Lag om skärpta straff\nTitel: Skärpta straff';
    expect(judgeKey('fake', 'fake', prompt, SFS_JUDGE_INSTRUCTIONS)).toBe(
      judgeKey('fake', 'fake', prompt, SFS_JUDGE_INSTRUCTIONS),
    );
  });
});

describe('v2 additions', () => {
  it('the prompt tells the judge to assess only this law and bumps the template version', () => {
    expect(SFS_JUDGE_INSTRUCTIONS).toMatch(/ENDAST vad just den här lagen gör/);
    expect(SFS_JUDGE_INSTRUCTIONS).toMatch(/följdändring/);
    expect(SFS_JUDGE_TEMPLATE_VERSION).toBe('v6');
  });

  it('plans pairs for a budget bill through its main document', () => {
    const store = { laws: sfs.laws, byProp: { B1: ['sfs-2025-3'] } };
    const budgetDocs = [
      {
        dok_id: 'B1',
        doktyp: 'prop',
        rm: '2024/25',
        beteckning: '1',
        titel: 'Budgetpropositionen',
      },
      {
        dok_id: 'B2',
        doktyp: 'prop',
        rm: '2024/25',
        beteckning: '1',
        titel: 'Budgetpropositionen',
      },
    ];
    const pairs = planSfsPairs(
      [prom('a', 'legislative', [propEv('B1')]), prom('b', 'legislative', [propEv('B2')])],
      store,
      budgetDocs,
    );
    // The unit's main document (shortest dok_id) is the one named, whichever is linked.
    expect(pairs.map((p) => [p.id, p.prop_ids])).toEqual([
      ['a::sfs-2025-3', ['B1']],
      ['b::sfs-2025-3', ['B1']],
    ]);
  });

  it('never plans pairs for budget-type promises', () => {
    const store = { laws: sfs.laws, byProp: { B1: ['sfs-2025-3'] } };
    expect(planSfsPairs([prom('a', 'budget', [propEv('B1')])], store, [])).toEqual([]);
  });

  it('re-judges earlier full/partial, unjudged and other-template pairs; keeps same-template none/weaker', () => {
    const pair = (id: string) => ({ id, promise_id: 'p', sfs_key: 'k', prop_ids: [], bet_ids: [] });
    const old = (id: string, label: 'full' | 'partial' | 'weaker' | 'none', v: string) => ({
      id,
      promise_id: 'p',
      sfs: 's',
      sfs_dok_id: 'k',
      label,
      confidence: 'high' as const,
      covered_sv: '',
      missing_sv: '',
      reason: 'r',
      template_version: v,
    });
    const earlier = [
      old('a', 'full', 'v4'),
      old('b', 'partial', 'v4'),
      old('c', 'none', 'v4'),
      old('d', 'weaker', 'v4'),
      old('f', 'none', 'v3'),
    ];
    const { rerun, kept } = splitByEarlierRun(
      ['a', 'b', 'c', 'd', 'e', 'f'].map(pair),
      earlier,
      new Set(['full', 'partial']),
      'v4',
    );
    expect(rerun.map((p) => p.id)).toEqual(['a', 'b', 'e', 'f']);
    expect(kept.map((r) => r.id)).toEqual(['c', 'd']);
  });

  // Paragraph shapes copied from the real prop texts (tools/out/riksdag-text): numbered headings with the
  // number glued on (HA0378, HD03207), a page header inside a heading and a heading wrapped over two
  // paragraphs (HC0389, HD03247), and the inquiry's and the Council on Legislation's drafts in annexes.
  const prop = (...t: string[]) => t.map((text) => ({ text }));
  const body = (what: string) =>
    `Härigenom föreskrivs att ${what} ska ha följande lydelse. `.repeat(6);
  const fixture = prop(
    '2.1Förslag till lag om ändring i rättegångsbalken ........................ 4',
    '2.2Förslag till lag om ändring i lagen (1964:167) med',
    'särskilda bestämmelser om unga lagöverträdare ...................... 5',
    '3 Ärendet och dess beredning',
    '2.1Förslag till lag om ändring i rättegångsbalken',
    body('48 kap. 2 § rättegångsbalken'),
    '2.2 Förslag till lag om ändring i lagen (1964:167) Prop. 2024/25:89 med särskilda bestämmelser om unga',
    'lagöverträdare',
    body('11 § lagen om unga lagöverträdare'),
    '2.3Förslag till lag om ändring i socialtjänstlagen (2001:453)',
    body('2 kap. 1 § socialtjänstlagen'),
    '3 Ärendet och dess beredning',
    'Bakgrund som inte hör till lagen. '.repeat(10),
    '10Författningskommentar',
    '10.1Förslaget till lag om ändring i rättegångsbalken',
    'Kommentar till 48 kap. 2 § som förklarar vad ändringen innebär för målsägandebiträde. '.repeat(
      3,
    ),
    '10.2 Förslaget till lag om ändring i socialtjänstlagen (2001:453)',
    'Kommentar till socialtjänstlagen. '.repeat(10),
    'Bilaga 1',
    'Betänkandets lagförslag',
    'Förslag till lag om ändring i rättegångsbalken',
    'Utkast från betänkandet som inte ska med. '.repeat(10),
  );

  it('extracts numbered, Prop-interrupted and wrapped headings, lagtext and kommentar', () => {
    const rb = extractLawSections(fixture, 'Lag (2023:311) om ändring i rättegångsbalken', 2000)!;
    expect(rb).toContain('48 kap. 2 § rättegångsbalken');
    expect(rb).toContain('målsägandebiträde');
    expect(rb).not.toContain('Utkast från betänkandet');
    expect(rb).not.toContain('........');
    const lul = extractLawSections(
      fixture,
      'Lag (2025:405) om ändring i lagen (1964:167) med särskilda bestämmelser om unga lagöverträdare',
      2000,
    )!;
    expect(lul).toContain('11 § lagen om unga lagöverträdare');
    // the amended act's number differs in the heading (strict miss, loose hit)
    const sol = extractLawSections(fixture, 'Lag (2025:9) om ändring i socialtjänstlagen', 2000)!;
    expect(sol).toContain('2 kap. 1 § socialtjänstlagen');
    expect(sol).toContain('Kommentar till socialtjänstlagen');
  });

  it('stops a run at the next chapter and ignores annex drafts', () => {
    const sol = extractLawSections(fixture, 'Lag (2025:9) om ändring i socialtjänstlagen', 5000)!;
    expect(sol).not.toContain('Bakgrund som inte hör till lagen');
    // only the annex copy exists for this law: no section at all
    const onlyAnnex = prop(
      'Bilaga 1',
      'Lagrådsremissens lagförslag',
      'Förslag till lag om ändring i brottsbalken',
      'Text. '.repeat(60),
    );
    expect(
      extractLawSections(onlyAnnex, 'Lag (2025:9) om ändring i brottsbalken', 2000),
    ).toBeNull();
    expect(extractLawSections(fixture, 'Lag (2022:5) om något helt annat', 1000)).toBeNull();
    expect(
      extractLawSections(fixture, 'Lag (2023:311) om ändring i rättegångsbalken', 20)!,
    ).toContain('avkortat');
  });

  // Shapes from HC03160 (paras 179-230) and HD03262: wrapped table-of-contents entries put the dot leaders
  // on the last line, the TOC lists "Betänkandets lagförslag i relevanta delar", and the Ärendet chapter says
  // "Betänkandets lagförslag i relevanta delar finns i bilaga 2" in running text.
  const tocFixture = prop(
    'Förslaget till lag om ändring i skollagen (2010:800)............ 28',
    'Förslaget till lag om ändring i lagen (2025:000) om',
    'ändring i skollagen (2010:800).......................... 29',
    'Bilaga 2',
    'Betänkandets lagförslag i relevanta delar',
    '..................................................... 40',
    'Bilaga 4',
    'Lagrådsremissens lagförslag ..........................................',
    '2.1Förslag till lag om ändring i skollagen (2010:800)',
    body('9 kap. skollagen'),
    '3 Ärendet och dess beredning',
    'Betänkandets lagförslag i relevanta delar finns i bilaga 2. Betän-',
    'Bakgrund som inte hör till lagen. '.repeat(10),
    '12Författningskommentar',
    '12.1Förslaget till lag om ändring i skollagen (2010:800)',
    'Kommentar till 9 kap. som förklarar upphävandet av kapitlet. '.repeat(4),
    'Bilaga 1',
  );

  it('skips wrapped table-of-contents entries and does not end at TOC or prose draft markers', () => {
    const out = extractLawSections(
      tocFixture,
      'Lag (2025:729) om ändring i skollagen (2010:800)',
      3000,
    )!;
    expect(out).not.toMatch(/\.{4,}/);
    expect(out).toContain('9 kap. skollagen');
    // the kommentar after the prose "finns i bilaga 2" sentence is still reached
    expect(out).toContain('upphävandet av kapitlet');
    expect(out).not.toContain('Bakgrund som inte hör till lagen');
  });

  it('does not end a run at a lagtext footnote mid-text', () => {
    const ps = prop(
      '2.1Förslag till lag om ändring i brottsbalken',
      body('3 kap. 1 § brottsbalken'),
      '1 Senaste lydelse 2024:1220. 5',
      '2Lagen omtryckt 1991:677. Senaste lydelse av',
      body('4 kap. 2 § brottsbalken efter fotnoten'),
      '3 Ärendet och dess beredning',
      'Bakgrund som inte hör till lagen. '.repeat(10),
    );
    const out = extractLawSections(ps, 'Lag (2026:295) om ändring i brottsbalken', 5000)!;
    expect(out).toContain('efter fotnoten');
    expect(out).not.toContain('Bakgrund som inte hör till lagen');
  });

  it('gives nothing for a law that only has table-of-contents rows', () => {
    const ps = prop(
      'Förslaget till lag om ändring i lagen (2025:000) om',
      'ändring i skollagen (2010:800).......................... 29',
      '2.5',
      'Förslag till lag om ändring i brottsbalken',
      'ändring.......................... 30',
    );
    expect(extractLawSections(ps, 'Lag (2025:1) om ändring i brottsbalken', 2000)).toBeNull();
    expect(
      extractLawSections(ps, 'Lag (2025:2) om ändring i skollagen (2010:800)', 2000),
    ).toBeNull();
  });

  it('matches a new named law without its own number', () => {
    const ps = prop(
      '2.1Förslag till socialtjänstlag',
      'Härigenom föreskrivs följande. ' + '1 § Denna lag innehåller bestämmelser. '.repeat(8),
      '3 Ärendet och dess beredning',
    );
    expect(extractLawSections(ps, 'Socialtjänstlag (2025:400)', 2000)).toContain('1 §');
  });

  it('normalises law titles and puts the law sections in the prompt and the cache key', () => {
    expect(normalizeLawTitle('Lag (2023:311) om X')).toBe('lag om x');
    expect(normalizeLawTitle('Förslag till lag om X')).toBe('lag om x');
    const base = {
      promise: { title: 't', description: 'd' },
      law: { sfs: '2025:1', title: 'Lag (2025:1) om X', omfattning: null, ikraft: null },
      propTexts: [],
    } as unknown as Parameters<typeof buildPrompt>[0];
    const withText = buildPrompt({
      ...base,
      lawSections: [{ designation: 'Prop. 1', text: '1 § hej' }],
    });
    expect(withText).toContain('LAGENS EGEN TEXT I PROPOSITION Prop. 1\n1 § hej');
    expect(judgeKey('claude', 'm', withText, 'i')).not.toBe(
      judgeKey('claude', 'm', buildPrompt(base), 'i'),
    );
  });

  it('marks a run incomplete when requests were skipped on transient errors', async () => {
    const s = await runRequests(
      [
        {
          pair: { id: 'a', promise_id: 'p', sfs_key: 'k', prop_ids: [], bet_ids: [] },
          key: 'a'.padEnd(64, '0'),
          prompt: 'x',
          estimated_cost_usd: 0.01,
        },
      ],
      {
        judge: {
          kind: 'x',
          judge: async () => {
            throw new JudgeError('overloaded', 529);
          },
        },
        instructions: 'i',
        cache: createMemoryCoverageCache(),
        maxCostUsd: 1,
      },
    );
    expect(s.status).toBe('incomplete');
  });
});

describe('recheck mode', () => {
  it('a per-result template version wins over the file-level "mixed" one', () => {
    const rs = resultsWithFileVersion('mixed', [
      { id: 'a', label: 'full', template_version: 'v5' },
      { id: 'b', label: 'none' },
    ]);
    expect(rs.map((r) => r.template_version)).toEqual(['v5', 'mixed']);
  });

  const pair = (id: string) => ({ id, promise_id: 'p', sfs_key: 'k', prop_ids: [], bet_ids: [] });
  const old = (id: string, label: 'full' | 'partial' | 'none', v = 'v4') => ({
    id,
    promise_id: 'p',
    sfs: 's',
    sfs_dok_id: 'k',
    label,
    confidence: 'medium' as const,
    covered_sv: '',
    missing_sv: '',
    reason: 'r',
    template_version: v,
  });

  it('re-judges only earlier fulls and carries over the rest', () => {
    const earlier = [
      old('a', 'full'),
      old('b', 'partial'),
      old('c', 'none'),
      old('d', 'full', 'v7'),
    ];
    const { rerun, kept, unjudged } = splitForRecheck(['a', 'b', 'c', 'd', 'e'].map(pair), earlier);
    expect(rerun.map((p) => p.id)).toEqual(['a']);
    expect(kept.map((r) => r.id)).toEqual(['b', 'c', 'd']);
    expect(unjudged.map((p) => p.id)).toEqual(['e']);
  });

  it('a larger cap keeps the lagtext tail that the normal cap cuts off', () => {
    const long = [
      { text: 'Förslag till lag om ändring i testlagen (2000:1)' },
      {
        text: 'Härigenom föreskrivs att 1 § ska ha följande lydelse. ' + 'x'.repeat(5000) + ' SLUT',
      },
    ];
    expect(extractLawSections(long, 'Lag om ändring i testlagen (2000:1)', 2500)).toContain(
      'avkortat',
    );
    const full = extractLawSections(
      long,
      'Lag om ändring i testlagen (2000:1)',
      RECHECK_LAW_SECTION_CHARS,
    );
    expect(full).toContain('SLUT');
    expect(full).not.toContain('avkortat');
  });
});
