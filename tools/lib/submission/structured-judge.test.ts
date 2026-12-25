import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { StructuredJudgeInput } from './structured-judge.ts';

// Mocked BEFORE the module under test is imported, so `createClaudeJudge`'s `query(...)` call
// resolves to this stub instead of starting a real Claude Agent SDK session (same reason other
// judges in this repo are tested through their own parse functions, not a real `query()` call: no
// network, no subscription login needed in CI).
const queryMock = vi.fn();
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: queryMock }));

const { createStructuredJudgeFactory, StructuredJudgeError } =
  await import('./structured-judge.ts');

// A tiny test judge shape (title + confidence), mirroring the conventions of
// tools/lib/data-review/judge.ts's FileJudge tests but kept generic-independent of any real
// submission schema, so these tests exercise the factory itself, not a specific judge's fields.
const testOutputSchema = z.strictObject({
  title: z.string().min(1),
  confidence: z.enum(['high', 'low']),
});
type TestOutput = z.infer<typeof testOutputSchema>;
interface TestContext {
  text: string;
}

const TEST_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    confidence: { type: 'string', enum: ['high', 'low'] },
  },
  required: ['title', 'confidence'],
  additionalProperties: false,
} as const;

function makeFactory() {
  return createStructuredJudgeFactory<TestContext, TestOutput>({
    toolName: 'test_tool',
    toolDescription: 'Report a test judgement.',
    schema: testOutputSchema,
    jsonSchema: TEST_JSON_SCHEMA,
    renderUserMessage: (ctx) => `Text: ${ctx.text}`,
    maxOutputTokens: 256,
    fakeOutput: (ctx) => ({ title: `fake: ${ctx.text}`, confidence: 'high' }),
  });
}

function input(
  over: Partial<StructuredJudgeInput<TestContext>> = {},
): StructuredJudgeInput<TestContext> {
  return { instructions: 'be a test judge', context: { text: 'hello' }, ...over };
}

describe('createFakeJudge', () => {
  it('is deterministic and derived from the context', async () => {
    const factory = makeFactory();
    const judge = factory.createFakeJudge();
    const res = await judge.judge(input());
    expect(res.output).toEqual({ title: 'fake: hello', confidence: 'high' });
    expect(res.tokens).toBeGreaterThan(0);
    expect(res.cost_usd).toBeUndefined();
  });
});

describe('createClaudeJudge', () => {
  it('calls query() with tools: [], strictMcpConfig, maxTurns: 3 and settingSources: [] -- no agentic loop (epic S-11(e))', async () => {
    queryMock.mockReset();
    async function* fakeResultStream() {
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        structured_output: { title: 'x', confidence: 'high' },
        modelUsage: {},
        usage: { input_tokens: 10, output_tokens: 5 },
      };
    }
    queryMock.mockReturnValue(fakeResultStream());

    const factory = makeFactory();
    const judge = factory.createClaudeJudge('claude-opus-5-5');
    const res = await judge.judge(input());

    expect(queryMock).toHaveBeenCalledTimes(1);
    const call = queryMock.mock.calls[0]?.[0] as { options: Record<string, unknown> };
    expect(call.options.tools).toEqual([]);
    expect(call.options.strictMcpConfig).toBe(true);
    expect(call.options.maxTurns).toBe(3);
    expect(call.options.settingSources).toEqual([]);
    expect(res.output).toEqual({ title: 'x', confidence: 'high' });
  });
});

describe('createApiJudge', () => {
  it('uses tool_choice auto with a strict named tool and instructs the model to always call it', async () => {
    let capturedRequest: Record<string, unknown> | undefined;
    const create = async (req: Record<string, unknown>) => {
      capturedRequest = req;
      return {
        content: [
          { type: 'tool_use', name: 'test_tool', input: { title: 'x', confidence: 'high' } },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      };
    };
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const factory = makeFactory();
    const judge = factory.createApiJudge('claude-opus-5-5', stub);
    const res = await judge.judge(input());
    expect(capturedRequest?.tool_choice).toEqual({ type: 'auto' });
    const tools = capturedRequest?.tools as Array<{ name: string; strict?: boolean }>;
    expect(tools[0]?.name).toBe('test_tool');
    expect(tools[0]?.strict).toBe(true);
    expect(capturedRequest?.system).toMatch(/always call/i);
    expect(res.output).toEqual({ title: 'x', confidence: 'high' });
    expect(res.cost_usd).toBeGreaterThanOrEqual(0);
  });

  it('never offers the model any tool other than its own judgement tool (no agentic loop)', async () => {
    let capturedRequest: Record<string, unknown> | undefined;
    const create = async (req: Record<string, unknown>) => {
      capturedRequest = req;
      return {
        content: [
          { type: 'tool_use', name: 'test_tool', input: { title: 'x', confidence: 'high' } },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    };
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = makeFactory().createApiJudge('claude-opus-5-5', stub);
    await judge.judge(input());
    const tools = capturedRequest?.tools as Array<{ name: string }>;
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe('test_tool');
  });

  it('raises a StructuredJudgeError carrying cost when the model never calls the tool', async () => {
    const create = async () => ({
      content: [{ type: 'text', text: 'no tool call' }],
      usage: { input_tokens: 20, output_tokens: 1 },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = makeFactory().createApiJudge('claude-opus-5-5', stub);
    await expect(judge.judge(input())).rejects.toBeInstanceOf(StructuredJudgeError);
  });

  it('raises a StructuredJudgeError when the tool input fails validation', async () => {
    const create = async () => ({
      content: [{ type: 'tool_use', name: 'test_tool', input: { title: '', confidence: 'maybe' } }],
      usage: { input_tokens: 5, output_tokens: 5 },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = makeFactory().createApiJudge('claude-opus-5-5', stub);
    await expect(judge.judge(input())).rejects.toBeInstanceOf(StructuredJudgeError);
  });
});

describe('createJudge', () => {
  it('the claude kind refuses ANTHROPIC_API_KEY', () => {
    const factory = makeFactory();
    expect(() =>
      factory.createJudge('claude', 'claude-opus-5-5', { ANTHROPIC_API_KEY: 'sk-x' }),
    ).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('the claude kind refuses ANTHROPIC_AUTH_TOKEN', () => {
    const factory = makeFactory();
    expect(() =>
      factory.createJudge('claude', 'claude-opus-5-5', { ANTHROPIC_AUTH_TOKEN: 'tok' }),
    ).toThrow(/ANTHROPIC_AUTH_TOKEN/);
  });

  it('the api kind requires --ci-api-billing', () => {
    const factory = makeFactory();
    expect(() =>
      factory.createJudge('api', 'claude-opus-5-5', {}, { ciApiBilling: false }),
    ).toThrow();
  });

  it('the api kind proceeds once every assertCiApiBilling condition holds', () => {
    const factory = makeFactory();
    expect(() =>
      factory.createJudge(
        'api',
        'claude-opus-5-5',
        { BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true', ANTHROPIC_API_KEY: 'sk-x' },
        { ciApiBilling: true },
      ),
    ).not.toThrow();
  });

  it('the fake kind needs no credentials', () => {
    const factory = makeFactory();
    expect(factory.createJudge('fake', 'irrelevant', {}).kind).toBe('fake');
  });

  it('rejects an unknown kind', () => {
    const factory = makeFactory();
    expect(() => factory.createJudge('bogus', 'claude-opus-5-5', {})).toThrow(/unknown judge kind/);
  });
});

describe('judgeFor', () => {
  it('a dry run never calls the real judge, needs no credentials', async () => {
    const factory = makeFactory();
    const judge = factory.judgeFor('api', 'claude-opus-5-5', true, {});
    await expect(judge.judge(input())).rejects.toThrow(/dry run/);
  });

  it('a non-dry run uses the real factory', () => {
    const factory = makeFactory();
    const judge = factory.judgeFor('fake', 'irrelevant', false, {});
    expect(judge.kind).toBe('fake');
  });
});

describe('estimateCostUsd', () => {
  it('is conservative: scales with prompt length and uses the max-output-token worst case', () => {
    const factory = makeFactory();
    const short = factory.estimateCostUsd('short', { text: 'a' }, 'claude-opus-5-5');
    const long = factory.estimateCostUsd('a'.repeat(10_000), { text: 'a' }, 'claude-opus-5-5');
    expect(long).toBeGreaterThan(short);
    expect(short).toBeGreaterThan(0);
  });
});
