import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import {
  apiAsk,
  CapReachedError,
  newMeter,
  parseConfirm,
  runRequests,
  type Request,
} from './model.ts';
import { disagreements } from './recurrence.ts';
import { restrictBlocks } from './record.ts';
import type { Block } from './candidates.ts';

const env = { BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true', ANTHROPIC_API_KEY: 'x' };
const request = (prompt: string): Request => ({
  model: 'claude-sonnet-5-5',
  instructions: 'i',
  prompt,
  schema: {},
});

describe('apiAsk', () => {
  it('refuses outside CI', () => {
    expect(() => apiAsk({ flag: true, env: { ANTHROPIC_API_KEY: 'x' } })).toThrow(
      'api-billing gate',
    );
  });

  it('prices the response, also one without the tool call', async () => {
    const client = {
      messages: {
        create: async () => ({ content: [], usage: { input_tokens: 1e6, output_tokens: 0 } }),
      },
    } as unknown as Anthropic;
    expect(await apiAsk({ flag: true, env, client })(request('p'))).toEqual({
      output: null,
      tokens: 1e6,
      cost_usd: 2,
    });
  });
});

describe('apiAsk prompt cache', () => {
  it('marks the instructions for caching and prices a cache write and read', async () => {
    let sent: Anthropic.MessageCreateParamsNonStreaming | undefined;
    const client = {
      messages: {
        create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
          sent = params;
          return {
            content: [],
            usage: {
              input_tokens: 0,
              output_tokens: 0,
              cache_creation_input_tokens: 1e6,
              cache_read_input_tokens: 1e6,
            },
          };
        },
      },
    } as unknown as Anthropic;
    const answer = await apiAsk({ flag: true, env, client })(request('p'));
    expect(sent!.system).toEqual([
      {
        type: 'text',
        text: expect.stringMatching(/^i\n\nAlways call/),
        cache_control: { type: 'ephemeral' },
      },
    ]);
    // Sonnet: 2.5 for the write, 0.2 for the read.
    expect(answer.cost_usd).toBeCloseTo(2.7);
  });
});

describe('per-run cap', () => {
  it('stops before a call whose estimate does not fit, and resumes free from the cache', async () => {
    const cacheDir = mkdtempSync(resolve(tmpdir(), 'cap-'));
    try {
      const run = (meter = newMeter()) =>
        runRequests([request('a'), request('b'), request('c')], (o) => o, {
          cacheDir,
          ask: async () => ({ output: 1, tokens: 1, cost_usd: 0.4 }),
          concurrency: 2,
          run: { maxUsd: 1, estimateUsd: () => 0.5, meter },
        });
      const first = newMeter();
      await expect(run(first)).rejects.toThrow(CapReachedError);
      expect(first.spentUsd).toBeLessThanOrEqual(1);
      const second = newMeter();
      await run(second);
      expect(second.cached).toBe(first.sent);
      expect(second.sent).toBe(3 - first.sent);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe('a bad answer', () => {
  const pairs = [
    { earlier: 'a', later: 'b' },
    { earlier: 'c', later: 'd' },
  ];
  const result = (n: number) => ({ n, relation: 'same', maybe_delivered: false, note: '' });

  it.each([
    ['no tool call', null],
    ['a pair left out', { results: [result(1)] }],
  ])('(%s) is not cached and is asked again on the rerun', async (_, bad) => {
    const cacheDir = mkdtempSync(resolve(tmpdir(), 'bad-'));
    try {
      const run = (output: unknown) =>
        runRequests([request('a')], (o) => parseConfirm(pairs, o), {
          cacheDir,
          ask: async () => ({ output, tokens: 1, cost_usd: 0 }),
        });
      expect((await run(bad)).skipped).toBe(1);
      const good = await run({ results: [result(1), result(2)] });
      expect(good.skipped).toBe(0);
      expect(good.answers[0]).toHaveLength(2);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe('restrictBlocks', () => {
  it('asks an already matched later promise about pending earlier ones only', () => {
    const p = (id: string) => ({ id }) as Block['later'][number];
    const block = { party: 'M', area: 'x', laterYear: 2022, later: [p('l1'), p('l2')] };
    const blocks = restrictBlocks(
      [{ ...block, earlier: [p('e1'), p('e2')] }],
      new Set(['l1', 'e2']),
    );
    expect(blocks.map((b) => [b.later.map((x) => x.id), b.earlier.map((x) => x.id)])).toEqual([
      [['l1'], ['e1', 'e2']],
      [['l2'], ['e2']],
    ]);
  });
});

describe('disagreements', () => {
  const check = (earlier: string, later: string, same: boolean) => ({
    earlier,
    later,
    same,
    reason: '',
  });
  const checks = [check('a18', 'a26', true), check('a22', 'a26', false)];

  it('reports a rejected pair whose ends are both matched with a third', () => {
    const link = { earlier: 'a18', later: 'a22', relation: 'same' };
    expect(disagreements(checks, [link])).toEqual([
      {
        rejected: { earlier: 'a22', later: 'a26' },
        accepted: { earlier: 'a18', later: 'a26' },
        link,
      },
    ]);
  });

  it('reports nothing when the other ends are not matched', () => {
    expect(disagreements(checks, [])).toEqual([]);
  });
});
