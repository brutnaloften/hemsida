/**
 * Step (a) of re-grounding (epic hemsida-rbfg, design R-1, R-2): the billed RELABEL call, and the
 * deterministic `verifyAndClamp` post-processing that makes gaming the reviewer structurally
 * impossible (design R-2i). Same billed-call pattern as `./judge.ts` / `tools/lib/link/judge.ts`:
 * `tool_choice: 'auto'`, a strict tool schema, a system-prompt instruction to always call it, parsing
 * the named `tool_use` block rather than assuming one exists, and a `*Error` that still carries
 * `cost_usd` from the response's real `usage` even when the model never calls the tool (contrast
 * hemsida-oc1c).
 *
 * `decisionFor`-style split, here as `verifyAndClamp`: the MODEL reports a label/stage/confidence/
 * quote per document, but what the caller actually acts on (kept vs dropped, and at what relevance)
 * is always COMPUTED here, never taken from the model directly — a document is kept only if its
 * quote is found verbatim in its own text, its confidence is at least `minConfidence`, and its
 * relevance can never exceed what the head already claimed (design R-2i: the candidate set can only
 * move from head towards base, never past it, and never add anything the head did not already have).
 */
import { query } from '@anthropic-ai/claude-agent-sdk';
import type Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { evalLabelSchema, evalStageSchema } from '../../../src/schema/eval.ts';
import { assertCiApiBilling, costUsdFromUsage, priceForModel } from '../api-billing.ts';
import { createClient } from '../claude.ts';
import type { ClaudeJudgeResult } from '../link/judge.ts';
import { JudgeError } from '../link/judge.ts';
import { normalizeDigits } from './context.ts';
import { reviewConfidenceSchema, type ReviewConfidence } from './judge.ts';
import { buildRelabelUserMessage, RETRY_TEMPLATE_VERSION } from './retry-prompt.ts';
import type {
  DroppedRelabelDocument,
  KeptRelabelDocument,
  RelabelCandidate,
  RelabelInput,
  RelabelResult,
} from './types.ts';

/** Default model for the RELABEL call: the producer model (claude-sonnet-5-5), the one that wrote
 * the original evidence/reasoning the review flagged — NEVER the reviewer model (design R-2vi),
 * enforced by `createRelabelJudge` below rather than left to the caller to remember. */
export const DEFAULT_RELABEL_MODEL = 'claude-sonnet-5-5';

/** Max output tokens on the `api` path's Messages API call: several documents, one quote each. */
export const RELABEL_API_MAX_OUTPUT_TOKENS = 4096;

/** What the model reports for one candidate document in its single `relabel` tool call. */
export const relabelDocumentSchema = z
  .strictObject({
    dok_id: z.string().min(1),
    label: evalLabelSchema,
    stage: evalStageSchema,
    confidence: reviewConfidenceSchema,
    reason_en: z.string().min(1),
    /** Verbatim quote from the document's own text, required for `match`/`partial`; `''` only for
     * `no_match`/`contradicts` (the design's "quote '' allowed only for no_match/contradicts"). */
    quote: z.string(),
  })
  .superRefine((d, ctx) => {
    if ((d.label === 'match' || d.label === 'partial') && d.quote.trim() === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['quote'],
        message: 'a document labelled match or partial needs a non-empty supporting quote',
      });
    }
  });
export type RelabelDocument = z.infer<typeof relabelDocumentSchema>;

export const relabelOutputSchema = z.strictObject({
  documents: z.array(relabelDocumentSchema),
});
export type RelabelOutput = z.infer<typeof relabelOutputSchema>;

/** JSON-schema mirror of `relabelDocumentSchema`'s shape, hand-kept in sync (same pattern as
 * `./judge.ts`'s `FILE_JUDGEMENT_JSON_SCHEMA`), embedded directly as a `strict: true` tool schema.
 * The match/partial-needs-a-quote rule is enforced only by the zod schema above (a strict JSON
 * schema cannot express a conditional field requirement); a document that violates it still parses
 * as a schema failure at `relabelOutputSchema.safeParse`, which is exactly the "invalid tool input"
 * failure path every billed call here already has to handle. */
export const RELABEL_JSON_SCHEMA = {
  type: 'object',
  properties: {
    documents: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          dok_id: { type: 'string' },
          label: { type: 'string', enum: evalLabelSchema.options },
          stage: { type: 'string', enum: evalStageSchema.options },
          confidence: { type: 'string', enum: reviewConfidenceSchema.options },
          reason_en: { type: 'string' },
          quote: { type: 'string' },
        },
        required: ['dok_id', 'label', 'stage', 'confidence', 'reason_en', 'quote'],
        additionalProperties: false,
      },
    },
  },
  required: ['documents'],
  additionalProperties: false,
} as const;

export interface RawRelabelResult {
  documents: RelabelDocument[];
  /** All tokens of the call (input, output and cache), for the estimate-based guard and reporting. */
  tokens: number;
  /** Cost the provider reported; absent when it does not (the `claude`/subscription path). */
  cost_usd?: number;
}

/** An error from a relabel call that still carries the real billed cost when known (contrast
 * hemsida-oc1c): a response is billed for its real token usage whether or not it calls the tool. */
export class RelabelJudgementError extends Error {
  cost_usd?: number;
  constructor(message: string, cost_usd?: number) {
    super(message);
    this.name = 'RelabelJudgementError';
    this.cost_usd = cost_usd;
  }
}

export interface RelabelJudgeInput {
  /** System prompt: `./retry-prompt.ts`'s `buildRelabelSystemPrompt`. */
  instructions: string;
  input: RelabelInput;
}

export interface RelabelJudge {
  kind: string;
  relabel(input: RelabelJudgeInput): Promise<RawRelabelResult>;
}

export function parseClaudeRelabelJudgement(message: ClaudeJudgeResult): RawRelabelResult {
  if (message.subtype !== 'success' || message.is_error) {
    const detail = message.result ?? message.errors?.join('; ') ?? 'no detail';
    throw new JudgeError(
      `claude: ${message.subtype} (status ${message.api_error_status ?? '-'}): ${detail}`,
      message.api_error_status,
    );
  }
  const parsed = relabelOutputSchema.safeParse(message.structured_output);
  if (!parsed.success) {
    throw new RelabelJudgementError(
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
    documents: parsed.data.documents,
    tokens,
    ...(cost_usd === undefined ? {} : { cost_usd }),
  };
}

export function createClaudeRelabelJudge(model: string): RelabelJudge {
  return {
    kind: 'claude',
    async relabel(input) {
      const prompt = buildRelabelUserMessage(input.input);
      for await (const message of query({
        prompt,
        options: {
          model,
          settingSources: [],
          tools: [],
          maxTurns: 1,
          thinking: { type: 'disabled' },
          systemPrompt: input.instructions,
          outputFormat: { type: 'json_schema', schema: RELABEL_JSON_SCHEMA },
        },
      })) {
        if (message.type !== 'result') continue;
        return parseClaudeRelabelJudgement(message);
      }
      throw new Error('claude: query() ended without a result message');
    },
  };
}

/** Pulls the relabel output out of a Messages API response (`tool_choice: 'auto'`, same reasoning
 * as `./judge.ts`'s `parseApiFileJudgement`: a response with no matching `tool_use` block is
 * possible and must fail clearly, still carrying its real billed cost). */
export function parseApiRelabelJudgement(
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
): RawRelabelResult {
  const block = message.content.find((b) => b.type === 'tool_use' && b.name === 'relabel');
  if (!block) {
    throw new RelabelJudgementError(
      'api: the model did not call the `relabel` tool (no matching tool_use block in the response)',
      costUsdFromUsage(model, message.usage),
    );
  }
  const parsed = relabelOutputSchema.safeParse(block.input);
  if (!parsed.success) {
    throw new RelabelJudgementError(
      `api: no valid relabel output in the response: ${parsed.error.message}`,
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
    documents: parsed.data.documents,
    tokens,
    cost_usd: costUsdFromUsage(model, u),
  };
}

/** Billed Messages API (needs ANTHROPIC_API_KEY, gated behind `assertCiApiBilling` in
 * `createRelabelJudge` below). Cost is computed from the response's real token usage. */
export function createApiRelabelJudge(model: string, client?: Anthropic): RelabelJudge {
  return {
    kind: 'api',
    async relabel(input) {
      const response = await (client ??= createClient()).messages.create({
        model,
        max_tokens: RELABEL_API_MAX_OUTPUT_TOKENS,
        system: `${input.instructions}\n\nAlways call the \`relabel\` tool with your answer; never reply with plain text.`,
        tools: [
          {
            name: 'relabel',
            description:
              'Record a re-judged label/stage/confidence/quote for every candidate document listed.',
            input_schema: RELABEL_JSON_SCHEMA as unknown as Anthropic.Tool.InputSchema,
            strict: true,
          },
        ],
        tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: buildRelabelUserMessage(input.input) }],
      });
      return parseApiRelabelJudgement(response, model);
    },
  };
}

/** `kind`-derived default stage, same heuristic `tools/lib/link/judge.ts`'s fake judge uses. */
function fakeStageOf(kind: string): 'definitive' | 'preparatory' | 'background' {
  return kind === 'bet' ? 'definitive' : kind ? 'preparatory' : 'background';
}

/**
 * Deterministic offline judge for tests and `fake` smoke runs (design): labels `no_match` every
 * document whose designation appears in a hard objection's designation (objections passed in are
 * always hard findings — see `RelabelObjection`'s doc comment), keeps every other document at its
 * head relevance with the stage carried from head (or a `kind`-derived default), confidence `high`,
 * quote = the first 60 characters of its text.
 */
export function createFakeRelabelJudge(charsPerToken = 3): RelabelJudge {
  return {
    kind: 'fake',
    async relabel({ instructions, input }) {
      const objectionDesignations = new Set(
        input.objections.map((o) => o.designation).filter((d): d is string => !!d),
      );
      const documents: RelabelDocument[] = input.candidates.map((c) => {
        const stage = c.headStage ?? fakeStageOf(c.kind);
        if (objectionDesignations.has(c.designation)) {
          return {
            dok_id: c.dok_id,
            label: 'no_match',
            stage,
            confidence: 'high',
            reason_en: `fake judge: designation ${c.designation} is named in a reviewer objection`,
            quote: '',
          };
        }
        return {
          dok_id: c.dok_id,
          label: c.headRelevance === 'full' ? 'match' : 'partial',
          stage,
          confidence: 'high',
          reason_en: 'fake judge: no objection names this document, kept at head relevance',
          quote: c.documentText.slice(0, 60),
        };
      });
      const chars = instructions.length + buildRelabelUserMessage(input).length;
      return { documents, tokens: Math.ceil(chars / charsPerToken) };
    },
  };
}

/**
 * Creates the RELABEL judge for `kind`. Refuses when `model` equals `reviewerModel` (design R-2vi):
 * independence between the producer and the reviewer is a hard requirement, not a convention, so it
 * is enforced here rather than left to every caller to remember.
 */
export function createRelabelJudge(
  kind: string,
  model: string,
  reviewerModel: string,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): RelabelJudge {
  if (model === reviewerModel) {
    throw new Error(
      `the relabel model (${model}) must differ from the reviewer model (${reviewerModel}): ` +
        're-grounding independence (design hemsida-rbfg R-2vi) requires a different model',
    );
  }
  if (kind === 'fake') return createFakeRelabelJudge();
  if (kind === 'claude') {
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
      throw new Error(
        'ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is set; the claude relabel judge runs through the local subscription login ' +
          '(claude login), not a billed API key — unset it before running (or use the api judge on purpose)',
      );
    }
    return createClaudeRelabelJudge(model);
  }
  if (kind === 'api') {
    assertCiApiBilling({ flag: opts.ciApiBilling ?? false, env });
    priceForModel(model);
    return createApiRelabelJudge(model);
  }
  throw new Error(`unknown relabel judge kind: ${kind}`);
}

/** The relabel judge for a run. A dry run never calls it, so it needs no credentials. */
export function relabelJudgeFor(
  kind: string,
  model: string,
  reviewerModel: string,
  dryRun: boolean,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): RelabelJudge {
  if (!dryRun) return createRelabelJudge(kind, model, reviewerModel, env, opts);
  return {
    kind,
    relabel: async () => {
      throw new Error('a dry run must not call the relabel judge');
    },
  };
}

/**
 * Rough pre-send budget estimate, same approach as `./judge.ts`'s `estimateReviewCostUsd`: an output
 * allowance that defaults to the `api` path's own `max_tokens` (the real worst case), not a
 * hopeful average, so this estimate is conservative by construction.
 */
export function estimateRelabelCostUsd(
  systemPrompt: string,
  input: RelabelInput,
  model: string,
  opts: { charsPerToken?: number; estimatedOutputTokens?: number } = {},
): number {
  const charsPerToken = opts.charsPerToken ?? 3;
  const estimatedOutputTokens = opts.estimatedOutputTokens ?? RELABEL_API_MAX_OUTPUT_TOKENS;
  const price = priceForModel(model);
  const inputTokens = (systemPrompt.length + buildRelabelUserMessage(input).length) / charsPerToken;
  return (
    (inputTokens * price.inputPerMTok) / 1e6 + (estimatedOutputTokens * price.outputPerMTok) / 1e6
  );
}

/**
 * Content-addressed cache key (design R-9): `kind`, `model`, `RETRY_TEMPLATE_VERSION`, the rules
 * hash and the exact rendered prompt — the rendered user message already includes the objection
 * text, so a changed objection (a different earlier attempt, or a different first-pass finding)
 * changes the key on its own, the same way a changed rules text does. Never a PR number or run name.
 */
export function relabelCacheKey(
  kind: string,
  model: string,
  rulesHashHex: string,
  systemPrompt: string,
  input: RelabelInput,
): string {
  const payload = JSON.stringify({
    kind,
    model,
    templateVersion: RETRY_TEMPLATE_VERSION,
    rulesHash: rulesHashHex,
    systemPrompt,
    userMessage: buildRelabelUserMessage(input),
  });
  return createHash('sha256').update(payload).digest('hex');
}

// ---- verifyAndClamp ----

const CONFIDENCE_RANK: Record<ReviewConfidence, number> = { low: 0, medium: 1, high: 2 };

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Whether `quote` is found verbatim in `text`, after whitespace-collapsing and digit-normalizing
 * both sides (`./context.ts`'s `normalizeDigits`) so a quote matches regardless of which thousands/
 * decimal notation either side used. */
export function quoteFoundInText(quote: string, text: string): boolean {
  if (quote.trim() === '') return false;
  const normQuote = normalizeDigits(collapseWhitespace(quote));
  const normText = normalizeDigits(collapseWhitespace(text));
  return normText.includes(normQuote);
}

/** Clamps a `match`/`partial` label to the candidate's own head relevance (design R-2i): `match` on
 * a head-`full` document stays `full`; `match` on a head-`partial` document is clamped DOWN to
 * `partial` (never promoted); `partial` always stays `partial`. Never produces a relevance the head
 * did not already claim. */
function clampRelevance(
  label: 'match' | 'partial',
  headRelevance: RelabelCandidate['headRelevance'],
): RelabelCandidate['headRelevance'] {
  if (label === 'partial') return 'partial';
  return headRelevance;
}

export interface VerifyAndClampOptions {
  /** A document below this confidence is dropped (same `min_confidence` as the link config
   * thresholds the original labelling run used). */
  minConfidence: ReviewConfidence;
}

/**
 * Deterministic post-processing of one RELABEL call's raw output (design R-2i, acceptance criteria
 * 2): verifies every `match`/`partial` quote against the candidate's own `documentText`, drops a
 * document the model omitted, ignores a `dok_id` that is not one of the candidates, drops anything
 * below `minConfidence`, and clamps relevance so the result can never exceed the head's own claim.
 * `contradicts` is dropped from the kept evidence but always reported, never silently hidden.
 */
export function verifyAndClamp(
  documents: readonly RelabelDocument[],
  candidates: readonly RelabelCandidate[],
  opts: VerifyAndClampOptions,
): RelabelResult {
  const byDokId = new Map(candidates.map((c) => [c.dok_id, c]));
  const seen = new Set<string>();
  const kept: KeptRelabelDocument[] = [];
  const dropped: DroppedRelabelDocument[] = [];
  const ignored: string[] = [];
  const quote_failures: string[] = [];
  const contradicts: DroppedRelabelDocument[] = [];

  for (const doc of documents) {
    const candidate = byDokId.get(doc.dok_id);
    if (!candidate) {
      ignored.push(doc.dok_id);
      continue;
    }
    if (seen.has(doc.dok_id)) continue; // a duplicate entry for the same dok_id: first one wins
    seen.add(doc.dok_id);

    if (CONFIDENCE_RANK[doc.confidence] < CONFIDENCE_RANK[opts.minConfidence]) {
      dropped.push({
        dok_id: doc.dok_id,
        reason: `confidence ${doc.confidence} is below the minimum ${opts.minConfidence}`,
      });
      continue;
    }

    if (doc.label === 'no_match') {
      dropped.push({ dok_id: doc.dok_id, reason: 'labelled no_match' });
      continue;
    }

    if (doc.label === 'contradicts') {
      contradicts.push({ dok_id: doc.dok_id, reason: doc.reason_en });
      continue;
    }

    if (!quoteFoundInText(doc.quote, candidate.documentText)) {
      quote_failures.push(doc.dok_id);
      dropped.push({
        dok_id: doc.dok_id,
        reason: 'the quote was not found verbatim in the document text',
      });
      continue;
    }

    kept.push({
      dok_id: doc.dok_id,
      relevance: clampRelevance(doc.label, candidate.headRelevance),
      stage: doc.stage ?? candidate.headStage,
      note_en: doc.reason_en,
    });
  }

  for (const candidate of candidates) {
    if (!seen.has(candidate.dok_id)) {
      dropped.push({ dok_id: candidate.dok_id, reason: 'missing from the relabel output' });
    }
  }

  return { kept, dropped, ignored, quote_failures, contradicts };
}
