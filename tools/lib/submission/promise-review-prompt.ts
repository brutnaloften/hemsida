/**
 * System/user prompt and output shape for the new-promise BLIND reviewer (epic hemsida-fngu, bead
 * hemsida-fngu.7). The reviewer is a separate, independent check on one drafted new-promise record
 * (`../promise-draft.ts`'s output, hemsida-fngu.6) — NOT a reuse of `../data-review/prompt.ts`'s
 * reviewer, whose checklist and finding categories are all about verdict-vs-Riksdag-evidence; a
 * freshly drafted promise has neither a verdict nor evidence yet, so that reviewer would rubber-stamp
 * it (design decision recorded on this bead).
 *
 * Blindness (epic S-2, S-11): the context below carries only the drafted record's own fields
 * (title/description/type/area/committee/parties/roles), the source's own metadata, the located
 * source passage (wrapped `renderUntrusted`, epic S-2), and the nearest existing promises of the same
 * term for a duplicate check. It never carries the submitter's raw text, the drafter's own
 * confidence/reasoning, or any indication this came from a user submission — the reviewer is told
 * only "a candidate promise extracted from the source", nothing more. Every system prompt also
 * includes `NO_CREDENTIALS_RULE` alongside `UNTRUSTED_DATA_RULE` (epic S-11(d)); this is a
 * structured-output-only call via `./structured-judge.ts`, never a tool-use/agentic loop.
 */
import { z } from 'zod';
import {
  JUDGE_FINDING_SEVERITIES,
  REVIEW_CONFIDENCES,
  reviewConfidenceSchema,
} from '../data-review/judge.ts';
import { NO_CREDENTIALS_RULE, renderUntrusted, UNTRUSTED_DATA_RULE } from './untrusted.ts';

/** Bumped whenever this module's structure changes in a way that could change the model's answer.
 * Not yet used as part of any cache key (no caching in this bead — a lean reviewer runs once per
 * candidate), kept for a later bead that adds one (design decision on this bead). */
export const PROMISE_REVIEW_TEMPLATE_VERSION = 1;

/**
 * Closed set of finding categories, specific to this reviewer (design decision: a NEW enum, not
 * `../data-review/types.ts`'s `FINDING_CATEGORIES`, which is all about verdict-vs-evidence). `other`
 * is a general escape hatch, mirroring `../data-review/types.ts`'s own `other_rule_violation`.
 */
export const PROMISE_REVIEW_FINDING_CATEGORIES = [
  /** The source passage does not actually state a position/commitment by the party. */
  'quote_not_a_commitment',
  /** The candidate's title/description claims more than the passage states. */
  'overreach',
  /** The passage does not show this party making the claim. */
  'wrong_party',
  /** The declared type or area does not fit the passage (hard only when it would change which
   * verdict rule applies, e.g. a mislabelled inquiry/outcome promise; otherwise minor). */
  'wrong_type_or_area',
  /** Substantively the same promise as an existing one (name its id in `detail`). */
  'duplicate',
  /** The passage states more than one distinct, separable commitment that should be split. */
  'compound',
  /** Any other reason the candidate should not be published as drafted. */
  'other',
] as const;
export const promiseReviewFindingCategorySchema = z.enum(PROMISE_REVIEW_FINDING_CATEGORIES);
export type PromiseReviewFindingCategory = z.infer<typeof promiseReviewFindingCategorySchema>;

/** The model reports `hard` (should block publication) or `minor` (worth noting, never blocks) —
 * reusing `../data-review/judge.ts`'s `JUDGE_FINDING_SEVERITIES` rather than retyping the same pair. */
export const promiseReviewFindingSchema = z.strictObject({
  category: promiseReviewFindingCategorySchema,
  severity: z.enum(JUDGE_FINDING_SEVERITIES),
  /** English, one sentence: for `duplicate`, names the existing promise's id. */
  detail: z.string().min(1),
});
export type PromiseReviewFinding = z.infer<typeof promiseReviewFindingSchema>;

const PROMISE_REVIEW_FINDING_JSON_SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: PROMISE_REVIEW_FINDING_CATEGORIES },
    severity: { type: 'string', enum: JUDGE_FINDING_SEVERITIES },
    detail: { type: 'string' },
  },
  required: ['category', 'severity', 'detail'],
  additionalProperties: false,
} as const;

/** What the model reports in one tool call: never `decision` — mirrors `../data-review/judge.ts`'s
 * `fileJudgementSchema`, `decision` is always COMPUTED from `findings`/`confidence` (`./promise-
 * review.ts`'s `finalizePromiseReview`), never taken from the model. */
export const promiseReviewJudgementSchema = z.strictObject({
  findings: z.array(promiseReviewFindingSchema),
  confidence: reviewConfidenceSchema,
  /** English, one or two sentences: what was checked and why this confidence. */
  summary_en: z.string().min(1),
});
export type PromiseReviewJudgement = z.infer<typeof promiseReviewJudgementSchema>;

export const PROMISE_REVIEW_JSON_SCHEMA = {
  type: 'object',
  properties: {
    findings: { type: 'array', items: PROMISE_REVIEW_FINDING_JSON_SCHEMA },
    confidence: { type: 'string', enum: REVIEW_CONFIDENCES },
    summary_en: { type: 'string' },
  },
  required: ['findings', 'confidence', 'summary_en'],
  additionalProperties: false,
} as const;

const REVIEWER_ROLE = `You are an independent reviewer. You are shown a candidate promise extracted from an official source document, along with the party and the exact source passage it was drawn from. You know nothing about how this candidate was produced — judge it purely on whether the source passage, read on its own, actually supports it.

Check for these specific problems, each a defined finding category:
- quote_not_a_commitment: the source passage does not actually state a position or commitment by the party (background text, a value statement, a question, a hypothetical, or someone else's words).
- overreach: the candidate's title or description claims more than the passage itself states.
- wrong_party: the passage does not show THIS party making the claim (e.g. it quotes another party, a journalist, or a third party).
- wrong_type_or_area: the candidate's declared type or policy area does not fit the passage. Use severity "hard" only when the mismatch would change which verdict rule applies (for example, a promise that is really an "inquiry" or "outcome" promise mislabelled as something else); otherwise "minor".
- duplicate: the candidate is substantively the same promise as one of the existing promises listed below (name that existing promise's id in your finding's detail).
- compound: the passage states more than one distinct, separable commitment that should be drafted as more than one promise rather than one.
- other: any other reason the candidate should not be published as drafted.

Report every finding you have (an empty list is a clean pass). Severity "hard" means this specific problem should block publishing the candidate as drafted; "minor" means it is worth noting but should not by itself block it.`;

const OUTPUT_INSTRUCTIONS = `Report:
- findings: every problem found (empty array if none), each with category, severity ("hard" or "minor") and a one-sentence detail in English; for a "duplicate" finding, name the existing promise's id in detail.
- confidence: "high" only if you are certain of your overall judgement from the passage alone; "medium" or "low" for anything less certain, anything that needed interpretation, or anything only loosely connected to the passage.
- summary_en: one or two sentences in English summarising what you checked and why you reached this confidence.

Call the \`promise_review\` tool exactly once with your answer; never reply with plain text.`;

/** The full system prompt: fixed role text, `UNTRUSTED_DATA_RULE` + `NO_CREDENTIALS_RULE` (epic
 * S-2, S-11(d)), then the output instructions. Deliberately self-contained (no file loaded at
 * runtime): the design decision on this bead is a LEAN, new-promise-only reviewer, and the category
 * descriptions above already state the relevant splitting/fidelity rules inline. */
export function buildPromiseReviewSystemPrompt(): string {
  return [REVIEWER_ROLE, UNTRUSTED_DATA_RULE, NO_CREDENTIALS_RULE, OUTPUT_INSTRUCTIONS].join(
    '\n\n---\n\n',
  );
}

/** What the reviewer is told about the candidate — NEVER the submitter's text, the drafter's own
 * confidence/reasoning, or any indication of where the candidate came from (epic S-2/S-11). */
export interface PromiseReviewCandidate {
  title: string;
  description: string;
  type: string;
  area: string;
  committee?: string;
  parties: readonly string[];
  roles: Partial<Record<string, string>>;
}

export interface PromiseReviewSource {
  title: string;
  kind: string;
  date: string;
}

/** One existing promise of the same term shown for the duplicate check (`./promise-review.ts`'s
 * `nearestPromises`), with its deterministic lexical score against the candidate. */
export interface NearestPromiseForReview {
  id: string;
  title: string;
  description: string;
  score: number;
}

export interface PromiseReviewContext {
  candidate: PromiseReviewCandidate;
  source: PromiseReviewSource;
  /** 1-based page number `pageText` was located on. */
  page: number;
  /** The located passage's own page text (the source's clean text), wrapped as untrusted data. */
  pageText: string;
  /** An adjacent page's text, included only when the located passage sits near a page edge. */
  neighbour?: { label: string; text: string };
  /** Up to 10 nearest existing promises of the same term, for the duplicate check — already-trusted
   * repo data, never wrapped as untrusted. */
  nearestPromises: readonly NearestPromiseForReview[];
}

/** The per-call user message. Candidate/source metadata and the nearest-promise list are already-
 * trusted repo data (plain text); only the source's own fetched passage is wrapped `renderUntrusted`
 * (epic S-2) — there is no submitter text anywhere in this module. */
export function buildPromiseReviewUserMessage(context: PromiseReviewContext): string {
  const { candidate, source, page, pageText, neighbour, nearestPromises } = context;
  const roleEntries = Object.entries(candidate.roles).filter(([, role]) => role !== undefined);
  const roles = roleEntries.length
    ? roleEntries.map(([party, role]) => `${party}: ${role}`).join(', ')
    : '(none)';
  const candidateLines = [
    'Candidate promise',
    `Title: ${candidate.title}`,
    `Description: ${candidate.description}`,
    `Type: ${candidate.type}`,
    `Area: ${candidate.area}`,
    candidate.committee ? `Committee: ${candidate.committee}` : undefined,
    `Parties: ${candidate.parties.join(', ')}`,
    `Roles: ${roles}`,
  ].filter((line): line is string => line !== undefined);

  const parts = [
    candidateLines.join('\n'),
    `Source: ${source.title} (kind: ${source.kind}, dated ${source.date})`,
    `Located on page ${page}.`,
    renderUntrusted(`source p.${page}`, pageText),
  ];
  if (neighbour) parts.push(renderUntrusted(`source ${neighbour.label}`, neighbour.text));

  const duplicateLines = nearestPromises.length
    ? nearestPromises
        .map(
          (p) => `- ${p.id} (lexical score ${p.score.toFixed(3)}): ${p.title} — ${p.description}`,
        )
        .join('\n')
    : '(none)';
  parts.push(
    `Nearest existing promises of this term, for the duplicate check (highest lexical overlap first):\n${duplicateLines}`,
  );

  return parts.join('\n\n---\n\n');
}
