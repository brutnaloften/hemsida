/**
 * Layer (b)'s billed judge (epic hemsida-bss6, design D-5): one model judgement per changed
 * promise file. Kinds `api` / `claude` / `fake`, same shape as `tools/lib/link/judge.ts`'s
 * `createJudge` — that file is the reference implementation on purpose, because it carries the fix
 * for a real production bug (hemsida-8otx, PR #323): forcing `tool_choice` on the judgement tool
 * broke on claude-sonnet-5-5/claude-opus-5-5, so every billed call here uses `tool_choice: 'auto'`,
 * a strict tool schema, an explicit system-prompt instruction to always call it, and parses the
 * named `tool_use` block rather than assuming one exists.
 *
 * Output shape and the `decision` rule. The model reports `findings` and an overall `confidence`,
 * never a `decision` — `decision` is always COMPUTED here, never taken from the model, so a model
 * that is unsure of its own meta-judgement cannot override the deterministic rule: a file is
 * `indefensible` iff at least one finding is `severity: 'hard'`; `minor` findings never flip the
 * decision. The model's OWN tool schema (`judgeFindingSchema` / `FILE_JUDGEMENT_JSON_SCHEMA` below)
 * therefore only offers `hard` and `minor`, never `attention`: `attention` is a preflight-only
 * concept (`./checks.ts`'s header comment) meaning "the billed judge must confirm or clear this
 * against the full text" — once the judge itself has looked, there is no third state left to
 * report. Confirming a preflight `attention` finding as real means re-reporting it here with
 * `severity: 'hard'`; dismissing one means leaving it out of `findings` and saying why in
 * `summary_en`. (Code review round 1 on this bead caught a mismatch here: the prompt told the
 * model `attention` alone would not revert the file, while `decisionFor` reverted on `attention`
 * unconditionally — removing `attention` from the model-facing schema entirely closes that gap
 * instead of just reconciling the wording.) A `defensible` decision at `confidence: 'low'` is then
 * itself downgraded to `indefensible` (`finalizeJudgement` below) — the project's "prefer
 * unassessed over a guess" rule (AGENTS.md) applies to the reviewer's own uncertainty just as much
 * as to a verdict.
 *
 * Billing and the budget (contrast hemsida-oc1c). A Messages API reply with no `judgement`-tool
 * `tool_use` block, or one whose `input` fails validation, is STILL billed for its real token
 * usage — the response carries `usage` regardless of whether the model called the tool. Both
 * failure paths therefore throw `FileJudgementError` with `cost_usd` set from that usage (same
 * pattern as `tools/lib/write-reasoning.ts`'s `InvalidReasoningOutput`), so a caller charging spend
 * against a budget (hemsida-bss6.3's `REVIEW_MAX_COST_USD`) can still count it — the exact gap
 * hemsida-oc1c found in `link-pairs`/`judge-sfs` must not be repeated here.
 */
import { query } from '@anthropic-ai/claude-agent-sdk';
import type Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assertCiApiBilling, costUsdFromUsage, priceForModel } from '../api-billing.ts';
import { createClient } from '../claude.ts';
import { JudgeError, isTransientJudgeError } from '../link/judge.ts';
import type { ClaudeJudgeResult } from '../link/judge.ts';
import { renderReviewContext, type ReviewContext } from './context.ts';
import { REVIEW_TEMPLATE_VERSION } from './prompt.ts';
import { findingCategorySchema, FINDING_CATEGORIES, type Finding } from './types.ts';
import { CLAUDE_MAX_TURNS } from '../score/scorer.ts';

export { isTransientJudgeError };

/** Default model for the billed judge (design): a different model from the claude-sonnet-5-5 that
 * wrote the evidence and reasoning, for independence. Confirmed/changed by hemsida-bss6.7. */
export const DEFAULT_REVIEW_MODEL = 'claude-opus-5-5';

/** Max output tokens on the `api` path's Messages API call; `estimateReviewCostUsd` defaults its
 * output-token estimate to this, so the "conservative" budget estimate cannot run below the real
 * worst case the call itself allows. */
export const API_MAX_OUTPUT_TOKENS = 2048;

export const REVIEW_CONFIDENCES = ['high', 'medium', 'low'] as const;
export const reviewConfidenceSchema = z.enum(REVIEW_CONFIDENCES);
export type ReviewConfidence = z.infer<typeof reviewConfidenceSchema>;

export const REVIEW_DECISIONS = ['defensible', 'indefensible'] as const;
export const reviewDecisionSchema = z.enum(REVIEW_DECISIONS);
export type ReviewDecision = z.infer<typeof reviewDecisionSchema>;

/**
 * Severities the MODEL may report, deliberately narrower than the shared `./types.ts` `Finding`
 * (`hard` | `attention` | `minor`): `attention` only exists at the preflight layer, as a suspicion
 * for the billed judge to resolve one way or the other. Confirming one means re-reporting it here
 * as `hard`; dismissing one means leaving it out (see module comment).
 */
export const JUDGE_FINDING_SEVERITIES = ['hard', 'minor'] as const;
/** The narrower finding shape the model's own tool schema reports (exported so `./cache.ts` can
 * type a `ReviewCacheEntry`'s `findings` the same way, rather than the broader `./types.ts`
 * `Finding`, which would let an `attention` value slip through the cache layer's own typing). */
export const judgeFindingSchema = z.strictObject({
  category: findingCategorySchema,
  severity: z.enum(JUDGE_FINDING_SEVERITIES),
  detail: z.string().min(1),
  designation: z.string().min(1).optional(),
});
const JUDGE_FINDING_JSON_SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: FINDING_CATEGORIES },
    severity: { type: 'string', enum: JUDGE_FINDING_SEVERITIES },
    detail: { type: 'string' },
    designation: { type: 'string' },
  },
  required: ['category', 'severity', 'detail'],
  additionalProperties: false,
} as const;

/** What the model reports in one tool call: never `decision` (see module comment). */
export const fileJudgementSchema = z.strictObject({
  findings: z.array(judgeFindingSchema),
  confidence: reviewConfidenceSchema,
  /** English, one or two sentences: what the model checked, including why it dismissed any
   * preflight `attention` finding it is not re-reporting as `hard`, and why it reached this
   * confidence. */
  summary_en: z.string().min(1),
});
export type FileJudgement = z.infer<typeof fileJudgementSchema>;

export const FILE_JUDGEMENT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    findings: { type: 'array', items: JUDGE_FINDING_JSON_SCHEMA },
    confidence: { type: 'string', enum: REVIEW_CONFIDENCES },
    summary_en: { type: 'string' },
  },
  required: ['findings', 'confidence', 'summary_en'],
  additionalProperties: false,
} as const;

/** `decision` always computed, never asked of the model (module comment above): `indefensible`
 * iff at least one finding is `severity: 'hard'` (the model's own schema never reports `attention`
 * — see `JUDGE_FINDING_SEVERITIES`), `minor` findings never flip it. */
export function decisionFor(findings: readonly Finding[]): ReviewDecision {
  return findings.some((f) => f.severity === 'hard') ? 'indefensible' : 'defensible';
}

/**
 * Finalises a raw `FileJudgement` into the result the caller acts on: computes `decision` from
 * `findings` and then downgrades a `defensible` decision to `indefensible` when `confidence` is
 * `'low'` (design: "prefer unassessed over a guess" applied to the reviewer's own uncertainty).
 */
export function finalizeJudgement(
  judgement: FileJudgement,
): FileJudgement & { decision: ReviewDecision } {
  const raw = decisionFor(judgement.findings);
  const decision: ReviewDecision =
    raw === 'defensible' && judgement.confidence === 'low' ? 'indefensible' : raw;
  return { ...judgement, decision };
}

export interface FileJudgeInput {
  /** System prompt: reviewer role + verdict rules + checklist (`./prompt.ts`'s `buildReviewSystemPrompt`). */
  instructions: string;
  context: ReviewContext;
}
export interface FileJudgeResult extends FileJudgement {
  decision: ReviewDecision;
  /** All tokens of the call (input, output and cache), for the estimate-based guard and reporting. */
  tokens: number;
  /** Cost the provider reported; absent when it does not (the `claude`/subscription path). */
  cost_usd?: number;
}

/** An error from a judge call that still carries the real billed cost when known (contrast hemsida-oc1c). */
export class FileJudgementError extends Error {
  cost_usd?: number;
  constructor(message: string, cost_usd?: number) {
    super(message);
    this.name = 'FileJudgementError';
    this.cost_usd = cost_usd;
  }
}

export interface FileJudge {
  kind: string;
  judge(input: FileJudgeInput): Promise<FileJudgeResult>;
}

export function parseClaudeFileJudgement(message: ClaudeJudgeResult): FileJudgeResult {
  if (message.subtype !== 'success' || message.is_error) {
    const detail = message.result ?? message.errors?.join('; ') ?? 'no detail';
    throw new JudgeError(
      `claude: ${message.subtype} (status ${message.api_error_status ?? '-'}): ${detail}`,
      message.api_error_status,
      message.subtype === 'error_max_turns',
    );
  }
  const parsed = fileJudgementSchema.safeParse(message.structured_output);
  if (!parsed.success) {
    throw new FileJudgementError(
      `claude: structured_output does not match the schema: ${parsed.error.message}`,
    );
  }
  const usages = Object.values(message.modelUsage);
  const tokens = usages.length
    ? usages.reduce(
        (s, u) =>
          s + u.inputTokens + u.outputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens,
        0,
      )
    : message.usage.input_tokens;
  const costs = usages.map((u) => (u as { costUSD?: unknown }).costUSD);
  const cost_usd =
    costs.length && costs.every((c) => typeof c === 'number')
      ? (costs as number[]).reduce((a, b) => a + b, 0)
      : undefined;
  return {
    ...finalizeJudgement(parsed.data),
    tokens,
    ...(cost_usd === undefined ? {} : { cost_usd }),
  };
}

export function createClaudeFileJudge(model: string): FileJudge {
  return {
    kind: 'claude',
    async judge(input) {
      const prompt = renderReviewContext(input.context);
      for await (const message of query({
        prompt,
        options: {
          model,
          settingSources: [],
          tools: [],
          strictMcpConfig: true, // `tools: []` removes built-ins only, not MCP connectors
          maxTurns: CLAUDE_MAX_TURNS, // room for the SDK to retry structured output (see scorer.ts)
          thinking: { type: 'disabled' },
          systemPrompt: input.instructions,
          outputFormat: { type: 'json_schema', schema: FILE_JUDGEMENT_JSON_SCHEMA },
        },
      })) {
        if (message.type !== 'result') continue;
        return parseClaudeFileJudgement(message);
      }
      throw new Error('claude: query() ended without a result message');
    },
  };
}

/**
 * Pull the judgement out of a Messages API response. `tool_choice` is `auto` (forcing a tool call
 * broke on claude-sonnet-5-5/claude-opus-5-5, hemsida-8otx), so a response with no matching
 * `tool_use` block is possible and must fail clearly — AND still carry its real billed cost
 * (contrast hemsida-oc1c), since the response's `usage` is real either way.
 */
export function parseApiFileJudgement(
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
): FileJudgeResult {
  const block = message.content.find((b) => b.type === 'tool_use' && b.name === 'file_findings');
  if (!block) {
    throw new FileJudgementError(
      'api: the model did not call the `file_findings` tool (no matching tool_use block in the response)',
      costUsdFromUsage(model, message.usage),
    );
  }
  const parsed = fileJudgementSchema.safeParse(block.input);
  if (!parsed.success) {
    throw new FileJudgementError(
      `api: no valid judgement in the response: ${parsed.error.message}`,
      costUsdFromUsage(model, message.usage),
    );
  }
  const u = message.usage;
  const tokens =
    u.input_tokens +
    u.output_tokens +
    (u.cache_read_input_tokens ?? 0) +
    (u.cache_creation_input_tokens ?? 0);
  return {
    ...finalizeJudgement(parsed.data),
    tokens,
    cost_usd: costUsdFromUsage(model, u),
  };
}

/**
 * Billed Messages API (needs ANTHROPIC_API_KEY, gated behind `assertCiApiBilling` in `createJudge`
 * below). Cost is computed from the response's real token usage at the per-model price table in
 * `api-billing.ts`.
 */
export function createApiFileJudge(model: string, client?: Anthropic): FileJudge {
  return {
    kind: 'api',
    async judge(input) {
      const response = await (client ??= createClient()).messages.create({
        model,
        max_tokens: API_MAX_OUTPUT_TOKENS,
        system: `${input.instructions}\n\nAlways call the \`file_findings\` tool with your answer; never reply with plain text.`,
        tools: [
          {
            name: 'file_findings',
            description: 'Record every finding for this one changed promise file (empty if none).',
            input_schema: FILE_JUDGEMENT_JSON_SCHEMA as unknown as Anthropic.Tool.InputSchema,
            strict: true,
          },
        ],
        tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: renderReviewContext(input.context) }],
      });
      return parseApiFileJudgement(response, model);
    },
  };
}

/**
 * Deterministic offline judge for tests and `fake` smoke runs: flags a file iff at least one
 * preflight finding is `hard` (enough for CLI tests) by re-reporting every `hard` finding it was
 * given; it never invents a new finding and never confirms an `attention` one on its own.
 */
export function createFakeFileJudge(charsPerToken = 3): FileJudge {
  return {
    kind: 'fake',
    async judge(input) {
      const findings = input.context.preflightFindings.filter(
        (f): f is Finding & { severity: 'hard' } => f.severity === 'hard',
      );
      const judgement: FileJudgement = {
        findings,
        confidence: 'high',
        summary_en: findings.length
          ? `fake judge: re-reports ${findings.length} hard preflight finding(s)`
          : 'fake judge: no hard preflight finding, nothing to confirm',
      };
      const chars = input.instructions.length + renderReviewContext(input.context).length;
      return { ...finalizeJudgement(judgement), tokens: Math.ceil(chars / charsPerToken) };
    },
  };
}

export function createJudge(
  kind: string,
  model: string,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): FileJudge {
  if (kind === 'fake') return createFakeFileJudge();
  if (kind === 'claude') {
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
      throw new Error(
        'ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is set; the claude judge runs through the local subscription login ' +
          '(claude login), not a billed API key — unset it before running (or use the api judge on purpose)',
      );
    }
    return createClaudeFileJudge(model);
  }
  if (kind === 'api') {
    assertCiApiBilling({ flag: opts.ciApiBilling ?? false, env });
    // Fail fast on an unpriced model before any request is sent, so the budget guard never counts
    // a real request whose cost we could not have charged against --max-cost.
    priceForModel(model);
    return createApiFileJudge(model);
  }
  throw new Error(`unknown judge kind: ${kind}`);
}

/** The judge for a run. A dry run never calls it, so it needs no credentials: it gets a stand-in. */
export function judgeFor(
  kind: string,
  model: string,
  dryRun: boolean,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): FileJudge {
  if (!dryRun) return createJudge(kind, model, env, opts);
  return {
    kind,
    judge: async () => {
      throw new Error('a dry run must not call the judge');
    },
  };
}

/**
 * Rough pre-send budget estimate (design: "`estimateReviewCostUsd(context)` for the pre-send
 * budget check"): chars of the system prompt plus the rendered context, at `charsPerToken`, priced
 * as input tokens, plus an output-token allowance that defaults to `API_MAX_OUTPUT_TOKENS` (the
 * `api` path's own `max_tokens`) rather than a typical-case guess — so this estimate is the real
 * worst case the call can hit, not merely a hopeful average. Deliberately conservative (slightly
 * over, not under) so a run never blows through `--max-cost` between the estimate and the real call.
 */
export function estimateReviewCostUsd(
  systemPrompt: string,
  context: ReviewContext,
  model: string,
  opts: { charsPerToken?: number; estimatedOutputTokens?: number } = {},
): number {
  const charsPerToken = opts.charsPerToken ?? 3;
  const estimatedOutputTokens = opts.estimatedOutputTokens ?? API_MAX_OUTPUT_TOKENS;
  const price = priceForModel(model);
  const inputTokens = (systemPrompt.length + renderReviewContext(context).length) / charsPerToken;
  return (
    (inputTokens * price.inputPerMTok) / 1e6 + (estimatedOutputTokens * price.outputPerMTok) / 1e6
  );
}

/**
 * Content-addressed cache key (design D-5): `kind`, `model`, `REVIEW_TEMPLATE_VERSION`, the rules
 * hash and the exact rendered prompt — never a PR number or run name, so re-reviewing an unchanged
 * file (round 2+ of the revert-and-reloop in hemsida-bss6.5, or a rerun with the same inputs) is a
 * cache hit. Same content-addressing pattern as `tools/lib/link/cache.ts`.
 */
export function reviewCacheKey(
  kind: string,
  model: string,
  rulesHashHex: string,
  systemPrompt: string,
  context: ReviewContext,
): string {
  const payload = JSON.stringify({
    kind,
    model,
    templateVersion: REVIEW_TEMPLATE_VERSION,
    rulesHash: rulesHashHex,
    systemPrompt,
    userMessage: renderReviewContext(context),
  });
  return createHash('sha256').update(payload).digest('hex');
}
