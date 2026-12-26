/**
 * Reusable core for `tools/audit-absence-claims.ts` (hemsida-6vh): pure passage-picking helpers plus
 * a model-backed judge abstraction for checking one absence-claim sentence ("X is not mentioned in
 * the document") against the real document text. `tools/audit-absence-claims.ts` is the CLI that
 * runs this over a whole corpus; `tools/eval-regrounding.ts`'s gaming check (c) (hemsida-gmjq, filed
 * from code review round 1 on PR #354 against hemsida-rbfg.8) is the other caller — it needs a
 * reusable `claim text + document text -> verdict` entry point per sentence per accepted candidate,
 * not a standalone script.
 *
 * `AbsenceAuditJudge` mirrors `./write-reasoning.ts`'s `ReasoningJudge` shape on purpose (two kinds
 * only, `claude`/`fake` — there is no `api` kind here, same reasoning as the rest of the
 * `eval-regrounding.ts`/`eval-data-review.ts` harness: this is a local-subscription-or-offline tool,
 * never billed per token in CI).
 */
import { createHash } from 'node:crypto';
import { isolatedQuery } from './isolated-query.ts';
import { priceForModel } from './api-billing.ts';
import { CLAUDE_MAX_TURNS } from './score/scorer.ts';
import { isRiksdagEvidence, type PromiseRecord } from './schema.ts';
import { absenceSentences } from './write-reasoning.ts';

/**
 * Bump this whenever `STEM_SYSTEM`, `JUDGE_SYSTEM`, `pickPassages` or `renderPassages` below
 * change in a way that could change the judge's output for the same claim and documents.
 * `tools/audit-absence-claims.ts` folds this into its cache key (alongside a hash of the cited
 * documents' own text) instead of the fully rendered prompt, because the prompt embeds passages
 * chosen by a model call (`stems`) that the CLI deliberately does not re-run on a cache hit — so
 * the rendered prompt is not known before the cache lookup. Forgetting to bump this is exactly
 * the stale-cache failure mode this constant exists to make detectable.
 */
export const ABSENCE_AUDIT_TEMPLATE_VERSION = 1;

/**
 * The `tools/audit-absence-claims.ts` cache key: the claim's own identity plus a hash of each cited
 * document's paragraph text and {@link ABSENCE_AUDIT_TEMPLATE_VERSION}, so a text refresh or a
 * prompt change never serves a stale verdict. Changing what goes in here discards the cache.
 */
export function absenceAuditCacheKey(input: {
  model: string;
  title: string;
  description: string;
  sentence: string;
  docs: readonly { dok_id: string; paragraphs: readonly string[] }[];
}): string {
  const docFingerprints = input.docs.map((d) => ({
    dok_id: d.dok_id,
    textHash: createHash('sha256').update(d.paragraphs.join('\n')).digest('hex'),
  }));
  return createHash('sha256')
    .update(
      JSON.stringify([
        ABSENCE_AUDIT_TEMPLATE_VERSION,
        input.model,
        input.title,
        input.description,
        input.sentence,
        docFingerprints,
      ]),
    )
    .digest('hex');
}

export interface Passage {
  designation: string;
  text: string;
  score: number;
}

/** Any negation; see `noteSentences`. */
const NEGATION = /(?<!\p{L})(?:ingen|inget|inga|inte|ej|saknar|saknas|varken)(?!\p{L})/iu;

/**
 * The sentences of an `sfs` evidence note to audit (hemsida-h6wq). A note says what the law does and
 * what it lacks, in far freer wording than the reasoning rules allow, so every negated sentence is
 * taken and the model decides. Unlike `absenceSentences` this only selects audit candidates and
 * rejects nothing. A full stop followed by a lower-case word ("t.ex. lyxbilar") ends no sentence.
 */
export function noteSentences(note: string): string[] {
  return note.split(/(?<=[.!?])\s+(?!\p{Ll})/u).filter((s) => NEGATION.test(s));
}

/** One sentence to audit, with where it came from and the documents it is checked against. */
export interface CorpusClaim extends AbsenceClaim {
  id: string;
  verdict: string;
  source: 'reasoning' | 'sfs-note';
  docs: { designation: string; kind: string; dok_id: string }[];
}

/**
 * The claims of one promise: the absence claims of an AI verdict's reasoning and, with `sfsNotes`,
 * the negated sentences of its `sfs` evidence notes (shown on the promise page). Both are checked
 * against the linked documents other than the laws themselves.
 */
export function promiseClaims(
  promise: PromiseRecord,
  opts: { sfsNotes?: boolean } = {},
): CorpusClaim[] {
  const riksdag = promise.evidence.filter(isRiksdagEvidence);
  const base = {
    id: promise.id,
    verdict: promise.verdict.value,
    title: promise.title,
    description: promise.description,
    docs: riksdag
      .filter((e) => e.kind !== 'sfs')
      .map((e) => ({ designation: e.designation, kind: e.kind, dok_id: e.dok_id })),
  };
  const claims: CorpusClaim[] =
    promise.verdict.assessedBy === 'ai'
      ? absenceSentences(promise.verdict.reasoning).map((sentence) => ({
          ...base,
          source: 'reasoning',
          sentence,
        }))
      : [];
  if (!opts.sfsNotes) return claims;
  const seen = new Set<string>();
  for (const e of riksdag) {
    if (e.kind !== 'sfs' || !e.note) continue;
    for (const sentence of noteSentences(e.note)) {
      if (seen.has(sentence)) continue;
      seen.add(sentence);
      claims.push({ ...base, source: 'sfs-note', sentence });
    }
  }
  return claims;
}

/** Search stems from the model: lower-cased, trimmed, at least three characters. */
export function cleanStems(stems: readonly string[]): string[] {
  return stems.map((s) => s.toLowerCase().trim()).filter((s) => s.length >= 3);
}

/**
 * The best passages across the documents: a paragraph scores one point per distinct stem it
 * contains; each document contributes at most `perDoc` paragraphs and the result has at most `total`.
 */
export function pickPassages(
  docs: readonly { designation: string; paragraphs: readonly string[] }[],
  stems: readonly string[],
  perDoc = 5,
  total = 12,
): Passage[] {
  const picked: Passage[] = [];
  for (const d of docs) {
    const hits: Passage[] = [];
    for (const text of d.paragraphs) {
      const l = text.toLowerCase();
      const score = stems.filter((s) => l.includes(s)).length;
      if (score > 0) hits.push({ designation: d.designation, text, score });
    }
    hits.sort((a, b) => b.score - a.score);
    picked.push(...hits.slice(0, perDoc));
  }
  return picked.sort((a, b) => b.score - a.score).slice(0, total);
}

/** Renders the passages the way both callers' prompts expect them. */
export function renderPassages(passages: readonly Passage[]): string {
  return passages.length
    ? passages.map((h, n) => `[${n + 1}] ${h.designation}: ${h.text.slice(0, 900)}`).join('\n\n')
    : '(inga passager i de angivna dokumenten innehåller söksträngarna)';
}

export const ABSENCE_AUDIT_VERDICTS = ['false', 'true', 'borderline'] as const;
export type AbsenceAuditVerdict = (typeof ABSENCE_AUDIT_VERDICTS)[number];

export interface AbsenceAuditJudgement {
  verdict: AbsenceAuditVerdict;
  /** Short verbatim quote from the deciding passage; empty for `true`. */
  quote: string;
  /** Designation of the deciding document; empty for `true`. */
  doc: string;
  /** One English sentence explaining the verdict. */
  why: string;
}

/**
 * One claim to check: a promise's title/description plus the sentence from its verdict reasoning
 * that claims something is absent from the cited documents.
 */
export interface AbsenceClaim {
  title: string;
  description: string;
  sentence: string;
}

export interface AbsenceAuditJudge {
  kind: string;
  /** Picks 4-10 Swedish search stems for the claim's topic. */
  stems(claim: AbsenceClaim): Promise<string[]>;
  /** Decides whether the claim holds, given the best-matching passages (already rendered). */
  judge(claim: AbsenceClaim, passagesText: string): Promise<AbsenceAuditJudgement>;
}

const STEM_SYSTEM = `Du får ett löfte och en mening ur en motivering som påstår att något "nämns inte" i löftets dokument. Ange 4 till 10 korta svenska söksträngar (små bokstäver, ordstammar utan ändelser, till exempel "ungdomsfängel", "maxtid", "sluten ungdomsvård", "små modulära") som skulle träffa en passage som behandlar just det som påstås saknas. Inkludera böjningsformer och synonymer som stammar. Svara som JSON.`;
const STEM_SCHEMA = {
  type: 'object',
  properties: { stems: { type: 'array', items: { type: 'string' } } },
  required: ['stems'],
  additionalProperties: false,
};
const JUDGE_SYSTEM = `Du granskar ett påstående om vad som saknas i ett antal riksdagsdokument. Du får ett löfte, en mening som påstår att något "nämns inte" / "saknas" / "framgår inte" i dokumenten, och de passager ur dokumentens fulltext som bäst matchar ämnet. Avgör:
- "false": minst en passage behandlar i sak det som påstås saknas (förslag, bedömning, beslut eller uppdrag om just det). Då är påståendet falskt.
- "true": passagerna visar inget i sak om det som påstås saknas (bara slumpträffar eller allmänna omnämnanden).
- "borderline": ämnet berörs men bara i förbigående, eller bara delvis, eller det är oklart om det motsvarar det som påstås saknas.
Sök i passagerna efter just det som meningen säger saknas. Läs noga, citera den passage som avgör. Svara som JSON med verdict, quote (kort ordagrant citat från passagen, tomt vid "true"), doc (beteckning, tomt vid "true") och why (en mening på engelska).`;
const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['false', 'true', 'borderline'] },
    quote: { type: 'string' },
    doc: { type: 'string' },
    why: { type: 'string' },
  },
  required: ['verdict', 'quote', 'doc', 'why'],
  additionalProperties: false,
};

async function askClaude<T>(
  model: string,
  system: string,
  prompt: string,
  schema: Record<string, unknown>,
): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    for await (const message of isolatedQuery({
      prompt,
      options: {
        model,
        maxTurns: CLAUDE_MAX_TURNS, // room for the SDK to retry structured output (see scorer.ts)
        thinking: { type: 'disabled' },
        systemPrompt: system,
        outputFormat: { type: 'json_schema', schema },
      },
    })) {
      if (message.type !== 'result') continue;
      if (message.subtype === 'success' && !message.is_error && message.structured_output)
        return message.structured_output as T;
      break;
    }
  }
  throw new Error('claude: no structured output');
}

/** Agent SDK on the local Claude Code login (a subscription), never billed per token. The original,
 * only path `tools/audit-absence-claims.ts` has ever used. */
export function createClaudeAbsenceAuditJudge(model: string): AbsenceAuditJudge {
  return {
    kind: 'claude',
    async stems(claim) {
      const { stems } = await askClaude<{ stems: string[] }>(
        model,
        STEM_SYSTEM,
        `Löfte: ${claim.title}\n${claim.description}\n\nMening: ${claim.sentence}`,
        STEM_SCHEMA,
      );
      return stems;
    },
    async judge(claim, passagesText) {
      const prompt = `Löfte: ${claim.title}\n${claim.description}\n\nPåstående: ${claim.sentence}\n\nPassager:\n${passagesText}`;
      return askClaude<AbsenceAuditJudgement>(model, JUDGE_SYSTEM, prompt, JUDGE_SCHEMA);
    },
  };
}

/**
 * Deterministic offline stub for `--judge fake` (tests, CI smoke runs): no network, no
 * credentials, no cost. Stems are just the claim sentence's own words (lower-cased, >= 4
 * characters, deduplicated) -- enough to exercise `pickPassages` without a model call. The
 * judgement defaults to confirming the absence claim (`verdict: 'true'`) unless the sentence
 * itself carries the sentinel `FAKE_ABSENCE_AUDIT_FALSE`, in which case it reports the claim false
 * (the document does discuss the topic) so a test can deterministically drive either outcome.
 */
export function createFakeAbsenceAuditJudge(): AbsenceAuditJudge {
  return {
    kind: 'fake',
    async stems(claim) {
      return [...new Set(claim.sentence.toLowerCase().match(/[a-zåäö]{4,}/g) ?? [])];
    },
    async judge(claim, passagesText) {
      if (claim.sentence.includes('FAKE_ABSENCE_AUDIT_FALSE')) {
        return {
          verdict: 'false',
          quote: 'fake judge: offline stub quote',
          doc: 'fake-doc',
          why: 'fake judge: sentinel forces a false verdict',
        };
      }
      return {
        verdict: 'true',
        quote: '',
        doc: '',
        why: `fake judge: offline stub, no real audit performed (passages: ${passagesText.length} chars)`,
      };
    },
  };
}

/**
 * `claude` (default): the local subscription login; refuses to run with ANTHROPIC_API_KEY/
 * ANTHROPIC_AUTH_TOKEN set, same gate as every other `claude`-kind judge in this project. `fake`:
 * the offline stub above. There is no `api` kind (see module comment).
 */
export function createAbsenceAuditJudge(
  kind: string,
  model: string,
  env: Record<string, string | undefined> = process.env,
): AbsenceAuditJudge {
  if (kind === 'claude') {
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
      throw new Error(
        'ANTHROPIC_API_KEY/ANTHROPIC_AUTH_TOKEN is set; unset it to use the subscription login',
      );
    }
    return createClaudeAbsenceAuditJudge(model);
  }
  if (kind === 'fake') return createFakeAbsenceAuditJudge();
  throw new Error(
    `absence-audit: unknown judge kind '${kind}' (must be 'claude' or 'fake'; there is no 'api' kind)`,
  );
}

/**
 * Flat, deliberately generous cost estimate for one `auditAbsenceClaim` call (two short model
 * turns): same shape as `./write-reasoning.ts`'s `estimateReasoningCostUsd` -- real per-token
 * pricing when the model is in the price table, a flat $3/$15-per-MTok fallback otherwise. The
 * `claude`-kind judge has no real per-token invoice at all, so this estimate also stands in for
 * actual spend when a caller tracks it against a budget (same pattern as the rest of this
 * project's `claude`-kind judges).
 */
export function estimateAbsenceAuditCostUsd(model: string, claim: AbsenceClaim): number {
  let inputPerMTok = 3;
  let outputPerMTok = 15;
  try {
    const price = priceForModel(model);
    inputPerMTok = price.inputPerMTok;
    outputPerMTok = price.outputPerMTok;
  } catch {
    // Unpriced model on the claude path: keep the flat fallback above.
  }
  const promptChars = claim.title.length + claim.description.length + claim.sentence.length;
  // Two turns (stems, then judge); the judge turn also carries up to ~12 passages of ~900 chars.
  return (
    1.5 *
    ((promptChars / 3) * (inputPerMTok / 1e6) +
      ((promptChars + 12 * 900) / 3) * (inputPerMTok / 1e6) +
      2 * 300 * (outputPerMTok / 1e6))
  );
}

export interface AbsenceAuditOutcome {
  sentence: string;
  stems: string[];
  judgement: AbsenceAuditJudgement;
}

/**
 * The reusable `claim + document text -> verdict` entry point (hemsida-gmjq): picks search stems
 * for the claim's topic, finds the best-matching passages across `docs`, and asks the judge to
 * decide. Both `tools/audit-absence-claims.ts` (the CLI, over a whole corpus, with its own
 * per-claim cache) and `tools/eval-regrounding.ts` (gaming check (c), per accepted candidate's
 * leftover absence-claim sentences) call this directly rather than each re-implementing the
 * stems -> passages -> judgement pipeline.
 */
export async function auditAbsenceClaim(
  judge: AbsenceAuditJudge,
  claim: AbsenceClaim,
  docs: readonly { designation: string; paragraphs: readonly string[] }[],
): Promise<AbsenceAuditOutcome> {
  const rawStems = await judge.stems(claim);
  const stems = cleanStems(rawStems);
  const passages = pickPassages(docs, stems);
  const judgement = await judge.judge(claim, renderPassages(passages));
  return { sentence: claim.sentence, stems, judgement };
}
