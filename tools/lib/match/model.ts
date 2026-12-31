/**
 * The two model steps of the cross-year matching (hemsida-gx7d.4): a Haiku screen over a block of one
 * party's promises, and a Sonnet confirmation of the pairs it kept. Every answer is cached by its full
 * input, with the tokens it used, so a run resumes and its total usage can be read back from the cache.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { isolatedQuery } from '../isolated-query.ts';
import { writeJsonAtomic } from '../json.ts';
import { JudgeError } from '../link/judge.ts';
import { CLAUDE_MAX_TURNS } from '../score/scorer.ts';
import type { Block, ManifestoPromise } from './candidates.ts';
import { RELATIONS, type ConfirmedPair } from './threads.ts';

export const promiseLine = (ref: string, p: ManifestoPromise): string => {
  const d = p.description.length > 220 ? `${p.description.slice(0, 220)}…` : p.description;
  return `${ref} (${p.year}) ${p.title} | ${d}`;
};

export const SCREEN_INSTRUCTIONS = `You compare election promises from one Swedish party's manifestos of different years.
You get a list of EARLIER promises (E...) and a list of LATER promises (L...), in Swedish.
For every L, report every E that may be the same commitment: the party again asks for the same concrete change (same reform, same ban, same money for the same purpose, same target), possibly reworded, narrower, broader, or with a different figure or year. An earlier promise from another year than the other matches counts too: list all of them.
Do not report pairs that only share a topic (two different measures on schools).
This is a screen before a careful check: when in doubt, include the pair.
Go through the L one by one. Answer with the pairs only.`;

export const CONFIRM_INSTRUCTIONS = `You check pairs of election promises from one Swedish party's manifestos of different years. In each pair, EARLIER and LATER are in Swedish.
For each pair give "relation":
- same: the same concrete commitment, only worded differently.
- variant: the same measure with a changed figure, level, date or scope, so that a reader would agree the party promised this before.
- opposite: the same question, but the party now asks for the reverse.
- different: anything else, including two different measures on the same topic, or a broad goal against one specific measure that is only one way of reaching it.
Be strict: choose same or variant only if it would be fair to write on the later promise "the party promised this before".
"maybe_delivered": true if the EARLIER promise may have been carried out although no bill or law was needed or recorded (a government decision, an instruction to an agency, an appointment, spending that rose anyway, a target that was reached), or if you know it was carried out; false otherwise, and false when relation is opposite or different.
"note": at most 20 words of English saying why.`;

const screenAnswerSchema = z.object({
  pairs: z.array(z.object({ later: z.string(), earlier: z.string() })),
});
const confirmAnswerSchema = z.object({
  results: z.array(
    z.object({
      n: z.number(),
      relation: z.enum(RELATIONS),
      maybe_delivered: z.boolean(),
      note: z.string(),
    }),
  ),
});

const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const str = { type: 'string' };
export const SCREEN_JSON_SCHEMA = obj({
  pairs: { type: 'array', items: obj({ later: str, earlier: str }) },
});
export const CONFIRM_JSON_SCHEMA = obj({
  results: {
    type: 'array',
    items: obj({
      n: { type: 'number' },
      relation: { type: 'string', enum: RELATIONS },
      maybe_delivered: { type: 'boolean' },
      note: str,
    }),
  },
});

export interface Request {
  model: string;
  instructions: string;
  prompt: string;
  schema: Record<string, unknown>;
}
export interface Answer {
  output: unknown;
  tokens: number;
  cost_usd: number;
}
export type Ask = (request: Request) => Promise<Answer>;

export function claudeAsk(env: Record<string, string | undefined> = process.env): Ask {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
    throw new Error(
      'ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is set; matching runs on the local subscription login only. Unset it.',
    );
  }
  return async ({ model, instructions, prompt, schema }) => {
    for await (const message of isolatedQuery({
      prompt,
      options: {
        model,
        maxTurns: CLAUDE_MAX_TURNS,
        thinking: { type: 'disabled' },
        systemPrompt: instructions,
        outputFormat: { type: 'json_schema', schema },
      },
    })) {
      if (message.type !== 'result') continue;
      if (message.subtype !== 'success' || message.is_error) {
        const detail =
          'result' in message
            ? message.result
            : 'errors' in message
              ? message.errors.join('; ')
              : '';
        throw new JudgeError(
          `claude: ${message.subtype}: ${detail}`,
          'api_error_status' in message ? message.api_error_status : undefined,
          message.subtype === 'error_max_turns',
        );
      }
      const usage = Object.values(message.modelUsage);
      return {
        output: message.structured_output,
        tokens: usage.reduce(
          (s, u) =>
            s +
            u.inputTokens +
            u.outputTokens +
            u.cacheReadInputTokens +
            u.cacheCreationInputTokens,
          0,
        ),
        cost_usd: usage.reduce((s, u) => s + u.costUSD, 0),
      };
    }
    throw new Error('claude: query() ended without a result message');
  };
}

export const requestKey = (r: Request): string =>
  createHash('sha256')
    .update(JSON.stringify([r.model, r.instructions, r.prompt, r.schema]))
    .digest('hex');

export interface Usage {
  calls: number;
  tokens: number;
  cost_usd: number;
}
const entrySchema = z.object({
  model: z.string(),
  output: z.unknown(),
  tokens: z.number(),
  cost_usd: z.number(),
});

/** Everything ever spent into this cache, per model. */
export function cacheUsage(dir: string): Record<string, Usage> {
  const out: Record<string, Usage> = {};
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const e = entrySchema.parse(JSON.parse(readFileSync(resolve(dir, f), 'utf8')));
    const u = (out[e.model] ??= { calls: 0, tokens: 0, cost_usd: 0 });
    u.calls += 1;
    u.tokens += e.tokens;
    u.cost_usd += e.cost_usd;
  }
  return out;
}

export interface RunOptions {
  cacheDir: string;
  ask: Ask;
  concurrency?: number;
  /** Optional caps on everything spent into the cache; none by default. */
  maxTokens?: number;
  maxCostUsd?: number;
  log?: (line: string) => void;
}

/**
 * Answers the requests, from the cache where possible. A failed request (rate limit, turns, an answer
 * that does not fit) is skipped and reported; a re-run retries it. Three failures in a row stop the run.
 */
export async function runRequests<T>(
  requests: Request[],
  parse: (output: unknown) => T,
  opts: RunOptions,
): Promise<{ answers: Array<T | undefined>; skipped: number }> {
  mkdirSync(opts.cacheDir, { recursive: true });
  const before = Object.values(cacheUsage(opts.cacheDir));
  let tokens = before.reduce((s, u) => s + u.tokens, 0);
  let cost = before.reduce((s, u) => s + u.cost_usd, 0);
  const answers: Array<T | undefined> = requests.map(() => undefined);
  let next = 0;
  let done = 0;
  let skipped = 0;
  let failures = 0;
  let stop: string | undefined;
  const worker = async () => {
    while (next < requests.length && !stop) {
      const i = next++;
      const r = requests[i]!;
      const path = resolve(opts.cacheDir, `${requestKey(r)}.json`);
      try {
        if (existsSync(path)) {
          answers[i] = parse(entrySchema.parse(JSON.parse(readFileSync(path, 'utf8'))).output);
        } else {
          if (tokens >= (opts.maxTokens ?? Infinity) || cost >= (opts.maxCostUsd ?? Infinity)) {
            stop = `cap reached after ${tokens} tokens ($${cost.toFixed(2)})`;
            break;
          }
          const a = await opts.ask(r);
          tokens += a.tokens;
          cost += a.cost_usd;
          const parsed = parse(a.output); // a bad answer is not cached
          writeJsonAtomic(path, { model: r.model, ...a });
          answers[i] = parsed;
          failures = 0;
        }
      } catch (err) {
        skipped++;
        opts.log?.(`request ${i} skipped: ${err instanceof Error ? err.message : String(err)}`);
        if (++failures >= 3) stop = 'three failures in a row';
      }
      if (++done % 25 === 0 || done === requests.length) {
        opts.log?.(`${done}/${requests.length} requests, ${tokens} tokens in the cache so far`);
      }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker));
  if (stop) throw new Error(`matching stopped: ${stop}`);
  return { answers, skipped };
}

export function screenRequest(block: Block, model: string): Request {
  const prompt = [
    `Party: ${block.party}. Area of the later promises: ${block.area}.`,
    'EARLIER',
    ...block.earlier.map((p, i) => promiseLine(`E${i + 1}`, p)),
    'LATER',
    ...block.later.map((p, i) => promiseLine(`L${i + 1}`, p)),
  ].join('\n');
  return { model, instructions: SCREEN_INSTRUCTIONS, prompt, schema: SCREEN_JSON_SCHEMA };
}

export type PairIds = { earlier: string; later: string };

/** Refs back to ids; refs that name nothing in the block are dropped. */
export function parseScreen(block: Block, output: unknown): PairIds[] {
  const ref = (s: string, letter: string, list: ManifestoPromise[]) => {
    const m = new RegExp(`^${letter}(\\d+)`).exec(s.trim());
    return m ? list[Number(m[1]) - 1]?.id : undefined;
  };
  return screenAnswerSchema.parse(output).pairs.flatMap((p) => {
    const later = ref(p.later, 'L', block.later);
    const earlier = ref(p.earlier, 'E', block.earlier);
    return later && earlier ? [{ earlier, later }] : [];
  });
}

export function confirmRequest(
  pairs: PairIds[],
  promises: Map<string, ManifestoPromise>,
  model: string,
): Request {
  const prompt = pairs
    .map((p, i) => {
      const [e, l] = [promises.get(p.earlier)!, promises.get(p.later)!];
      return `Pair ${i + 1} (party ${e.party})\n${promiseLine('EARLIER', e)}\n${promiseLine('LATER', l)}`;
    })
    .join('\n\n');
  return { model, instructions: CONFIRM_INSTRUCTIONS, prompt, schema: CONFIRM_JSON_SCHEMA };
}

/** Every pair must be answered once. */
export function parseConfirm(pairs: PairIds[], output: unknown): ConfirmedPair[] {
  const results = new Map(confirmAnswerSchema.parse(output).results.map((r) => [r.n, r]));
  return pairs.map((p, i) => {
    const r = results.get(i + 1);
    if (!r) throw new Error(`no answer for pair ${i + 1} of ${pairs.length}`);
    return {
      ...p,
      relation: r.relation,
      maybe_delivered: r.maybe_delivered,
      note: r.note,
    };
  });
}
