/**
 * Generic single-structured-output model-call factory (epic hemsida-fngu, bead hemsida-fngu.6
 * design point 3): every NEW submission judge needs exactly one structured-output call per input
 * -- the new-promise drafter here, and its blind reviewer (hemsida-fngu.7) which reuses this same
 * factory rather than building a second one. Kinds `api` | `claude` | `fake`, following the exact
 * conventions of `tools/lib/data-review/judge.ts` (`createApiFileJudge` / `createClaudeFileJudge` /
 * `createFakeFileJudge`): `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` refusal for the `claude` kind
 * (the local subscription login only, never a billed key), `assertCiApiBilling` for the `api` kind,
 * `tool_choice: 'auto'` with a strict tool schema and an explicit system-prompt instruction to
 * always call it (never forced, since forcing `tool_choice` broke on claude-sonnet-5-5/claude-opus-5-5,
 * hemsida-8otx), parsing the named `tool_use` block rather than assuming one exists, and a response
 * that is billed for its real token usage whether or not the model calls the tool (contrast
 * hemsida-oc1c: `StructuredJudgeError` still carries `cost_usd` from the response's own `usage`).
 *
 * Secret isolation (epic S-11(e)): this is a STRUCTURED-OUTPUT-ONLY call, never a tool-use/agentic
 * loop. The `claude` path runs with `tools: []` (removes the built-in tools), `strictMcpConfig: true`
 * (without it the local login's MCP connector tools are still offered, hemsida-3qt9), so only the
 * SDK's internal `StructuredOutput` tool remains, and `thinking: { type: 'disabled' }` (the turns up
 * to `CLAUDE_MAX_TURNS` only let the SDK retry structured output that failed validation);
 * the `api` path's Messages API call offers the model no tool other than the one judgement tool
 * named by `spec.toolName`. The model therefore has no mechanism to read a file, run a shell
 * command or reach the network, whether or not it "wants to" -- confirmed by the "no agentic loop"
 * assertions in structured-judge.test.ts, since this is new code (not inherited from an existing,
 * already-structured-output-only judge like `RelabelJudge`/`reviewCandidate`).
 */
import { query } from '@anthropic-ai/claude-agent-sdk';
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { assertCiApiBilling, costUsdFromUsage, priceForModel } from '../api-billing.ts';
import { createClient } from '../claude.ts';
import { isTransientJudgeError, JudgeError } from '../link/judge.ts';
import type { ClaudeJudgeResult } from '../link/judge.ts';
import { CLAUDE_MAX_TURNS } from '../score/scorer.ts';

export { isTransientJudgeError };

export interface StructuredJudgeInput<TContext> {
  /** The full system prompt (role + rules + `UNTRUSTED_DATA_RULE` + `NO_CREDENTIALS_RULE`). */
  instructions: string;
  context: TContext;
}

export interface StructuredJudgeResult<TOutput> {
  output: TOutput;
  /** All tokens of the call (input, output and cache), for a pre-send budget guard and reporting. */
  tokens: number;
  /** Cost the provider reported; absent when it does not (the `claude`/subscription path). */
  cost_usd?: number;
}

/** An error from a judge call that still carries the real billed cost when known (contrast
 * hemsida-oc1c): a response is billed for its real token usage whether or not it calls the tool. */
export class StructuredJudgeError extends Error {
  cost_usd?: number;
  constructor(message: string, cost_usd?: number) {
    super(message);
    this.name = 'StructuredJudgeError';
    this.cost_usd = cost_usd;
  }
}

export interface StructuredJudge<TContext, TOutput> {
  kind: string;
  judge(input: StructuredJudgeInput<TContext>): Promise<StructuredJudgeResult<TOutput>>;
}

/** What one `createStructuredJudgeFactory` call needs to know about a specific judge's shape. */
export interface StructuredJudgeSpec<TContext, TOutput> {
  /** Name of the tool the model must call (`api` path) / embedded as the `claude` path's output format. */
  toolName: string;
  toolDescription: string;
  /** Validates and narrows the model's raw tool input/structured_output. */
  schema: z.ZodType<TOutput>;
  /** Strict JSON-schema mirror of `schema`, hand-kept in sync (same pattern as `judge.ts`'s
   * `FILE_JUDGEMENT_JSON_SCHEMA`): a strict JSON schema cannot express every zod refinement, so any
   * conditional rule still surfaces as a `schema.safeParse` failure, handled the same way as an
   * otherwise-invalid tool call. */
  jsonSchema: Record<string, unknown>;
  /** Builds the user message from the context. */
  renderUserMessage: (context: TContext) => string;
  /** Max output tokens on the `api` path's Messages API call. */
  maxOutputTokens: number;
  /** Deterministic fake output for a given context, used by the `fake` kind (tests and offline runs). */
  fakeOutput: (context: TContext) => TOutput;
}

function tokensFromUsage(usages: readonly ClaudeJudgeResult['modelUsage'][string][]): number {
  return usages.reduce(
    (s, u) =>
      s + u.inputTokens + u.outputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens,
    0,
  );
}

function costFromUsage(
  usages: readonly ClaudeJudgeResult['modelUsage'][string][],
): number | undefined {
  const costs = usages.map((u) => (u as { costUSD?: unknown }).costUSD);
  return costs.length && costs.every((c) => typeof c === 'number')
    ? (costs as number[]).reduce((a, b) => a + b, 0)
    : undefined;
}

/**
 * Builds the `kind`/`model` factory for one judge shape (`spec`). Mirrors `createJudge`/`judgeFor`
 * in `tools/lib/data-review/judge.ts` one for one, generalised over `TContext`/`TOutput`.
 */
export function createStructuredJudgeFactory<TContext, TOutput>(
  spec: StructuredJudgeSpec<TContext, TOutput>,
) {
  function parseClaudeMessage(message: ClaudeJudgeResult): StructuredJudgeResult<TOutput> {
    if (message.subtype !== 'success' || message.is_error) {
      const detail = message.result ?? message.errors?.join('; ') ?? 'no detail';
      throw new JudgeError(
        `claude: ${message.subtype} (status ${message.api_error_status ?? '-'}): ${detail}`,
        message.api_error_status,
        message.subtype === 'error_max_turns',
      );
    }
    const parsed = spec.schema.safeParse(message.structured_output);
    if (!parsed.success) {
      throw new StructuredJudgeError(
        `claude: structured_output does not match the ${spec.toolName} schema: ${parsed.error.message}`,
      );
    }
    const usages = Object.values(message.modelUsage);
    const tokens = usages.length ? tokensFromUsage(usages) : message.usage.input_tokens;
    const cost_usd = usages.length ? costFromUsage(usages) : undefined;
    return { output: parsed.data, tokens, ...(cost_usd === undefined ? {} : { cost_usd }) };
  }

  function createClaudeJudge(model: string): StructuredJudge<TContext, TOutput> {
    return {
      kind: 'claude',
      async judge(input) {
        const prompt = spec.renderUserMessage(input.context);
        for await (const message of query({
          prompt,
          options: {
            model,
            settingSources: [],
            // No tool-use/agentic loop (epic S-11(e)): a structured-output-only call.
            tools: [],
            strictMcpConfig: true, // `tools: []` removes built-ins only, not MCP connectors
            maxTurns: CLAUDE_MAX_TURNS, // room for the SDK to retry structured output (see scorer.ts)
            thinking: { type: 'disabled' },
            systemPrompt: input.instructions,
            outputFormat: { type: 'json_schema', schema: spec.jsonSchema },
          },
        })) {
          if (message.type !== 'result') continue;
          return parseClaudeMessage(message);
        }
        throw new Error('claude: query() ended without a result message');
      },
    };
  }

  function parseApiMessage(
    message: {
      content: Array<{ type: string; name?: string; input?: unknown }>;
      usage: {
        input_tokens: number;
        output_tokens: number;
        cache_read_input_tokens?: number | null;
        cache_creation_input_tokens?: number | null;
      };
    },
    model: string,
  ): StructuredJudgeResult<TOutput> {
    const block = message.content.find((b) => b.type === 'tool_use' && b.name === spec.toolName);
    if (!block) {
      throw new StructuredJudgeError(
        `api: the model did not call the \`${spec.toolName}\` tool (no matching tool_use block in the response)`,
        costUsdFromUsage(model, message.usage),
      );
    }
    const parsed = spec.schema.safeParse(block.input);
    if (!parsed.success) {
      throw new StructuredJudgeError(
        `api: no valid ${spec.toolName} output in the response: ${parsed.error.message}`,
        costUsdFromUsage(model, message.usage),
      );
    }
    const u = message.usage;
    const tokens =
      u.input_tokens +
      u.output_tokens +
      (u.cache_read_input_tokens ?? 0) +
      (u.cache_creation_input_tokens ?? 0);
    return { output: parsed.data, tokens, cost_usd: costUsdFromUsage(model, u) };
  }

  function createApiJudge(model: string, client?: Anthropic): StructuredJudge<TContext, TOutput> {
    return {
      kind: 'api',
      async judge(input) {
        const response = await (client ??= createClient()).messages.create({
          model,
          max_tokens: spec.maxOutputTokens,
          system: `${input.instructions}\n\nAlways call the \`${spec.toolName}\` tool with your answer; never reply with plain text.`,
          tools: [
            {
              name: spec.toolName,
              description: spec.toolDescription,
              input_schema: spec.jsonSchema as unknown as Anthropic.Tool.InputSchema,
              strict: true,
            },
          ],
          tool_choice: { type: 'auto' },
          messages: [{ role: 'user', content: spec.renderUserMessage(input.context) }],
        });
        return parseApiMessage(response, model);
      },
    };
  }

  function createFakeJudge(charsPerToken = 3): StructuredJudge<TContext, TOutput> {
    return {
      kind: 'fake',
      async judge(input) {
        const output = spec.fakeOutput(input.context);
        const chars = input.instructions.length + spec.renderUserMessage(input.context).length;
        return { output, tokens: Math.ceil(chars / charsPerToken) };
      },
    };
  }

  function createJudge(
    kind: string,
    model: string,
    env: Record<string, string | undefined> = process.env,
    opts: { ciApiBilling?: boolean } = {},
  ): StructuredJudge<TContext, TOutput> {
    if (kind === 'fake') return createFakeJudge();
    if (kind === 'claude') {
      if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
        throw new Error(
          'ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is set; the claude judge runs through the local subscription login ' +
            '(claude login), not a billed API key — unset it before running (or use the api judge on purpose)',
        );
      }
      return createClaudeJudge(model);
    }
    if (kind === 'api') {
      assertCiApiBilling({ flag: opts.ciApiBilling ?? false, env });
      // Fail fast on an unpriced model before any request is sent, so the budget guard never
      // counts a real request whose cost we could not have charged against a cap.
      priceForModel(model);
      return createApiJudge(model);
    }
    throw new Error(`unknown judge kind: ${kind}`);
  }

  /** The judge for a run. A dry run never calls it, so it needs no credentials: it gets a stand-in. */
  function judgeFor(
    kind: string,
    model: string,
    dryRun: boolean,
    env: Record<string, string | undefined> = process.env,
    opts: { ciApiBilling?: boolean } = {},
  ): StructuredJudge<TContext, TOutput> {
    if (!dryRun) return createJudge(kind, model, env, opts);
    return {
      kind,
      judge: async () => {
        throw new Error('a dry run must not call the judge');
      },
    };
  }

  /**
   * Rough pre-send budget estimate, same approach as `judge.ts`'s `estimateReviewCostUsd`: an
   * output allowance that defaults to `spec.maxOutputTokens` (the `api` path's own worst case, not
   * a hopeful average), so the estimate is conservative by construction.
   */
  function estimateCostUsd(
    systemPrompt: string,
    context: TContext,
    model: string,
    opts: { charsPerToken?: number; estimatedOutputTokens?: number } = {},
  ): number {
    const charsPerToken = opts.charsPerToken ?? 3;
    const estimatedOutputTokens = opts.estimatedOutputTokens ?? spec.maxOutputTokens;
    const price = priceForModel(model);
    const inputTokens =
      (systemPrompt.length + spec.renderUserMessage(context).length) / charsPerToken;
    return (
      (inputTokens * price.inputPerMTok) / 1e6 + (estimatedOutputTokens * price.outputPerMTok) / 1e6
    );
  }

  return {
    createClaudeJudge,
    createApiJudge,
    createFakeJudge,
    createJudge,
    judgeFor,
    estimateCostUsd,
  };
}
