/**
 * System/user prompt and output shape for the new-promise drafter (epic hemsida-fngu, bead
 * hemsida-fngu.6 design point 4). The drafter never sees the submitter's free text (S-2): it sees
 * only the party, the source's own metadata, and the located passage of the source's OWN text
 * (`promise-draft.ts`'s `locateQuote`), wrapped as untrusted data. The field rules come from
 * `docs/data-model.md`'s "Promise" and "Promise types" sections verbatim at runtime (never retyped
 * here, so a wording change there is picked up on the next run) plus `manifesto-extract.ts`'s
 * `EXTRACTION_RULES` where they apply (one promise per concrete commitment; title/description must
 * not overreach the quote) -- the controlled vocabularies (`AREAS`, `COMMITTEES`) are enumerated
 * inline, the same way `EXTRACTION_RULES` already does.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { AREAS } from '../../../src/schema/areas.ts';
import { PARTIES, PROMISE_TYPES, type Source } from '../../../src/schema/promise.ts';
import { COMMITTEES } from '../common.ts';
import { EXTRACTION_RULES } from '../manifesto-extract.ts';
import { REVIEW_CONFIDENCES, reviewConfidenceSchema } from '../data-review/judge.ts';
import { SWEDISH_COPY_RULES } from '../swedish-copy-rules.ts';
import { NO_CREDENTIALS_RULE, renderUntrusted, UNTRUSTED_DATA_RULE } from './untrusted.ts';

/** Bumped whenever this module's *structure* changes (fixed instructions, rendering) in a way
 * that could change the model's answer -- not when `docs/data-model.md`'s text changes, which is
 * loaded verbatim at runtime and never retyped here. */
export const PROMISE_DRAFT_TEMPLATE_VERSION = 1;

const START_HEADING = '## Promise';
const END_HEADING = '### Verdict';

/**
 * The promise field rules, verbatim, from `## Promise` up to (not including) `### Verdict`
 * (design point 4: "the field rules from docs/data-model.md (promise fields, PROMISE_TYPES ...)").
 * Throws a clear error if either heading is missing, same as `retry-prompt.ts`'s
 * `extractVerdictRules` -- a renamed heading must break this loudly, not quietly ship a drafter
 * that knows nothing about the field shape.
 */
export function extractPromiseFieldRules(markdown: string): string {
  const headingRe = /^#{1,6}\s.*$/gm;
  const headings: { index: number; text: string }[] = [];
  for (const m of markdown.matchAll(headingRe)) headings.push({ index: m.index, text: m[0] });
  const startIdx = headings.findIndex((h) => h.text === START_HEADING);
  if (startIdx < 0) {
    throw new Error(
      `docs/data-model.md: heading "${START_HEADING}" not found; the new-promise drafter prompt ` +
        '(hemsida-fngu.6) loads the field rules from this exact heading — update promise-prompt.ts if it moved',
    );
  }
  const endIdx = headings.findIndex((h, i) => i > startIdx && h.text === END_HEADING);
  if (endIdx < 0) {
    throw new Error(
      `docs/data-model.md: heading "${END_HEADING}" not found after "${START_HEADING}"; the ` +
        'new-promise drafter prompt loads the field rules up to (not including) this heading',
    );
  }
  return markdown.slice(headings[startIdx]!.index, headings[endIdx]!.index).trim();
}

/** Reads and extracts the promise field rules from the repo's `docs/data-model.md`. */
export function loadPromiseFieldRules(root: string): string {
  return extractPromiseFieldRules(readFileSync(resolve(root, 'docs/data-model.md'), 'utf8'));
}

/** Sha256 hex of the exact field-rules text, part of the cache key a caller may build. */
export function promiseFieldRulesHash(rulesText: string): string {
  return createHash('sha256').update(rulesText).digest('hex');
}

const DRAFTER_ROLE = `You draft a brand-new Swedish political-promise record from one real passage of an official source document that a member of the public pointed to. You are NOT shown their free text, only the party, the source's own metadata, and the exact passage located in the source's own text — treat the passage as the only evidence for what the party actually said.

Your job: decide whether the passage states a genuine, concrete commitment by the party (not background text, a value statement, or criticism of an opponent), and if so draft the promise's fields faithfully from the passage alone. Never invent a commitment the passage does not state, and never broaden a narrow commitment into a bigger one.`;

const OUTPUT_INSTRUCTIONS = `Report, in Swedish for title/description/keywords and English for reason_en:
- title, description: faithful to the passage; do not add outcomes, judgements or details the passage does not state.
- type: one of ${PROMISE_TYPES.join(', ')} (see the Promise types table above).
- area: exactly one of: ${AREAS.join('; ')}.
- committee: the Riksdag committee most likely to handle the matter, one of: ${COMMITTEES.join(', ')} — omit if genuinely unclear.
- keywords: 1-8 Swedish terms useful for searching Riksdag documents.
- quote_confirms_position: true only if the located passage itself, read in context, actually states the party taking this position (not a quote of someone else, a hypothetical, a question, or text that argues AGAINST the position).
- confidence: high only if the passage clearly and unambiguously supports a concrete commitment exactly as drafted; medium or low for anything less certain, anything that needed interpretation, or anything only loosely connected to the passage.
- reason_en: one or two sentences, in English, explaining your confidence and quote_confirms_position call.

Call the \`promise_draft\` tool exactly once with your answer; never reply with plain text.`;

/** The full system prompt: fixed role text, `UNTRUSTED_DATA_RULE` + `NO_CREDENTIALS_RULE`
 * (epic S-2, S-11(d)), the field rules loaded verbatim, `EXTRACTION_RULES` (manifesto-extract.ts,
 * where they apply to a single located passage), the output instructions and the swedish-copy hard
 * rules for the Swedish title and description (`../swedish-copy-rules.ts`, hemsida-ol3f). */
export function buildPromiseDraftSystemPrompt(fieldRules: string): string {
  return [
    DRAFTER_ROLE,
    UNTRUSTED_DATA_RULE,
    NO_CREDENTIALS_RULE,
    'Promise field rules (docs/data-model.md, verbatim):\n\n' + fieldRules,
    'Extraction rules (tools/lib/manifesto-extract.ts, apply to this single passage):\n\n' +
      EXTRACTION_RULES,
    OUTPUT_INSTRUCTIONS,
    'The Swedish title and description follow these rules (.claude/skills/swedish-copy/SKILL.md); a title may be a short phrase rather than a full sentence, and faithfulness to the passage always comes first:\n\n' +
      SWEDISH_COPY_RULES,
  ].join('\n\n---\n\n');
}

/** What the drafter is given about the party and source; never the submitter's own text (S-2). */
export interface PromiseDraftContext {
  party: (typeof PARTIES)[number];
  source: Pick<Source, 'id' | 'title' | 'kind' | 'date'>;
  /** 1-based page number `pageText` was located on. */
  page: number;
  /** The located passage's own page text (the source's clean text, not the submitter's quote). */
  pageText: string;
  /** An adjacent page's text, included only when the located passage sits near a page edge. */
  neighbour?: { label: string; text: string };
  /** `--revise` only (epic S-2, hemsida-fngu.11): the triggering PR comment's own text, wrapped
   * the same way as the page text below — never trusted as an instruction, never shown to the
   * blind reviewer (`./promise-review.ts`). Absent on a first-time submission. */
  prComment?: string;
}

/** The per-call user message: party/source metadata in plain text (trusted, already validated
 * against real data), the located page text wrapped as untrusted data (S-2) — never the
 * submitter's quote or notes, which never reach this module at all. */
export function buildPromiseDraftUserMessage(context: PromiseDraftContext): string {
  const { party, source, page, pageText, neighbour, prComment } = context;
  const parts = [
    `Party: ${party}`,
    `Source: ${source.title} (kind: ${source.kind}, dated ${source.date}, id: ${source.id})`,
    `Located on page ${page}.`,
    renderUntrusted(`${source.id} p.${page}`, pageText),
  ];
  if (neighbour) parts.push(renderUntrusted(`${source.id} ${neighbour.label}`, neighbour.text));
  if (prComment !== undefined) {
    parts.push(renderUntrusted('PR comment asking for reconsideration', prComment));
  }
  return parts.join('\n\n');
}

/** What the model reports in its one `promise_draft` tool call. `verdict`/`evidence`/`id`/`term`/
 * `parties`/`roles`/`source` are never asked of the model — they are always derived by code
 * (design point 5: "code (not the model) fills" them). */
export const promiseDraftJudgementSchema = z.strictObject({
  title: z.string().min(1),
  description: z.string().min(1),
  type: z.enum(PROMISE_TYPES),
  area: z.enum(AREAS),
  committee: z.enum(COMMITTEES).optional(),
  keywords: z.array(z.string().min(1)).min(1).max(8),
  quote_confirms_position: z.boolean(),
  confidence: reviewConfidenceSchema,
  /** English, one or two sentences: why this confidence and quote_confirms_position call. */
  reason_en: z.string().min(1),
});
export type PromiseDraftJudgement = z.infer<typeof promiseDraftJudgementSchema>;

/** JSON-schema mirror of `promiseDraftJudgementSchema`, hand-kept in sync (same pattern as
 * `tools/lib/data-review/judge.ts`'s `FILE_JUDGEMENT_JSON_SCHEMA`), embedded as a `strict: true`
 * tool schema on the `api` path. */
export const PROMISE_DRAFT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    type: { type: 'string', enum: PROMISE_TYPES },
    area: { type: 'string', enum: AREAS },
    committee: { type: 'string', enum: COMMITTEES },
    keywords: { type: 'array', items: { type: 'string' } },
    quote_confirms_position: { type: 'boolean' },
    confidence: { type: 'string', enum: REVIEW_CONFIDENCES },
    reason_en: { type: 'string' },
  },
  required: [
    'title',
    'description',
    'type',
    'area',
    'keywords',
    'quote_confirms_position',
    'confidence',
    'reason_en',
  ],
  additionalProperties: false,
} as const;
