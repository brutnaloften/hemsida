/**
 * Blind reviewer for a drafted NEW-PROMISE candidate (epic hemsida-fngu, bead hemsida-fngu.7;
 * design doc section 2, "A separate, blind reviewer judges the candidate against docs/data-
 * model.md's rules"; epic S-2, S-3). A fresh candidate has no verdict and no evidence yet, so
 * `../data-review/run.ts`'s `reviewCandidate` (verdict-vs-Riksdag-evidence) would rubber-stamp it —
 * this is a separate, LEANER reviewer built for exactly this shape (design decision recorded on
 * this bead), reusing `./structured-judge.ts`'s factory from the drafter bead rather than a second
 * judge factory.
 *
 * Independence (design, mirrors `../data-review/retry-judge.ts`'s `createRelabelJudge`): refuses to
 * build a real judge when the reviewer model canonicalizes (`canonicalModelId`) to the same model
 * as the drafter — the independence check runs before the `kind` switch, so it also catches a
 * `fake`/`fake` pairing in tests, and it is skipped entirely on a dry run (no judge is ever built).
 *
 * Output shape mirrors `../data-review/judge.ts`'s reviewer: `findings[]` (category + severity
 * `hard`|`minor` + `detail`), `confidence`, and a `decision` always COMPUTED (never asked of the
 * model) via `../data-review/judge.ts`'s `decisionFor` — reused structurally (it only reads
 * `severity`) rather than reimplemented, even though this reviewer's finding categories are a
 * different, promise-review-only enum (`./promise-review-prompt.ts`). Unlike the general reviewer's
 * `finalizeJudgement` (which only downgrades `confidence: 'low'`), this bead's bar is stricter: ANY
 * confidence below `high` makes the file indefensible, not just `low` (design: "Any hard finding or
 * confidence below high -> indefensible").
 */
import { decisionFor, DEFAULT_REVIEW_MODEL, type ReviewDecision } from '../data-review/judge.ts';
import { assertNotAmbiguousModelAlias, canonicalModelId } from '../data-review/retry-judge.ts';
import type { Finding } from '../data-review/types.ts';
import type { Budget } from '../run-budget.ts';
import {
  buildPromiseReviewSystemPrompt,
  buildPromiseReviewUserMessage,
  type NearestPromiseForReview,
  PROMISE_REVIEW_JSON_SCHEMA,
  type PromiseReviewCandidate,
  type PromiseReviewContext,
  type PromiseReviewJudgement,
  promiseReviewJudgementSchema,
  type PromiseReviewSource,
} from './promise-review-prompt.ts';
import { createStructuredJudgeFactory, StructuredJudgeError } from './structured-judge.ts';

export {
  buildPromiseReviewSystemPrompt,
  PROMISE_REVIEW_FINDING_CATEGORIES,
  PROMISE_REVIEW_TEMPLATE_VERSION,
  type PromiseReviewCandidate,
  type PromiseReviewContext,
  type PromiseReviewFinding,
  type PromiseReviewFindingCategory,
  type PromiseReviewJudgement,
  type PromiseReviewSource,
} from './promise-review-prompt.ts';

/** Default model for this reviewer (design): the same model the general data-PR reviewer uses,
 * `DEFAULT_REVIEW_MODEL` (claude-opus-5-5) — different from the drafter's default
 * (`./promise-draft.ts`'s `DEFAULT_PROMISE_DRAFT_MODEL`, claude-sonnet-5-5), for independence. */
export const DEFAULT_PROMISE_REVIEW_MODEL = DEFAULT_REVIEW_MODEL;

/** Max output tokens on the `api` path's Messages API call: a handful of short findings plus a
 * one/two-sentence summary. */
export const PROMISE_REVIEW_API_MAX_OUTPUT_TOKENS = 2048;

// ---- duplicate check (nearest existing promises by lexical overlap) ----

/** One existing promise's fields the duplicate check scores against — just enough to build the
 * lexical bag of words; never anything from a submission. */
export interface DuplicateCandidate {
  id: string;
  title: string;
  description: string;
  keywords?: readonly string[];
}

/** Lowercased Unicode letters/digits only (`\p{L}`/`\p{N}` covers Swedish å/ä/ö), so punctuation and
 * casing never affect the score. */
function tokenize(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words);
}

function bagText(fields: {
  title: string;
  description: string;
  keywords?: readonly string[];
}): string {
  return [fields.title, fields.description, ...(fields.keywords ?? [])].join(' ');
}

/** Deterministic Jaccard token-overlap score in [0, 1]: `|intersection| / |union|` of the two
 * texts' lowercased word sets. `0` when either side has no words at all. No fuzzy-search dependency
 * — uFuzzy is not a `tools/` dependency today (design decision on this bead: "reuse uFuzzy only if
 * already a tools/ dependency, else a simple token-overlap score"). */
export function lexicalOverlapScore(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let intersection = 0;
  for (const t of ta) if (tb.has(t)) intersection++;
  const union = ta.size + tb.size - intersection;
  return intersection / union;
}

/**
 * The top `limit` existing promises by lexical overlap against the candidate's own title +
 * description + keywords (design: "top 10 by a cheap lexical score over title+description+
 * keywords"). Deterministic: ties are broken by `id` (ascending), so the result never depends on
 * input order or on anything non-deterministic.
 */
export function nearestPromises(
  candidate: { title: string; description: string; keywords?: readonly string[] },
  existing: readonly DuplicateCandidate[],
  limit = 10,
): NearestPromiseForReview[] {
  const candidateText = bagText(candidate);
  return existing
    .map((p) => ({
      id: p.id,
      title: p.title,
      description: p.description,
      score: lexicalOverlapScore(candidateText, bagText(p)),
    }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, limit);
}

/**
 * Picks ONLY the 7 documented blind-review fields off a candidate (title, description, type, area,
 * committee, parties, roles — `PromiseReviewContext`'s `candidate`, `./promise-review-prompt.ts`),
 * into a brand-new object, rather than passing the caller's candidate object through by reference
 * or spreading it wholesale. A caller's `candidate` may legitimately carry extra fields it uses for
 * its own bookkeeping (submitter notes, drafter confidence/reasoning, a "from a submission" flag,
 * ...); without this explicit allowlist those fields would travel straight into the judge's context
 * and into the returned `outcome.context`, defeating the blind-reviewer design (epic S-2/S-11).
 */
function pickBlindCandidateFields(candidate: PromiseReviewCandidate): PromiseReviewCandidate {
  return {
    title: candidate.title,
    description: candidate.description,
    type: candidate.type,
    area: candidate.area,
    committee: candidate.committee,
    parties: [...candidate.parties],
    roles: { ...candidate.roles },
  };
}

// ---- decision (always computed, never asked of the model) ----

/**
 * Finalises a raw `PromiseReviewJudgement` into the result the caller acts on. `decisionFor`
 * (`../data-review/judge.ts`) is reused for the hard-finding rule — it reads only `severity`, so the
 * cast is safe even though this reviewer's `category` enum differs from that module's `Finding`
 * type. On top of that, ANY confidence below `high` also makes the result `indefensible` (design:
 * stricter than the general reviewer's own low-confidence-only downgrade — "Any hard finding or
 * confidence below high -> indefensible").
 */
export function finalizePromiseReview(
  judgement: PromiseReviewJudgement,
  nearestPromiseIds?: readonly string[],
): PromiseReviewJudgement & { decision: ReviewDecision } {
  const findings = flagHallucinatedDuplicateFindings(judgement.findings, nearestPromiseIds);
  const hasHardFinding = decisionFor(findings as unknown as Finding[]) === 'indefensible';
  const decision: ReviewDecision =
    hasHardFinding || judgement.confidence !== 'high' ? 'indefensible' : 'defensible';
  return { ...judgement, findings, decision };
}

/**
 * Guards against a hallucinated `duplicate` finding: the model is shown only the top-10 nearest
 * existing promises (`nearestPromises`/`PromiseReviewContext.nearestPromises`), so a `duplicate`
 * finding naming an id that was never shown to it cannot be grounded in anything the reviewer
 * actually saw. When `nearestPromiseIds` is given (the ids the model was actually shown) and a
 * `duplicate` finding's `detail` does not mention any of them, this appends a hard `other` finding
 * flagging that — rather than silently trusting the unverifiable reference — which fails the result
 * closed to `indefensible` via `decisionFor`. `nearestPromiseIds` is optional so existing callers
 * that pass a bare judgement (no context) keep their prior behaviour.
 */
function flagHallucinatedDuplicateFindings(
  findings: PromiseReviewJudgement['findings'],
  nearestPromiseIds?: readonly string[],
): PromiseReviewJudgement['findings'] {
  if (nearestPromiseIds === undefined) return findings;
  const shown = new Set(nearestPromiseIds);
  const hallucinated = findings.filter(
    (f) => f.category === 'duplicate' && ![...shown].some((id) => f.detail.includes(id)),
  );
  if (hallucinated.length === 0) return findings;
  return [
    ...findings,
    {
      category: 'other' as const,
      severity: 'hard' as const,
      detail:
        'the reviewer reported a duplicate against a promise id it was never shown ' +
        `(nearest-promise ids shown: ${[...shown].join(', ') || '(none)'})`,
    },
  ];
}

// ---- independence (reviewer model must differ from the drafter model) ----

/**
 * Refuses when `reviewerModel` canonicalizes (`../data-review/retry-judge.ts`'s `canonicalModelId`,
 * which also de-aliases "opus"/"sonnet"/"haiku" and strips context-window/dated-snapshot suffixes)
 * to the same model as `drafterModel` — same independence invariant `createRelabelJudge` enforces
 * between the relabel and reviewer models (design: "refuse if canonicalModelId(reviewer) ===
 * canonicalModelId(drafter)"). Also refuses an empty/falsy model on either side, and refuses EITHER
 * model being one of the ambiguous Agent SDK aliases ("default"/"opusplan") that can silently
 * resolve to a different underlying model over time, making independence unverifiable — mirrors
 * `createRelabelJudge`'s identical check (`assertNotAmbiguousModelAlias`).
 */
export function assertReviewerIndependentOfDrafter(
  reviewerModel: string,
  drafterModel: string,
): void {
  // `canonicalModelId` strips a trailing `[1m]`-style context-window suffix before this emptiness
  // check, so a model id that is only that suffix (e.g. "[1m]") is treated as empty rather than as
  // a non-empty (but meaningless) id — consistent with how `canonicalModelId` treats it everywhere
  // else in this check.
  if (!reviewerModel.trim() || !canonicalModelId(reviewerModel)) {
    throw new Error('the reviewer model must not be empty');
  }
  if (!drafterModel.trim() || !canonicalModelId(drafterModel)) {
    throw new Error('the drafter model must not be empty');
  }
  assertNotAmbiguousModelAlias(reviewerModel, 'reviewer');
  assertNotAmbiguousModelAlias(drafterModel, 'drafter');
  if (canonicalModelId(reviewerModel) === canonicalModelId(drafterModel)) {
    throw new Error(
      `the reviewer model (${reviewerModel}) must differ from the drafter model (${drafterModel}): ` +
        'blind-review independence requires a different model',
    );
  }
}

// ---- the structured judge for this reviewer ----

const promiseReviewJudgeFactory = createStructuredJudgeFactory<
  PromiseReviewContext,
  PromiseReviewJudgement
>({
  toolName: 'promise_review',
  toolDescription:
    'Report every finding against the candidate promise (empty if none), plus an overall confidence and summary.',
  schema: promiseReviewJudgementSchema,
  jsonSchema: PROMISE_REVIEW_JSON_SCHEMA,
  renderUserMessage: buildPromiseReviewUserMessage,
  maxOutputTokens: PROMISE_REVIEW_API_MAX_OUTPUT_TOKENS,
  // Deterministic offline output for the `fake` kind (tests, --fake CLI mode): a clean pass unless
  // the duplicate check already found a close existing promise (score >= 0.5), in which case it
  // reports that as a hard `duplicate` finding — so a fake run exercises both paths depending on
  // the context it is given, never a single hardcoded answer regardless of input.
  fakeOutput: (context) => {
    const dup = context.nearestPromises.find((p) => p.score >= 0.5);
    if (dup) {
      return {
        findings: [
          { category: 'duplicate', severity: 'hard', detail: `matches existing promise ${dup.id}` },
        ],
        confidence: 'high',
        summary_en: `fake judge: nearest existing promise ${dup.id} scores ${dup.score.toFixed(2)}, treated as a duplicate`,
      };
    }
    return {
      findings: [],
      confidence: 'high',
      summary_en: 'fake judge: no existing promise scored as a likely duplicate, no other findings',
    };
  },
});

/** Builds the judge for `kind`, after checking reviewer/drafter independence (see
 * `assertReviewerIndependentOfDrafter` above) — the check runs before `kind` is even looked at, so
 * it also rejects a same-model `fake`/`fake` pairing in a test. */
export function createPromiseReviewJudge(
  kind: string,
  reviewerModel: string,
  drafterModel: string,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): PromiseReviewJudge {
  assertReviewerIndependentOfDrafter(reviewerModel, drafterModel);
  return promiseReviewJudgeFactory.createJudge(kind, reviewerModel, env, opts);
}

/** The reviewer judge for a run. A dry run never calls it (and never checks independence, since no
 * judge is ever built) — mirrors `../data-review/retry-judge.ts`'s `relabelJudgeFor`. */
export function promiseReviewJudgeFor(
  kind: string,
  reviewerModel: string,
  drafterModel: string,
  dryRun: boolean,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): PromiseReviewJudge {
  if (!dryRun) return createPromiseReviewJudge(kind, reviewerModel, drafterModel, env, opts);
  return {
    kind,
    judge: async () => {
      throw new Error('a dry run must not call the promise review judge');
    },
  };
}

export const createClaudePromiseReviewJudge = promiseReviewJudgeFactory.createClaudeJudge;
export const createApiPromiseReviewJudge = promiseReviewJudgeFactory.createApiJudge;
export const createFakePromiseReviewJudge = promiseReviewJudgeFactory.createFakeJudge;
export const estimatePromiseReviewCostUsd = promiseReviewJudgeFactory.estimateCostUsd;
export type PromiseReviewJudge = ReturnType<typeof createFakePromiseReviewJudge>;

// ---- orchestration ----

export interface ReviewNewPromiseInput {
  /** The drafted record's own fields shown to the reviewer (never the submitter's text or the
   * drafter's confidence/reasoning). */
  candidate: PromiseReviewCandidate;
  /** Extra fields used only for the duplicate-check score, not shown to the model (the model sees
   * `candidate`'s own fields only via `PromiseReviewContext`). */
  candidateKeywords?: readonly string[];
  source: PromiseReviewSource;
  /** 1-based page number `pageText` was located on. */
  page: number;
  pageText: string;
  neighbour?: { label: string; text: string };
  /** Existing promises of the same term, for the duplicate check (`nearestPromises` picks the top
   * 10 by lexical overlap). */
  existingPromises: readonly DuplicateCandidate[];
}

export interface ReviewNewPromiseDeps {
  judge: PromiseReviewJudge;
  systemPrompt: string;
  /** `estimatePromiseReviewCostUsd` bound to the reviewer's model (pre-send estimate, clean abort —
   * design: "Budget via a caller-supplied Budget with a pre-send cost estimate"). */
  estimateCostUsd: (systemPrompt: string, context: PromiseReviewContext) => number;
  budget: Budget;
}

export type ReviewNewPromiseOutcome =
  | {
      kind: 'reviewed';
      judgement: PromiseReviewJudgement & { decision: ReviewDecision };
      context: PromiseReviewContext;
      cost_usd?: number;
    }
  /** Budget exhausted before the reviewer judge was ever called: a clean abort, never attempted —
   * same naming convention as `./promise-draft.ts`'s own `budget_exceeded` outcome. */
  | { kind: 'budget_exceeded'; estimated_usd: number; remaining_usd: number };

/**
 * The full blind-review step: builds the (blind) context, estimates the call's cost against
 * `deps.budget.remaining()` BEFORE sending, and never calls `deps.judge.judge` at all if it would
 * not fit. On a thrown judge error, still records any real billed cost the error carries (contrast
 * hemsida-oc1c) before rethrowing — the caller decides how to handle a failed review, this function
 * never swallows the error into a result kind.
 */
export async function reviewNewPromise(
  input: ReviewNewPromiseInput,
  deps: ReviewNewPromiseDeps,
): Promise<ReviewNewPromiseOutcome> {
  const nearest = nearestPromises(
    { ...input.candidate, keywords: input.candidateKeywords },
    input.existingPromises,
  );
  const context: PromiseReviewContext = {
    candidate: pickBlindCandidateFields(input.candidate),
    source: { title: input.source.title, kind: input.source.kind, date: input.source.date },
    page: input.page,
    pageText: input.pageText,
    neighbour: input.neighbour,
    nearestPromises: nearest,
  };

  const estimate = deps.estimateCostUsd(deps.systemPrompt, context);
  const remaining = deps.budget.remaining();
  if (estimate > remaining) {
    return { kind: 'budget_exceeded', estimated_usd: estimate, remaining_usd: remaining };
  }

  let result;
  try {
    result = await deps.judge.judge({ instructions: deps.systemPrompt, context });
  } catch (err) {
    // Still record the real billed cost even when the call itself failed (contrast hemsida-oc1c).
    const cost_usd = err instanceof StructuredJudgeError ? err.cost_usd : undefined;
    if (cost_usd !== undefined) {
      try {
        deps.budget.record('promise-review', cost_usd);
      } catch {
        // `record` throws if this cost lands too far over what was left (an overspend) — the
        // call was already billed either way, so the real cost is still recorded (hemsida-50gr)
        // via `recordRegardless` instead of letting it silently vanish from `summary().spent_usd`.
        // `err` (the judge failure) is the real error here, not the budget bookkeeping, so it is
        // rethrown unchanged below rather than replaced by a `budget_exceeded` outcome.
        deps.budget.recordRegardless('promise-review', cost_usd);
      }
    }
    throw err;
  }
  if (result.cost_usd !== undefined) {
    try {
      deps.budget.record('promise-review', result.cost_usd);
    } catch {
      // Unlike the catch above, the judge call itself succeeded here: an overspend on recording
      // its real cost is the only failure, so it is recorded regardless (hemsida-50gr) and
      // reported as `budget_exceeded`, the same outcome the pre-send estimate check above returns.
      deps.budget.recordRegardless('promise-review', result.cost_usd);
      return { kind: 'budget_exceeded', estimated_usd: estimate, remaining_usd: remaining };
    }
  }

  return {
    kind: 'reviewed',
    judgement: finalizePromiseReview(
      result.output,
      nearest.map((p) => p.id),
    ),
    context,
    cost_usd: result.cost_usd,
  };
}
