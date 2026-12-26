/**
 * The stricter second judge for contrary-decision candidates (hemsida-fu6g): one request per target
 * promise, showing every candidate decision with its text, the committee points and party votes,
 * and the reservations and special statements with their parties. It answers per decision whether
 * it is the promise party's explicit contrary act, and writes the Swedish verdict reasoning.
 *
 * `acceptJudgement` is the deterministic gate in front of any write: a `broken` answer is kept only
 * when a decision is labelled `contrary_act` at high confidence, its quote is verbatim in the
 * document, the decision came after the promise was made, the act is one the schema accepts (a law
 * on a promise with a government or support party, or a betänkande point the promise's party voted
 * on), and the reasoning cites that decision. Anything else is reported and leaves the promise as it
 * was. The data-PR review then checks every `broken` it lets through (docs/riksdag-linking.md,
 * "Contrary decisions and broken promises").
 */
import { createHash } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { PromiseRecord } from '../schema.ts';
import { assertCiApiBilling, costUsdFromUsage, priceForModel } from '../api-billing.ts';
import { createClient } from '../claude.ts';
import { isolatedQuery } from '../isolated-query.ts';
import { SWEDISH_COPY_RULES } from '../swedish-copy-rules.ts';
import type { DecisionMaterial, DecisionPoint } from './material.ts';
import { quoteInText } from './material.ts';

export const CONTRARY_TEMPLATE_VERSION = 'contrary-v2';
export const DEFAULT_CONTRARY_MODEL = 'claude-opus-5-5';
export const CONTRARY_MAX_OUTPUT_TOKENS = 2048;

export const CONTRARY_LABELS = ['contrary_act', 'works_against', 'not_against'] as const;

export const contraryJudgementSchema = z.strictObject({
  decisions: z.array(
    z.strictObject({
      dok_id: z.string(),
      label: z.enum(CONTRARY_LABELS),
      confidence: z.enum(['high', 'medium', 'low']),
      /** Verbatim from the document text; '' for not_against. */
      quote: z.string(),
      /** The committee point the party's vote is on, '' for a law or when none applies. */
      vote_punkt: z.string(),
      /** For a betänkande, the vote that makes up the act ("yes" for the committee's proposal); '' for a law. */
      party_vote: z.enum(['yes', 'no', '']),
      party_act_en: z.string(),
    }),
  ),
  broken: z.boolean(),
  /** Swedish verdict reasoning; '' when broken is false. */
  reasoning_sv: z.string(),
  reason_en: z.string(),
});
export type ContraryJudgement = z.infer<typeof contraryJudgementSchema>;

export const CONTRARY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['decisions', 'broken', 'reasoning_sv', 'reason_en'],
  properties: {
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'dok_id',
          'label',
          'confidence',
          'quote',
          'vote_punkt',
          'party_vote',
          'party_act_en',
        ],
        properties: {
          dok_id: { type: 'string' },
          label: { type: 'string', enum: [...CONTRARY_LABELS] },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          quote: { type: 'string' },
          vote_punkt: { type: 'string' },
          party_vote: { type: 'string', enum: ['yes', 'no', ''] },
          party_act_en: { type: 'string' },
        },
      },
    },
    broken: { type: 'boolean' },
    reasoning_sv: { type: 'string' },
    reason_en: { type: 'string' },
  },
} as const;

export const CONTRARY_INSTRUCTIONS = `You check whether a Swedish party broke an election promise through a Riksdag decision. You are the strict second judge: an earlier step only found that these decisions are on the same topic as the promise, often because they were linked to the same party's other promise. Most candidates are NOT broken promises. Say broken only when the evidence shows it.

A promise is broken only by an explicit contrary act of the promise's own party, judged from the document text shown:
- the party voted for a decision that does the opposite of the promise, or against a decision that is the promise (see the committee points and the recorded party votes: "yes" means for the committee's proposal), or
- for a party in government or support, a law adopted during its term that does the opposite of the promise (the government's own act).
Government acts never break a promise of a party in opposition: there only that party's own vote counts.
These are NOT a contrary act: a betänkande that only rejects motions about the topic; a decision that delivers less than the promise, or only part of it; a decision the party voted against or reserved itself against when the promise asked it to stop that decision; a decision taken before the promise was made (see "Löftet gavs"); a decision that is merely not the promise; a government or support party's yes to its own budget frame or appropriations (budget betänkanden such as FiU1 or the xU1 betänkanden), unless the point itself decides the opposite measure: funding that is lower than promised is never a contrary act. When a promise has several parties, it is broken only if every one of them made the contrary act. A party's explanation for its choice (for instance that a constitutional amendment can only be adopted or rejected as a whole, or that it was part of a coalition deal) does not undo the act: it belongs in the reasoning, never in the verdict.

For every decision, give:
- label: "contrary_act" (the party's explicit act against the promise), "works_against" (the decision goes against the promise, but it is not the party's own act as defined above) or "not_against";
- confidence: "high" only when the text leaves no doubt;
- quote: a verbatim passage (40-400 characters, copied character for character from the text shown for that decision) that shows the decision goes against the promise; it is checked automatically, so a paraphrase fails; "" for not_against;
- vote_punkt: for a betänkande, the number of the committee point whose recorded vote is the party's act; "" for a law;
- party_vote: for a betänkande, the vote that is the act: "yes" (for the committee's proposal) or "no" (against it); "" for a law;
- party_act_en: one English sentence on what the party did (its vote, reservation or special statement).

Set broken to true only when at least one decision is a contrary_act at high confidence. Then write reasoning_sv: 2-4 sentences in Swedish for an ordinary reader. The first sentence must stand on its own: name the party and say what it did and how that goes against the promise, without referring back to anything ("Detta", "Det", "Beslutet" are not a subject the reader knows). Cite the decision with its designation exactly as given (e.g. "Bet. 2026/27:KU9", "SFS 2026:1894"). If the party gave an explanation in a reservation or special statement, say so briefly in its own words. The date given for a law (sfs) is the day it comes into force ("utfärdad" is the day it was issued): if it is after today's date ("Dagens datum"), write that it comes into force on that day, not that it has. Cite only the decisions shown here. Do not speculate beyond the text. When broken is false, reasoning_sv is "".

${SWEDISH_COPY_RULES}

Always call the \`contrary\` tool with your answer; never reply with plain text.`;

const ROLE_SV: Record<string, string> = {
  government: 'regeringsparti',
  support: 'stödparti',
  opposition: 'opposition',
};

function renderVotes(p: DecisionPoint): string {
  if (!p.votes || Object.keys(p.votes).length === 0) return 'ingen röstning registrerad';
  return Object.entries(p.votes)
    .map(([party, v]) => `${party}: ${v}`)
    .join(', ');
}

/** The user message for one target. */
export function buildContraryPrompt(
  promise: Pick<PromiseRecord, 'id' | 'title' | 'description' | 'parties' | 'roles' | 'source'>,
  materials: readonly DecisionMaterial[],
  madeOn: string | undefined,
  today: string,
): string {
  const parties = promise.parties
    .map((p) => `${p} (${ROLE_SV[promise.roles[p] ?? ''] ?? 'roll okänd'})`)
    .join(', ');
  const head = [
    `Löfte (${promise.id}): ${promise.title}`,
    promise.description,
    promise.source.quote ? `Citat ur källan: "${promise.source.quote}"` : '',
    `Parti: ${parties}`,
    `Löftet gavs: ${madeOn ?? 'okänt'}`,
    `Dagens datum: ${today}`,
  ]
    .filter(Boolean)
    .join('\n');
  const docs = materials.map((m, i) => {
    const e = m.entry;
    const date =
      e.kind === 'sfs' ? `ikraftträdande ${e.date}, utfärdad ${m.issued ?? 'okänt'}` : e.date;
    const lines = [
      `### Beslut ${i + 1}: ${e.designation} (dok_id ${e.dok_id}, ${e.kind}, ${date})`,
      `Rubrik: ${e.title}`,
      `Kopplat till löftet/löftena: ${m.sourceIds.join(', ')}`,
    ];
    if (m.points.length > 0) {
      lines.push('Utskottets förslag och partiernas röster:');
      for (const p of m.points) {
        lines.push(
          `- Punkt ${p.punkt} (${p.rubrik}): ${p.forslag.slice(0, 600)} Röster${p.kind === 'reasoning' ? ' (motivfrågan)' : ''}: ${renderVotes(p)}`,
        );
      }
    }
    if (m.dissents.length > 0) {
      lines.push('Reservationer och särskilda yttranden:');
      for (const d of m.dissents) {
        lines.push(
          `- ${d.kind === 'reservation' ? 'Reservation' : 'Särskilt yttrande'} ${d.heading} [${d.parties.join(', ')}]: ${d.text}`,
        );
      }
    }
    lines.push('Text:', m.excerpt || '(ingen text)');
    return lines.join('\n');
  });
  return `${head}\n\n${docs.join('\n\n')}`;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function contraryKey(kind: string, model: string, prompt: string): string {
  return sha256(
    JSON.stringify({
      judge_kind: kind,
      model,
      template_version: CONTRARY_TEMPLATE_VERSION,
      instructions_sha256: sha256(CONTRARY_INSTRUCTIONS),
      prompt_sha256: sha256(prompt),
    }),
  );
}

/** Pre-send cost guess for the budget guard: Opus input plus the worst-case output, x1.5. */
export function estimateContraryCostUsd(prompt: string, model = DEFAULT_CONTRARY_MODEL): number {
  const price = model === 'fake' ? priceForModel(DEFAULT_CONTRARY_MODEL) : priceForModel(model);
  const input = (prompt.length + CONTRARY_INSTRUCTIONS.length) / 3;
  return (
    1.5 * ((input * price.inputPerMTok + CONTRARY_MAX_OUTPUT_TOKENS * price.outputPerMTok) / 1e6)
  );
}

/** A paid answer that could not be used; `cost_usd` is what it cost, so the run still records it. */
export class ContraryJudgeError extends Error {
  readonly cost_usd: number;
  constructor(message: string, cost_usd: number) {
    super(message);
    this.name = 'ContraryJudgeError';
    this.cost_usd = cost_usd;
  }
}

export interface ContraryJudgeResult {
  judgement: ContraryJudgement;
  cost_usd: number;
}
export interface ContraryJudge {
  kind: 'api' | 'claude' | 'fake';
  model: string;
  judge(prompt: string): Promise<ContraryJudgeResult>;
}

export function parseApiContrary(
  message: {
    content: Array<{ type: string; name?: string; input?: unknown }>;
    usage: Parameters<typeof costUsdFromUsage>[1];
  },
  model: string,
): ContraryJudgeResult {
  // The cost first: a paid answer that fails to parse is still spent.
  const cost_usd = costUsdFromUsage(model, message.usage);
  const block = message.content.find((b) => b.type === 'tool_use' && b.name === 'contrary');
  if (!block)
    throw new ContraryJudgeError('api: the model did not call the `contrary` tool', cost_usd);
  const parsed = contraryJudgementSchema.safeParse(block.input);
  if (!parsed.success) {
    throw new ContraryJudgeError(
      `api: invalid contrary judgement: ${parsed.error.message}`,
      cost_usd,
    );
  }
  return { judgement: parsed.data, cost_usd };
}

export function createApiContraryJudge(model: string, client?: Anthropic): ContraryJudge {
  return {
    kind: 'api',
    model,
    async judge(prompt) {
      const response = await (client ??= createClient()).messages.create({
        model,
        max_tokens: CONTRARY_MAX_OUTPUT_TOKENS,
        system: CONTRARY_INSTRUCTIONS,
        tools: [
          {
            name: 'contrary',
            description: 'Record the contrary-decision judgement for this promise.',
            input_schema: CONTRARY_JSON_SCHEMA as unknown as Anthropic.Tool.InputSchema,
            strict: true,
          },
        ],
        tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: prompt }],
      });
      return parseApiContrary(response, model);
    },
  };
}

/** Agent SDK on the local Claude Code login (a subscription), for local runs; not used by CI. */
export function createClaudeContraryJudge(model: string): ContraryJudge {
  return {
    kind: 'claude',
    model,
    async judge(prompt) {
      for await (const message of isolatedQuery({
        prompt,
        options: {
          model,
          maxTurns: 3,
          thinking: { type: 'disabled' },
          systemPrompt: CONTRARY_INSTRUCTIONS.replace(
            /\n\nAlways call the `contrary` tool[^\n]*$/,
            '',
          ),
          outputFormat: { type: 'json_schema', schema: CONTRARY_JSON_SCHEMA },
        },
      })) {
        if (message.type !== 'result') continue;
        const m = message as unknown as {
          subtype: string;
          is_error?: boolean;
          result?: string;
          structured_output?: unknown;
          total_cost_usd?: number;
        };
        const cost = m.total_cost_usd ?? 0;
        if (m.subtype !== 'success' || m.is_error) {
          throw new ContraryJudgeError(`claude: ${m.subtype}: ${m.result ?? 'no detail'}`, cost);
        }
        const parsed = contraryJudgementSchema.safeParse(m.structured_output);
        if (!parsed.success) {
          throw new ContraryJudgeError(
            `claude: invalid contrary judgement: ${parsed.error.message}`,
            cost,
          );
        }
        return { judgement: parsed.data, cost_usd: m.total_cost_usd ?? 0 };
      }
      throw new Error('claude: query() ended without a result message');
    },
  };
}

/**
 * Deterministic offline judge for tests and `--fake` smoke runs. It reads its own prompt: a decision
 * is a high-confidence `contrary_act` only when the promise title asks to undo something ("Riv upp",
 * "Stoppa", "Avskaffa", "Slopa") and the decision's text shows a word of the title; the quote is the
 * start of that text's first passage, so the verbatim check passes. Everything else is `not_against`.
 */
export function createFakeContraryJudge(): ContraryJudge {
  return {
    kind: 'fake',
    model: 'fake',
    async judge(prompt) {
      const title = /^Löfte \([^)]*\): (.*)$/m.exec(prompt)?.[1] ?? '';
      const party = /^Parti: (\S+)/m.exec(prompt)?.[1] ?? '';
      const undo = /^(Riv upp|Stoppa|Avskaffa|Slopa)\b/i.test(title);
      const words = (title.toLocaleLowerCase('sv').match(/\p{L}{6,}/gu) ?? []).slice(1);
      const decisions: ContraryJudgement['decisions'] = [];
      let reasoning = '';
      for (const block of prompt.split(/^### Beslut \d+: /m).slice(1)) {
        const designation = /^(.*?) \(dok_id/.exec(block)?.[1] ?? '';
        const dokId = /dok_id (\S+?),/.exec(block)?.[1] ?? '';
        const text = block.split('\nText:\n')[1]?.trim() ?? '';
        const hit = undo && words.some((w) => text.toLocaleLowerCase('sv').includes(w));
        const point = /^- Punkt (\S+) /m.exec(block)?.[1] ?? '';
        const isLaw = dokId.startsWith('sfs-');
        const vote = new RegExp(`Röster: [^\\n]*\\b${party}: (yes|no)\\b`).exec(block)?.[1];
        decisions.push({
          dok_id: dokId,
          label: hit ? 'contrary_act' : 'not_against',
          confidence: hit ? 'high' : 'low',
          quote: hit ? (text.split('\n')[0] ?? '').replace(/^\[[^\]]*\] /, '').slice(0, 80) : '',
          vote_punkt: hit && isLaw ? '' : point,
          party_vote: isLaw ? '' : vote === 'no' ? 'no' : 'yes',
          party_act_en: 'fake judge',
        });
        if (hit && !reasoning) {
          reasoning = `${party} stod bakom ${designation}, som enligt beslutets text går emot löftet. Det är en bedömning från en testdomare.`;
        }
      }
      return {
        judgement: {
          decisions,
          broken: reasoning !== '',
          reasoning_sv: reasoning,
          reason_en: 'fake judge',
        },
        cost_usd: 0,
      };
    },
  };
}

export function createContraryJudge(
  kind: string,
  model: string,
  opts: { ciApiBilling?: boolean; env?: Record<string, string | undefined> } = {},
): ContraryJudge {
  if (kind === 'fake') return createFakeContraryJudge();
  if (kind === 'claude') {
    const env = opts.env ?? process.env;
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
      throw new Error(
        'ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is set; the claude judge runs through the local subscription login, so unset it',
      );
    }
    return createClaudeContraryJudge(model);
  }
  if (kind === 'api') {
    assertCiApiBilling({ flag: opts.ciApiBilling ?? false, env: opts.env ?? process.env });
    priceForModel(model);
    return createApiContraryJudge(model);
  }
  throw new Error(`unknown contrary judge kind: ${kind} (api, claude or fake)`);
}

// ---- the deterministic gate ----

export interface AcceptedAct {
  material: DecisionMaterial;
  /** Set for a betänkande: the point whose vote is the act. */
  point?: DecisionPoint;
  quote: string;
  partyAct: string;
}

export type Acceptance =
  | { accepted: true; acts: AcceptedAct[]; against: AcceptedAct[]; reasoning: string }
  | { accepted: false; why: string[] };

/** Openers that lean on something before them; the first sentence must stand on its own. */
const LEANING_OPENER =
  /^(Detta|Det här|Dessa|Denna|Därför|Men|Dock|Också|Även|Samtidigt|Beslutet)\b/;

/** Every party of the promise is in government or support: a law is then each one's own act. */
const allGoverning = (p: Pick<PromiseRecord, 'parties' | 'roles'>) =>
  p.parties.length > 0 &&
  p.parties.every((x) => {
    const r = p.roles[x as keyof typeof p.roles];
    return r === 'government' || r === 'support';
  });

/** The point numbers a reservation heading names ("punkt 3", "punkterna 2 och 4", "punkt 5–7"). */
function headingPoints(heading: string): string[] | undefined {
  const m = /punkt(?:erna)?\s+(\d+(?:\s*(?:,|och|[–-])\s*\d+)*)/i.exec(heading);
  if (!m) return undefined;
  const out: string[] = [];
  for (const part of m[1]!.split(/\s*(?:,|och)\s*/)) {
    const range = /^(\d+)\s*[–-]\s*(\d+)$/.exec(part);
    if (range) {
      for (let n = Number(range[1]); n <= Number(range[2]) && n - Number(range[1]) < 100; n++)
        out.push(String(n));
    } else out.push(part.trim());
  }
  return out;
}

/**
 * Whether the party is on a reservation against this point: one whose heading names the point, or
 * names no point at all (then it may be on any point, so it counts). A special statement does not.
 */
function reservesOn(m: DecisionMaterial, party: string, punkt: string): boolean {
  return m.dissents.some(
    (d) =>
      d.kind === 'reservation' &&
      d.parties.includes(party) &&
      (headingPoints(d.heading)?.includes(punkt) ?? true),
  );
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The designation as a whole token ("Bet. 2024/25:JuU1" does not match "JuU10"). */
const cites = (text: string, designation: string) =>
  new RegExp(`${escapeRe(designation)}(?![\\p{L}\\p{N}])`, 'u').test(text);

export function acceptJudgement(
  promise: Pick<PromiseRecord, 'parties' | 'roles'>,
  materials: readonly DecisionMaterial[],
  judgement: ContraryJudgement,
  madeOn: string | undefined,
): Acceptance {
  const why: string[] = [];
  const acts: AcceptedAct[] = [];
  const against: AcceptedAct[] = [];
  for (const d of judgement.decisions) {
    if (d.label === 'not_against') continue;
    const m = materials.find((x) => x.entry.dok_id === d.dok_id);
    if (!m) {
      why.push(`${d.dok_id}: not one of the candidate decisions`);
      continue;
    }
    const tag = m.entry.designation;
    if (!quoteInText(d.quote, m.fullText)) {
      why.push(`${tag}: quote not found verbatim in the document text`);
      continue;
    }
    // The decision date: a law's issue date (its entry `date` is when it comes into force), a
    // betänkande's own date. Without either date the check fails closed.
    const decided = m.entry.kind === 'sfs' ? m.issued : m.entry.date;
    if (madeOn === undefined) {
      why.push(`${tag}: the date the promise was made is unknown`);
      continue;
    }
    if (decided === undefined) {
      why.push(`${tag}: no issue date ("Utfärdad den …") in the law text`);
      continue;
    }
    if (decided < madeOn) {
      why.push(`${tag}: decided ${decided}, before the promise was made (${madeOn})`);
      continue;
    }
    const item: AcceptedAct = { material: m, quote: d.quote, partyAct: d.party_act_en };
    if (d.label === 'works_against') {
      if (d.confidence !== 'low') against.push(item);
      continue;
    }
    if (d.confidence !== 'high') {
      // Not enough for the verdict, but it still works against the promise ("Motverkar").
      if (d.confidence === 'medium') against.push(item);
      else why.push(`${tag}: contrary_act at low confidence`);
      continue;
    }
    if (m.entry.kind === 'sfs') {
      // A law is the government's act: it breaks a joint promise only when every party of it is
      // in government or support, never one with an opposition party.
      if (!allGoverning(promise)) {
        why.push(
          `${tag}: a law breaks a promise only when every promise party governs or supports`,
        );
        continue;
      }
      acts.push(item);
      continue;
    }
    const point = m.points.find((p) => p.punkt === d.vote_punkt);
    if (!point || point.kind !== 'decision') {
      why.push(`${tag}: no recorded decision vote on point "${d.vote_punkt}"`);
      continue;
    }
    if (d.party_vote !== 'yes' && d.party_vote !== 'no') {
      why.push(`${tag}: the judge named no vote (yes/no) that makes up the act`);
      continue;
    }
    // Every party of the promise must have cast that very vote: a joint promise is broken only by
    // all of them, and one party without a recorded vote means no verdict.
    const off = promise.parties.filter(
      (x) => point.votes?.[x as keyof NonNullable<typeof point.votes>] !== d.party_vote,
    );
    if (off.length > 0) {
      why.push(
        `${tag}: ${off.join('/')} did not vote ${d.party_vote} on point ${point.punkt} (${off
          .map(
            (x) => `${x}: ${point.votes?.[x as keyof NonNullable<typeof point.votes>] ?? 'none'}`,
          )
          .join(', ')})`,
      );
      continue;
    }
    // A yes for a point the party reserved itself against is not a clear act of its own.
    const reserving =
      d.party_vote === 'yes' ? promise.parties.filter((x) => reservesOn(m, x, point.punkt)) : [];
    if (reserving.length > 0) {
      why.push(`${tag}: ${reserving.join('/')} reserved against point ${point.punkt}`);
      continue;
    }
    acts.push({ ...item, point });
  }
  if (!judgement.broken) return { accepted: false, why: ['judge: not broken', ...why] };
  if (acts.length === 0)
    return { accepted: false, why: ['no contrary act passed the checks', ...why] };
  const reasoning = judgement.reasoning_sv.trim();
  if (!acts.some((a) => cites(reasoning, a.material.entry.designation))) {
    return { accepted: false, why: ['reasoning cites no accepted contrary act', ...why] };
  }
  const written = new Set([...acts, ...against].map((a) => a.material.entry.dok_id));
  const unwritten = materials.filter(
    (m) => !written.has(m.entry.dok_id) && cites(reasoning, m.entry.designation),
  );
  if (unwritten.length > 0) {
    return {
      accepted: false,
      why: [
        `reasoning cites ${unwritten.map((m) => m.entry.designation).join(', ')}, which did not pass the checks`,
        ...why,
      ],
    };
  }
  if (reasoning.length < 80 || reasoning.length > 900) {
    return {
      accepted: false,
      why: [`reasoning length ${reasoning.length} outside 80-900`, ...why],
    };
  }
  if (LEANING_OPENER.test(reasoning)) {
    return { accepted: false, why: ['the first sentence does not stand on its own', ...why] };
  }
  return { accepted: true, acts, against, reasoning };
}
