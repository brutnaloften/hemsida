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
 *
 * Secret isolation (epic hemsida-fngu design S-11; `RelabelJudge` here is reused unchanged by the
 * submission evidence drafter, `tools/lib/submission/evidence-prompt.ts`/`evidence-draft.ts`,
 * hemsida-fngu.5): this is a STRUCTURED-OUTPUT-ONLY call, never a tool-use/agentic loop, and this
 * was already true before the submission epic existed — `createClaudeRelabelJudge` below runs
 * `isolatedQuery`, which sets `tools: []` (built-in tools) and `strictMcpConfig: true` (MCP connector tools,
 * which `tools: []` alone leaves offered, hemsida-3qt9); `CLAUDE_MAX_TURNS` only lets the SDK retry
 * structured output. `createApiRelabelJudge` below offers the
 * Messages API model no tool other than the one `relabel` judgement tool. Neither path gives the
 * model a mechanism to read a file, run a shell command or reach the network, so reusing this
 * judge for a submission does not need its own no-tool-use test — `hemsida-nfdp` confirms this by
 * inspection (this comment) rather than adding a redundant one to `structured-judge.test.ts`'s
 * NEW no-agentic-loop assertions, which exist only for the genuinely new factory in
 * `tools/lib/submission/structured-judge.ts`.
 */
import { isolatedQuery } from '../isolated-query.ts';
import type Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { evalLabelSchema, evalStageSchema } from '../../../src/schema/eval.ts';
import { assertCiApiBilling, costUsdFromUsage, priceForModel } from '../api-billing.ts';
import { createClient } from '../claude.ts';
import type { ClaudeJudgeResult } from '../link/judge.ts';
import { JudgeError } from '../link/judge.ts';
import { reviewConfidenceSchema, type ReviewConfidence } from './judge.ts';
import { buildRelabelUserMessage, RETRY_TEMPLATE_VERSION } from './retry-prompt.ts';
import type {
  DroppedRelabelDocument,
  KeptRelabelDocument,
  RelabelCandidate,
  RelabelInput,
  RelabelResult,
  RelabelStage,
} from './types.ts';
import { CLAUDE_MAX_TURNS } from '../score/scorer.ts';
import { MIN_QUOTE_LENGTH } from '../quote-length.ts';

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
  /**
   * Overrides the user message sent to the model instead of rendering one from `input` with
   * `./retry-prompt.ts`'s `buildRelabelUserMessage` (epic hemsida-fngu design S-3: the evidence-
   * submission drafter, `tools/lib/submission/evidence-prompt.ts`, needs its own rendering —
   * `buildRelabelUserMessage` prints a "Head relevance" line and reviewer-objection text that make
   * no sense for a first-time submission). Every EXISTING caller omits this and keeps today's
   * behaviour unchanged.
   */
  userMessage?: string;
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
      message.subtype === 'error_max_turns',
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
      const prompt = input.userMessage ?? buildRelabelUserMessage(input.input);
      for await (const message of isolatedQuery({
        prompt,
        options: {
          model,
          maxTurns: CLAUDE_MAX_TURNS, // room for the SDK to retry structured output (see scorer.ts)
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
        messages: [
          { role: 'user', content: input.userMessage ?? buildRelabelUserMessage(input.input) },
        ],
      });
      return parseApiRelabelJudgement(response, model);
    },
  };
}

/**
 * `kind`-derived stage ceiling, same heuristic `tools/lib/link/judge.ts`'s fake judge uses (a `bet`
 * can be `definitive`, any other riksdag document kind tops out at `preparatory`; `background` only
 * for an empty/unknown kind, which a real candidate never has). Used both by the fake judge below
 * (as its own reported stage) and by `clampStage` as the ceiling to clamp AGAINST when a candidate
 * carries no `headStage` of its own (code review round 3 on this bead: `headStage` is never set by
 * any caller today — see `types.ts`'s `RelabelCandidate.headStage` doc comment — so without this
 * fallback `clampStage` had no real ceiling to enforce; apply-links.ts treats a `bet` staged
 * `definitive` as decided, so a real ceiling matters even before a caller starts passing `headStage`).
 */
function deriveStageCeiling(kind: string): RelabelStage {
  return kind === 'bet' ? 'definitive' : kind ? 'preparatory' : 'background';
}

/** The stage ceiling to clamp against for one candidate: its own `headStage` when the caller gave
 * one, else the `kind`-derived ceiling (`deriveStageCeiling` above). */
function headStageCeiling(candidate: RelabelCandidate): RelabelStage {
  return candidate.headStage ?? deriveStageCeiling(candidate.kind);
}

/**
 * Deterministic offline judge for tests and `fake` smoke runs (design): labels `no_match` every
 * document whose designation appears in a hard objection's designation (objections passed in are
 * always hard findings — see `RelabelObjection`'s doc comment), keeps every other document at its
 * head relevance with the stage carried from head (or a `kind`-derived default), confidence `high`,
 * quote = the first 60 characters of its text (of its longest quotable stretch, when given).
 */
export function createFakeRelabelJudge(charsPerToken = 3): RelabelJudge {
  return {
    kind: 'fake',
    async relabel({ instructions, input, userMessage }) {
      const objectionDesignations = new Set(
        input.objections.map((o) => o.designation).filter((d): d is string => !!d),
      );
      const documents: RelabelDocument[] = input.candidates.map((c) => {
        const stage = headStageCeiling(c);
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
          quote: (c.quotable
            ? c.quotable.reduce((a, b) => (b.length > a.length ? b : a), '')
            : c.documentText
          ).slice(0, 60),
        };
      });
      const chars = instructions.length + (userMessage ?? buildRelabelUserMessage(input)).length;
      return { documents, tokens: Math.ceil(chars / charsPerToken) };
    },
  };
}

/** Agent SDK aliases (`query()`'s own shorthand) mapped to the full id they resolve to today, so
 * `canonicalModelId` can compare an alias against the full id it stands for, not just two raw
 * strings that happen to differ. */
const MODEL_ALIASES: Record<string, string> = {
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
};

/**
 * Aliases the real Agent SDK accepts that resolve to WHATEVER the caller's own CLI/session config
 * currently points at, rather than to one fixed model: `default` (the session's configured default)
 * and `opusplan` (opus while planning, something else while executing). Neither can be compared for
 * independence at all — the id alone does not say which real model it is — so `createRelabelJudge`
 * fails closed on either one as the relabel model (code review round 3 on this bead) instead of
 * guessing it differs from the reviewer model.
 */
const AMBIGUOUS_MODEL_ALIASES = new Set(['default', 'opusplan']);

/**
 * Strips a trailing Agent SDK context-window suffix, e.g. `claude-opus-5-5[1m]` -> `claude-opus-5-5`
 * (code review round 3: `[1m]` on either id must not be read as making it a different model).
 * Trims again afterwards (round 4: the id is trimmed BEFORE this strip everywhere it's called, so a
 * space between the id and the bracket, e.g. `"claude-opus-5-5 [1m]"`, survived the strip and left
 * a trailing space the earlier, single up-front `.trim()` never saw).
 */
function stripContextWindowSuffix(model: string): string {
  return model.replace(/(\s*\[[^[\]]*\])+$/, '').trim();
}

/** The id normalized just enough to check against `AMBIGUOUS_MODEL_ALIASES` and emptiness: lowercased,
 * with invisible format characters (zero-width space and the like) and an `anthropic/` provider
 * prefix removed, trimmed, with every trailing context-window suffix stripped (and the result
 * trimmed again, see `stripContextWindowSuffix`'s comment). Shared by `createRelabelJudge`'s checks on `model` and
 * `reviewerModel` (round 4: round 3 only ran these checks on `model`, not `reviewerModel`, even
 * though a reviewer model string comes from the same free-form `--model` CLI flag as the relabel
 * model in `review-data-pr.ts`). */
function normalizeModelIdForValidation(model: string): string {
  const visible = model
    .replace(/\p{Cf}/gu, '')
    .trim()
    .toLowerCase();
  return stripContextWindowSuffix(visible.replace(/^anthropic\//, ''));
}

/**
 * Canonicalizes a model identifier for the producer/reviewer independence check (design R-2vi):
 * lowercases, trims surrounding whitespace, strips a trailing `[...]` context-window suffix, de-
 * aliases a bare Agent SDK alias ("opus", "sonnet", "haiku") to the full id it resolves to today,
 * and strips a trailing dated-snapshot suffix (`-YYYYMMDD`, e.g. `claude-opus-5-5-20261101` ->
 * `claude-opus-5-5`). Code review round 1 found a plain `===` on the raw strings let a case
 * difference, an alias, incidental whitespace, or a dated snapshot of the reviewer model all pass
 * the check; round 3 found this still missed the `[1m]` context-window suffix. `AMBIGUOUS_MODEL_
 * ALIASES` (`default`/`opusplan`) and an empty string are deliberately NOT handled here — they are
 * rejected outright by `createRelabelJudge` below, fail closed, rather than canonicalized to a
 * guess.
 */
export function canonicalModelId(model: string): string {
  const normalized = normalizeModelIdForValidation(model);
  const dealiased = MODEL_ALIASES[normalized] ?? normalized;
  return dealiased.replace(/-\d{8}$/, '');
}

export function assertNotAmbiguousModelAlias(
  model: string,
  role: 'relabel' | 'reviewer' | 'drafter',
): void {
  if (AMBIGUOUS_MODEL_ALIASES.has(normalizeModelIdForValidation(model))) {
    throw new Error(
      `the ${role} model (${model}) is an alias ("default"/"opusplan") that resolves to whatever ` +
        "the caller's own CLI/session config currently points at, which could silently match the " +
        'other model — pass an explicit model id instead (design hemsida-rbfg R-2vi)',
    );
  }
}

/**
 * Creates the RELABEL judge for `kind`. Refuses when `model` canonicalizes to the same model as
 * `reviewerModel` (design R-2vi, `canonicalModelId` above): independence between the producer and
 * the reviewer is a hard requirement, not a convention, so it is enforced here rather than left to
 * every caller to remember. Also refuses an empty/falsy `model` or `reviewerModel` (an empty string
 * must never silently compare as "equal" to another empty string and pass the check vacuously), and
 * refuses EITHER `model` or `reviewerModel` being one of `AMBIGUOUS_MODEL_ALIASES` (code review
 * round 3 added this for `model`; round 4: `reviewerModel` needed the identical check, since
 * `review-data-pr.ts` takes it as the same kind of free-form `--model` string).
 */
export function createRelabelJudge(
  kind: string,
  model: string,
  reviewerModel: string,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): RelabelJudge {
  if (!model.trim()) throw new Error('the relabel model must not be empty');
  if (!reviewerModel.trim()) throw new Error('the reviewer model must not be empty');
  assertNotAmbiguousModelAlias(model, 'relabel');
  assertNotAmbiguousModelAlias(reviewerModel, 'reviewer');
  if (canonicalModelId(model) === canonicalModelId(reviewerModel)) {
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
  opts: {
    charsPerToken?: number;
    estimatedOutputTokens?: number;
    /** Prices the ACTUAL message that will be sent instead of the default
     * `buildRelabelUserMessage(input)` rendering — for a caller that overrides the user message via
     * `RelabelJudgeInput.userMessage` (e.g. `tools/lib/submission/evidence-draft.ts`'s own
     * rendering), so the pre-send budget estimate matches what is actually billed. */
    userMessage?: string;
  } = {},
): number {
  const charsPerToken = opts.charsPerToken ?? 3;
  const estimatedOutputTokens = opts.estimatedOutputTokens ?? RELABEL_API_MAX_OUTPUT_TOKENS;
  const price = priceForModel(model);
  const userMessageLength = (opts.userMessage ?? buildRelabelUserMessage(input)).length;
  const inputTokens = (systemPrompt.length + userMessageLength) / charsPerToken;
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

/** Exported for `tools/lib/submission/evidence-draft.ts` (epic hemsida-fngu, design S-3): the
 * submission drafter needs to apply this same confidence floor to a `contradicts` label itself
 * (never checked by `verifyAndClamp` below, which reports every `contradicts` label regardless of
 * confidence), without re-deriving the ranking independently. */
export const CONFIDENCE_RANK: Record<ReviewConfidence, number> = { low: 0, medium: 1, high: 2 };

// `MIN_QUOTE_LENGTH` lives in the dependency-free `../quote-length.ts` (so the submission issue
// parser can run in a Cloudflare Worker without pulling in this module's SDK imports); re-exported
// here for the existing importers.
export { MIN_QUOTE_LENGTH };

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Matches ONLY a well-formed Swedish thousands grouping: an initial 1-3 digit group followed by
 * one or more exactly-3-digit groups, each separated by a single space (after `collapseWhitespace`
 * has already folded any non-breaking/extra whitespace down to one plain space), e.g.
 * "1 445 000" -> "1445000". Bounded by digit lookarounds rather than `\b`: a word boundary does
 * NOT exist between a digit and an immediately following letter (both are `\w`), so `\b` at the end
 * silently refused to merge "1 500kr" into "1500kr" (code review round 4) — `(?!\d)`/`(?<![\d,.])`
 * only care whether the group continues into a LARGER number, which is the actual thing this must
 * avoid, regardless of what non-digit character (a letter, nothing, end of string) follows. */
const THOUSANDS_GROUP = /(?<![\d,.])\d{1,3}(?: \d{3})+(?!\d)/g;

/**
 * Strips a thousands-grouping SPACE (never a comma) so a quote matches its source text regardless
 * of exactly how extraction re-spaced a grouped amount. Deliberately narrower than `./context.ts`'s
 * `normalizeDigits` (built for ranking candidate passages, where a false positive is harmless):
 * code review round 1 on this bead found that stripping ANY punctuation between digits — comma
 * included — let two genuinely DIFFERENT numbers compare equal for quote verification ("15
 * miljarder" verified against "1,5 miljarder"; "1000" verified against "1,000"; a quote spanning a
 * year and an unrelated amount, "2023, 15", verified against "202315"). In Swedish notation a comma
 * is unambiguously the DECIMAL separator, never a thousands one, so it is never touched here — only
 * a plain space between well-formed 3-digit groups is, which is unambiguous and therefore safe. This
 * matters concretely because `unit_error` (a misread amount, e.g. off by a factor of 1000) is one of
 * the retryable finding categories: a looser normalizer here would let a retry "verify" the exact
 * numeric misread it exists to catch.
 */
function normalizeThousandsSpacing(s: string): string {
  return s.replace(THOUSANDS_GROUP, (m) => m.replace(/ /g, ''));
}

// Known limitation of `normalizeThousandsSpacing`: a plain space between a 1-3 digit group and a
// following exactly-3-digit group is, by construction, indistinguishable from an unrelated
// chapter/point/paragraph number immediately followed by an unrelated 3-digit amount — "kapitel 5
// 100" (chapter 5, [then] 100 of something) merges into "5100" exactly as a genuine "5 100" would.
// A reliable fix needs a list of the Swedish ordinal/reference words that precede such a number
// ("kapitel", "punkt", "artikel", "§", "nr", ...), which is itself an open-ended, language-specific
// list that would need its own upkeep; flagged here rather than guessed at (code review round 3).

function charAt(s: string, i: number): string | undefined {
  return i >= 0 && i < s.length ? s[i] : undefined;
}

/**
 * Whether the character of `text` at `boundaryIndex` (immediately next to one of the quote's own
 * digits; may be past either end of `text`, which is never a continuation) keeps that digit part of
 * a LARGER number than the quote itself: true immediately for another digit; for a decimal `.`/`,`
 * ONLY when the character one step further in the same `step` direction is ALSO a digit — e.g. the
 * `.` in "...2024.5..." continues (there is a `5` past it), but the `.` at the plain end of a
 * sentence, "...år 2024. Vidare...", or the `,` in an ordinary clause, "...2024, vilket...", does
 * not (nothing but a space, then a letter, on the far side).
 *
 * This two-sided check matters because a period/comma next to a quote's digit is otherwise
 * ambiguous: round 3's version of this check treated ANY `.`/`,` next to the quote's digit as
 * "still the same number", which correctly rejected a quote mid-decimal but ALSO wrongly rejected
 * an ordinary, correct quote that simply ends (or starts) right next to a number at a sentence or
 * clause boundary — exactly the common case in Riksdag prose, where a sentence constantly ends in
 * an amount or a year (code review round 4).
 */
function continuesIntoALargerNumber(text: string, boundaryIndex: number, step: 1 | -1): boolean {
  const boundaryChar = charAt(text, boundaryIndex);
  if (boundaryChar === undefined) return false;
  if (/\d/.test(boundaryChar)) return true;
  if (boundaryChar === '.' || boundaryChar === ',') {
    const further = charAt(text, boundaryIndex + step);
    return further !== undefined && /\d/.test(further);
  }
  return false;
}

/**
 * Whether `quote` is found verbatim in `text` (case-sensitive — a quote with different
 * capitalization than the source fails verification, same as a paraphrase would), after
 * whitespace-collapsing and thousands-space-normalizing both sides (`normalizeThousandsSpacing`
 * above). A quote shorter than `MIN_QUOTE_LENGTH`, measured AFTER whitespace-collapsing (so padding
 * cannot inflate a short quote past the floor), never verifies: a short fragment ("Riksdagen", a
 * single number) can be a verbatim substring of almost any document without actually supporting the
 * label.
 *
 * A quote whose first/last character is a digit must not land in the MIDDLE of a longer number in
 * `text` (code review round 3: a 40+ character quote still passed via plain `includes()` when it
 * was itself a genuine substring of a longer number — "15 miljarder..." inside "...0,15
 * miljarder...", "500 miljoner..." inside "...1 500 miljoner..."; both are real `unit_error`
 * shapes, the exact misread this bead's `MIN_QUOTE_LENGTH`/digit-normalization checks exist to
 * catch). Checked via `continuesIntoALargerNumber` above (round 4: a plain "is the neighbour a
 * digit/comma/period" check also rejected a quote that legitimately ends at an ordinary sentence or
 * clause boundary, since Riksdag prose constantly ends a sentence right after an amount or a year).
 * Every occurrence of the quote in the text is tried, not just the first, in case an earlier
 * occurrence fails the boundary check but a later one does not.
 *
 * Accepted, deliberate edge case: a quote like "15 miljarder" verifying inside a range such as
 * "1–15 miljarder" is allowed — the quoted number IS exactly "15", correctly bounded on both sides
 * (the dash is not a digit/decimal-continuation), so this is a correct match of a real number that
 * happens to be the upper end of a range, not the `unit_error` shape this function guards against.
 */
export function quoteFoundInText(quote: string, text: string): boolean {
  const collapsedQuote = collapseWhitespace(quote);
  if (collapsedQuote.length < MIN_QUOTE_LENGTH) return false;
  const normQuote = normalizeThousandsSpacing(collapsedQuote);
  const normText = normalizeThousandsSpacing(collapseWhitespace(text));
  if (normQuote.length === 0) return false;
  // A quote cut off right at a decimal separator ("... till 15,") is still a number quote: look
  // past one leading/trailing '.'/',' when deciding whether an edge is a digit.
  const lead = /^[.,]/.test(normQuote) ? 1 : 0;
  const trail = /[.,]$/.test(normQuote) ? 1 : 0;
  const startsWithDigit = /\d/.test(normQuote[lead] ?? '');
  const endsWithDigit = /\d/.test(normQuote[normQuote.length - 1 - trail] ?? '');

  let fromIndex = 0;
  for (;;) {
    const idx = normText.indexOf(normQuote, fromIndex);
    if (idx < 0) return false;
    const validStart =
      !startsWithDigit || !continuesIntoALargerNumber(normText, idx + lead - 1, -1);
    const validEnd =
      !endsWithDigit || !continuesIntoALargerNumber(normText, idx + normQuote.length - trail, 1);
    if (validStart && validEnd) return true;
    fromIndex = idx + 1;
  }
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

const STAGE_RANK: Record<RelabelStage, number> = { background: 0, preparatory: 1, definitive: 2 };

/**
 * Clamps the model's reported stage to a ceiling, the same monotone rule `clampRelevance` applies
 * to relevance (design R-2i, code review round 1 on this bead: a reported stage was passed through
 * unclamped, so a head stage of `preparatory` could come out `definitive` — concretely wrong, since
 * `hemsida-rbfg.4`'s apply-links step treats a `bet` staged `definitive` as decided). The ceiling is
 * always a concrete `RelabelStage` (round 3: `headStageCeiling` above resolves it even when the
 * candidate carries no `headStage` of its own, via the `kind`-derived default — so the clamp has
 * real effect today, not only once a future caller starts setting `headStage`).
 */
function clampStage(reported: RelabelStage, ceiling: RelabelStage): RelabelStage {
  return STAGE_RANK[reported] > STAGE_RANK[ceiling] ? ceiling : reported;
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
 * below `minConfidence`, and clamps relevance AND stage so the result can never exceed the head's
 * own claim. `contradicts` is always reported in its own list, regardless of confidence (code
 * review round 1 on this bead: checking confidence before `contradicts` could mislabel a
 * low-confidence contradiction as a generic `dropped` entry — "never hidden", design R-2ii, means
 * a `contradicts` label is reported as such, not folded into a different category).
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
  const duplicates: string[] = [];

  for (const doc of documents) {
    const candidate = byDokId.get(doc.dok_id);
    if (!candidate) {
      ignored.push(doc.dok_id);
      continue;
    }
    if (seen.has(doc.dok_id)) {
      // A duplicate entry for the same dok_id: the first one wins, but the duplicate is still
      // reported (never silently skipped — it is a real model-output problem worth seeing).
      duplicates.push(doc.dok_id);
      continue;
    }
    seen.add(doc.dok_id);

    if (doc.label === 'contradicts') {
      contradicts.push({ dok_id: doc.dok_id, reason: doc.reason_en });
      continue;
    }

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

    const sources = candidate.quotable ?? [candidate.documentText];
    if (!sources.some((s) => quoteFoundInText(doc.quote, s))) {
      quote_failures.push(doc.dok_id);
      // Measured the same way `quoteFoundInText` measures it (after `collapseWhitespace`, round 4):
      // using the raw, un-collapsed length here mislabeled a padded-short quote as "not found"
      // instead of "too short", even though it failed for being too short.
      const collapsedLength = collapseWhitespace(doc.quote).length;
      dropped.push({
        dok_id: doc.dok_id,
        reason:
          collapsedLength < MIN_QUOTE_LENGTH
            ? `the quote is only ${collapsedLength} characters, short of the minimum ${MIN_QUOTE_LENGTH}`
            : 'the quote was not found verbatim in the document text',
      });
      continue;
    }

    kept.push({
      dok_id: doc.dok_id,
      relevance: clampRelevance(doc.label, candidate.headRelevance),
      stage: clampStage(doc.stage, headStageCeiling(candidate)),
      confidence: doc.confidence,
      note_en: doc.reason_en,
    });
  }

  for (const candidate of candidates) {
    if (!seen.has(candidate.dok_id)) {
      dropped.push({ dok_id: candidate.dok_id, reason: 'missing from the relabel output' });
    }
  }

  return { kept, dropped, ignored, quote_failures, contradicts, duplicates };
}
