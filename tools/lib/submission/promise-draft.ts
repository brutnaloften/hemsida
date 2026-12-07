/**
 * Drafting step for a NEW-PROMISE submission (epic hemsida-fngu, bead hemsida-fngu.6): party +
 * existing source + pasted quote -> deterministic quote location -> a drafted promise record
 * (`verdict: unassessed`, `evidence: []`). No git, no review, no CLI here — `tools/process-
 * submission.ts` (hemsida-fngu.8) orchestrates parsing, source resolution (hemsida-fngu.4) and
 * this drafting step, then hands the drafted record to the blind reviewer (hemsida-fngu.7).
 *
 * Design point 1 (locate): `locateQuote` is deterministic, no model call. It requires
 * `quoteMatchKind` (manifesto-extract.ts, the same matcher existing manifesto promises were
 * validated with) to report `'exact'` OR `'loose'` (hyphen/space-insensitive only, `looseMatchSpan`)
 * AND the collapsed quote to clear `MIN_QUOTE_LENGTH` (retry-judge.ts). The loose fallback exists
 * for the same reason it exists in the candidate-quote validator (docs/manifesto-extraction.md,
 * "Loose quote fallback"): PDF text extraction can turn a real hyphen split by a line break into a
 * visible `"word- word"` artifact (whitespace is already collapsed by the time this runs, so the
 * stricter soft-hyphen handling below never fires for it) — a visitor who copy-pastes the correctly
 * spelled word verbatim would otherwise be rejected as a mismatch for an artifact that is the
 * page's fault, not theirs (hemsida-wylq). The STORED quote is always a substring sliced from the
 * source's own (normalised) page text, not the submitter's pasted text (design: "use the SOURCE's
 * text, not the submitter's") — on a loose-only match this means the stored quote keeps WHATEVER
 * artifact the page's own text has (e.g. the "word- word" split); unlike the candidate pipeline,
 * nothing here rewrites it to the clean spelling, because doing that generically is unsafe (a
 * blind "join letter-hyphen-space-letter" rule would also corrupt genuine Swedish suspended
 * compounds like "hälso- och sjukvård"). A loose-only match is reported via `LocateQuoteMatch.loose`
 * so a caller can flag it for extra scrutiny.
 *
 * Design point 2 (pre-checks, S-9): no model call for a quote that already backs an existing
 * promise in the term, or that was already reviewed and rejected (see `REJECTED_NEW_PROMISE_SENTINEL`
 * below for how that reuses the shared `rejected-candidates.json` file), or for a party not among
 * the source's own parties.
 *
 * Secret isolation (epic S-11, see this bead's notes): the drafter's system prompt includes both
 * `UNTRUSTED_DATA_RULE` and `NO_CREDENTIALS_RULE` (`promise-prompt.ts`'s
 * `buildPromiseDraftSystemPrompt`), and the model call itself (`structured-judge.ts`) is
 * structured-output-only, never a tool-use/agentic loop.
 */
import { createHash } from 'node:crypto';
import type { RejectedCandidate } from '../../../src/schema/rejected.ts';
import { AREAS } from '../../../src/schema/areas.ts';
import {
  PARTIES,
  type PromiseRecord,
  promiseSchema,
  type Source,
  type Verdict,
} from '../../../src/schema/promise.ts';
import { slugify } from '../common.ts';
import {
  idPrefix,
  looseKey,
  looseMatchSpan,
  normalizeText,
  quoteMatchKind,
  rolesFor,
} from '../manifesto-extract.ts';
import { DEFAULT_RELABEL_MODEL, MIN_QUOTE_LENGTH } from '../data-review/retry-judge.ts';
import type { Budget } from '../run-budget.ts';
import {
  buildPromiseDraftSystemPrompt,
  buildPromiseDraftUserMessage,
  PROMISE_DRAFT_JSON_SCHEMA,
  type PromiseDraftContext,
  type PromiseDraftJudgement,
  promiseDraftJudgementSchema,
} from './promise-prompt.ts';
import { createStructuredJudgeFactory, StructuredJudgeError } from './structured-judge.ts';

export { buildPromiseDraftSystemPrompt, loadPromiseFieldRules } from './promise-prompt.ts';

/** Default model for the drafter (design point 6): the same model that writes evidence/reasoning
 * elsewhere in the pipeline, `DEFAULT_RELABEL_MODEL` (claude-sonnet-5-5). */
export const DEFAULT_PROMISE_DRAFT_MODEL = DEFAULT_RELABEL_MODEL;

/** Max output tokens on the `api` path's Messages API call: a handful of short string fields. */
export const PROMISE_DRAFT_API_MAX_OUTPUT_TOKENS = 2048;

type Party = (typeof PARTIES)[number];

// ---- locateQuote ----

/** A page offset within `EDGE_THRESHOLD` normalised characters of either end of its page text
 * triggers including the adjacent page's text alongside it, so the drafter is never shown a quote
 * with no surrounding context just because it sits at a page break. */
const EDGE_THRESHOLD = 150;

export interface LocateQuoteMatch {
  /** 1-based page number. */
  page: number;
  /** The source's own clean substring (sliced from `normalizeText(pageText)`), never the
   * submitter's pasted text verbatim. */
  quote: string;
  nearStart: boolean;
  nearEnd: boolean;
  /** True when this page only matched via the loose (hyphen/space-insensitive) fallback, not the
   * primary exact check — see this file's top comment, "Design point 1". Exact matches (even on
   * other pages) are always preferred; this is only ever true when no page matched exactly.
   * Currently informational only: no caller branches on it. (The duplicate/rejected-quote checks
   * below don't need it either — they compare on `looseKey` regardless of how `quote` was
   * located, which already covers the loose-match case this field would flag.) A future caller
   * wanting extra scrutiny specifically on a loose-only match can still read it here. */
  loose: boolean;
}

export type LocateQuoteResult =
  | { ok: true; match: LocateQuoteMatch; otherPages: readonly number[] }
  | { ok: false; reasonEn: string; reasonSv: string };

/**
 * Locates `quote` verbatim (design point 1) in `pages` (1-based page texts). Requires the
 * whitespace-collapsed quote to be at least `MIN_QUOTE_LENGTH` characters — a short fragment never
 * locates, on any page. Tries every page for an `'exact'` `quoteMatchKind` match first; only if
 * NO page matches exactly does it fall back to a `'loose'` match (hyphen/space-insensitive only,
 * via `looseMatchSpan`) on any page, so an exact match anywhere always wins over a loose one. When
 * more than one page matches (within whichever tier was used), the first page wins and the rest
 * are reported in `otherPages` so the caller can flag the ambiguity rather than hide it.
 */
export function locateQuote(pages: readonly string[], quote: string): LocateQuoteResult {
  const collapsedLength = normalizeText(quote).length;
  if (collapsedLength < MIN_QUOTE_LENGTH) {
    return {
      ok: false,
      reasonEn: `the quote is only ${collapsedLength} characters, short of the minimum ${MIN_QUOTE_LENGTH}`,
      reasonSv: `Citatet är bara ${collapsedLength} tecken, kortare än minimilängden ${MIN_QUOTE_LENGTH} tecken.`,
    };
  }
  const exactMatches: LocateQuoteMatch[] = [];
  for (let i = 0; i < pages.length; i++) {
    const page = i + 1;
    const pageText = pages[i]!;
    if (quoteMatchKind(pageText, quote) !== 'exact') continue;
    for (const mode of ['join', 'hyphen'] as const) {
      const normPage = normalizeText(pageText, mode);
      const normQuote = normalizeText(quote, mode);
      const idx = normPage.indexOf(normQuote);
      if (idx >= 0) {
        exactMatches.push({
          page,
          quote: normPage.slice(idx, idx + normQuote.length),
          nearStart: idx < EDGE_THRESHOLD,
          nearEnd: idx + normQuote.length > normPage.length - EDGE_THRESHOLD,
          loose: false,
        });
        break;
      }
    }
  }
  if (exactMatches.length > 0) {
    const [first, ...rest] = exactMatches;
    return { ok: true, match: first!, otherPages: rest.map((m) => m.page) };
  }

  const looseMatches: LocateQuoteMatch[] = [];
  for (let i = 0; i < pages.length; i++) {
    const page = i + 1;
    const pageText = pages[i]!;
    for (const mode of ['join', 'hyphen'] as const) {
      const normPage = normalizeText(pageText, mode);
      const span = looseMatchSpan(pageText, quote, mode);
      if (span) {
        looseMatches.push({
          page,
          quote: normPage.slice(span.start, span.end),
          nearStart: span.start < EDGE_THRESHOLD,
          nearEnd: span.end > normPage.length - EDGE_THRESHOLD,
          loose: true,
        });
        break;
      }
    }
  }
  if (looseMatches.length > 0) {
    const [first, ...rest] = looseMatches;
    return { ok: true, match: first!, otherPages: rest.map((m) => m.page) };
  }

  return {
    ok: false,
    reasonEn: 'the quote was not found verbatim in the source text',
    reasonSv: 'Citatet hittades inte ordagrant i källan.',
  };
}

// ---- pre-checks (S-9) ----

/** Compares a quote against every existing promise's `source.quote` in the (caller-filtered-to-
 * term) list, using `looseKey` (hyphen/space-insensitive) rather than plain `normalizeText`.
 * Returns the matching promise's id, or undefined.
 *
 * `looseKey`, not `normalizeText`, on purpose: `locateQuote`'s loose fallback can return the
 * PAGE's own unhealed line-wrap artifact (e.g. "studie- medelsavskrivning") for a quote whose
 * already-stored form (from an earlier, healed submission or a hand-written entry) is the clean
 * spelling ("studiemedelsavskrivning") — or vice versa. Those two strings differ under
 * `normalizeText` but collapse to the same `looseKey`, so comparing on `looseKey` still catches
 * the duplicate (hemsida-wylq); comparing on `normalizeText` alone would let a resubmission of an
 * already-published quote slip past this check and reach the paid model calls.
 *
 * Known limitation: this (and `findRejectedQuote` below, via `rejectedQuoteKey`'s hash of the
 * same `looseKey` string) still requires the collapsed quote to match in full. A quote that is a
 * slightly longer or shorter selection of the same passage -- one extra sentence, a dropped
 * leading word -- collapses to a different string and so slips past both checks, even though it
 * is substantively the same already-known-or-rejected passage. Not fixed here; whichever bead
 * first writes sentinel rows for rejected quotes in earnest should document this convention/
 * limitation in `docs/data-model.md`. */
export function findDuplicateSourceQuote(
  existingPromises: readonly { id: string; source: { quote?: string } }[],
  quote: string,
): string | undefined {
  const key = looseKey(quote);
  return existingPromises.find((p) => p.source.quote && looseKey(p.source.quote) === key)?.id;
}

/**
 * Sentinel `promise_id` for a NEW-promise quote rejection recorded in the shared
 * `src/data/<term>/rejected-candidates.json` file (S-9, `src/schema/rejected.ts`). That file's
 * schema is `(promise_id, dok_id)` pairs for already-linked matcher candidates — it has no concept
 * of a brand-new, not-yet-a-promise submission and no quote field at all. Writing an entry with
 * `promise_id: REJECTED_NEW_PROMISE_SENTINEL` and `dok_id: rejectedQuoteKey(...)` lets a future
 * reviewer/orchestrator (hemsida-fngu.7/.8) record "this exact quote at this source/page was
 * already rejected" into the SAME file, with no schema change, so it is never re-proposed for
 * free (design S-9's "lightweight rejection memory"). The value itself must still be a valid
 * `promise_id` slug (`rejectedCandidateSchema`'s own regex: lowercase letters/digits and single
 * hyphens, no leading underscore) since it is written into the same shared, schema-validated file.
 */
export const REJECTED_NEW_PROMISE_SENTINEL = 'new-promise-quote';

/** Deterministic key for one (source, page, quote) rejection, hashed on `looseKey` (not plain
 * `normalizeText`) so it ignores incidental whitespace/hyphenation differences the same way
 * `quoteMatchKind` does, AND the same unhealed-vs-healed line-wrap artifact difference
 * `findDuplicateSourceQuote` above has to account for -- otherwise a quote rejected once in one
 * form (healed or not) would not be recognised when resubmitted in the other. */
export function rejectedQuoteKey(sourceId: string, page: number, quote: string): string {
  const hash = createHash('sha256').update(looseKey(quote)).digest('hex').slice(0, 16);
  return `${sourceId}:p${page}:${hash}`;
}

/** Looks up a prior rejection of this exact (source, page, located quote) in `rejected`. */
export function findRejectedQuote(
  rejected: readonly RejectedCandidate[],
  sourceId: string,
  page: number,
  quote: string,
): RejectedCandidate | undefined {
  const key = rejectedQuoteKey(sourceId, page, quote);
  return rejected.find((r) => r.promise_id === REJECTED_NEW_PROMISE_SENTINEL && r.dok_id === key);
}

// ---- id derivation and record assembly ----

/** `val2022-l-<slug>` for a single-party manifesto source (reusing `manifesto-extract.ts`'s
 * `idPrefix`, same prefix existing manifesto promises use); `<source-id>-<party>` for any other
 * source kind (e.g. a multi-party government agreement), since `idPrefix` only accepts a
 * single-party manifesto source. */
export function promiseDraftIdPrefix(
  source: Pick<Source, 'id' | 'kind' | 'parties' | 'date'>,
  party: Party,
): string {
  if (source.kind === 'manifesto' && source.parties.length === 1) {
    return idPrefix(source);
  }
  return `${source.id}-${party.toLowerCase()}`;
}

/** `slugify(title)`, but never empty: a title with no letters or digits (e.g. all punctuation/
 * emoji) would otherwise slugify to `''`, producing an id ending `-<prefix>-` that fails
 * `promiseSchema.parse`'s id regex. Falls back to a short deterministic hash of the raw title so
 * the id is always a valid, non-empty slug component. */
export function titleSlugOrFallback(title: string): string {
  const slug = slugify(title);
  if (slug) return slug;
  return `lofte-${createHash('sha256').update(title).digest('hex').slice(0, 8)}`;
}

/** Appends a numeric suffix until the id is free, same dedup rule `toManifestoEntry` uses. */
export function deriveDraftId(
  prefix: string,
  titleSlug: string,
  taken: ReadonlySet<string>,
): string {
  const base = `${prefix}-${titleSlug}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

export interface BuildDraftedRecordOptions {
  judgement: PromiseDraftJudgement;
  party: Party;
  source: Pick<Source, 'id' | 'kind' | 'parties' | 'date'>;
  page: number;
  /** The LOCATED, normalised source substring (`LocateQuoteMatch.quote` -- curly quotes/dashes
   * etc. normalised by `normalizeText`, not necessarily byte-identical to the source's raw text),
   * never the submitter's pasted text. */
  quote: string;
  term: string;
  existingIds: ReadonlySet<string>;
  verdictDate: string;
  /** `--revise` only (epic S-2, hemsida-fngu.11, review on PR #370 blocking finding #2): reuse
   * this EXACT id instead of deriving a fresh one from the (possibly changed) title. Without
   * this, a title-changing revise would derive a brand-new id/file via `deriveDraftId` — since
   * the PR's own existing record is deliberately excluded from `existingIds` so it cannot
   * self-reject (see `run.ts`'s own comment on that) — while nothing deletes the original
   * round-1 file, leaving two promise files in the PR for the same quote. Reusing the original
   * id makes the write a true in-place replace (same path, same filename) regardless of whether
   * the title changed. */
  reuseId?: string;
}

/** Turns the model's judgement into a schema-valid draft promise record: `verdict: unassessed`,
 * `evidence: []` (design point 5, epic S-4 — relevance against other promises is judged later by
 * the ordinary riksdag-incremental run, not here). Throws if `promiseSchema.parse` rejects the
 * result (an invariant bug, never expected in normal operation — the caller should treat it as a
 * failed outcome, not crash the whole run). */
export function buildDraftedRecord(opts: BuildDraftedRecordOptions): PromiseRecord {
  const { judgement, party, source, page, quote, term, existingIds, verdictDate, reuseId } = opts;
  const prefix = promiseDraftIdPrefix(source, party);
  const id = reuseId ?? deriveDraftId(prefix, titleSlugOrFallback(judgement.title), existingIds);
  const verdict: Verdict = { value: 'unassessed', reasoning: '', date: verdictDate, history: [] };
  return promiseSchema.parse({
    id,
    term,
    title: judgement.title.trim(),
    description: judgement.description.trim(),
    source: { id: source.id, page, quote },
    parties: [party],
    roles: rolesFor(term, [party]),
    type: judgement.type,
    area: judgement.area,
    committee: judgement.committee,
    keywords: judgement.keywords.map((k) => k.trim()).filter(Boolean),
    verdict,
    evidence: [],
  });
}

// ---- the structured judge for this drafter ----

const promiseDraftJudgeFactory = createStructuredJudgeFactory<
  PromiseDraftContext,
  PromiseDraftJudgement
>({
  toolName: 'promise_draft',
  toolDescription:
    'Report the drafted fields for one new promise candidate from the located passage, or why it is not a genuine new commitment.',
  schema: promiseDraftJudgementSchema,
  jsonSchema: PROMISE_DRAFT_JSON_SCHEMA,
  renderUserMessage: buildPromiseDraftUserMessage,
  maxOutputTokens: PROMISE_DRAFT_API_MAX_OUTPUT_TOKENS,
  // Deterministic offline output for the `fake` kind (tests, --fake CLI mode): confident and
  // confirming, so a fake run exercises the normal "drafted" path by default.
  fakeOutput: (context) => ({
    title: context.pageText.slice(0, 60).trim() || 'Testlöfte',
    description: context.pageText.slice(0, 200).trim() || 'Testbeskrivning av löftet.',
    type: 'other_action',
    area: AREAS[0]!,
    keywords: ['test'],
    quote_confirms_position: true,
    confidence: 'high',
    reason_en: 'fake judge: deterministic draft from the located page text',
  }),
});

export const createClaudePromiseDraftJudge = promiseDraftJudgeFactory.createClaudeJudge;
export const createApiPromiseDraftJudge = promiseDraftJudgeFactory.createApiJudge;
export const createFakePromiseDraftJudge = promiseDraftJudgeFactory.createFakeJudge;
export const createPromiseDraftJudge = promiseDraftJudgeFactory.createJudge;
export const promiseDraftJudgeFor = promiseDraftJudgeFactory.judgeFor;
export const estimatePromiseDraftCostUsd = promiseDraftJudgeFactory.estimateCostUsd;
export type PromiseDraftJudge = ReturnType<typeof createFakePromiseDraftJudge>;

// ---- orchestration ----

export interface DraftNewPromiseInput {
  party: Party;
  source: Pick<Source, 'id' | 'title' | 'kind' | 'parties' | 'date'>;
  /** 1-based page texts of the source's own extracted text. */
  pages: readonly string[];
  /** The submitter's pasted quote: used ONLY as a deterministic locator (S-2). Never passed to
   * the model, never stored. */
  submittedQuote: string;
  term: string;
  /** Existing promises of `term` (id + `source.quote`), for the duplicate-quote pre-check. */
  existingPromises: readonly { id: string; source: { quote?: string } }[];
  /** `src/data/<term>/rejected-candidates.json` contents, for the rejection-memory pre-check. */
  rejectedCandidates: readonly RejectedCandidate[];
  /** Ids of existing promise files (any term), so the derived id cannot collide. */
  existingIds: ReadonlySet<string>;
  verdictDate: string;
  /** `--revise` only (epic S-2, hemsida-fngu.11): the triggering PR comment's own text, threaded
   * into the drafter's own user message (`./promise-prompt.ts`'s `PromiseDraftContext.prComment`)
   * — never into the blind reviewer (`./promise-review.ts`). Absent on a first-time submission. */
  prComment?: string;
  /** `--revise` only (epic S-2, hemsida-fngu.11, review on PR #370 blocking finding #2): the
   * original existing record's own id, to reuse verbatim instead of deriving a fresh one — see
   * `BuildDraftedRecordOptions.reuseId`'s comment for why. */
  reuseId?: string;
}

export type DraftNewPromiseOutcome =
  // `reason_en`: the drafter's own English justification for the drafted fields
  // (`PromiseDraftJudgement.reason_en`) — surfaced by the orchestrator as the drafter's
  // justification in the English PR body (code review #367, blocking finding #1), never the
  // Swedish-only reasons the caller also reports to the submitter.
  | {
      kind: 'drafted';
      record: PromiseRecord;
      reason_en: string;
      cost_usd?: number;
      otherPages: readonly number[];
    }
  | { kind: 'rejected'; reason_en: string; reason_sv: string; cost_usd?: number }
  /** Budget exhausted before the drafter judge was ever called: a clean abort, never attempted,
   * distinct from `rejected` (naming matches evidence-draft.ts's own `budget_exceeded`, hemsida-
   * fngu.5). The hemsida-fngu.8 orchestrator must not treat this as a reviewed rejection -- it
   * should not close the submission issue or write a `rejected-candidates.json` entry for it. */
  | { kind: 'budget_exceeded'; estimated_usd: number; remaining_usd: number };

export interface DraftNewPromiseDeps {
  judge: PromiseDraftJudge;
  systemPrompt: string;
  /** `estimatePromiseDraftCostUsd` bound to the drafter's model (design point 6: pre-send
   * estimate, clean abort). */
  estimateCostUsd: (systemPrompt: string, context: PromiseDraftContext) => number;
  budget: Budget;
}

function buildContext(input: DraftNewPromiseInput, match: LocateQuoteMatch): PromiseDraftContext {
  const { source, party, pages } = input;
  const pageText = pages[match.page - 1] ?? '';
  let neighbour: PromiseDraftContext['neighbour'];
  if (match.nearStart && match.page > 1) {
    neighbour = { label: `sida ${match.page - 1}`, text: pages[match.page - 2] ?? '' };
  } else if (match.nearEnd && match.page < pages.length) {
    neighbour = { label: `sida ${match.page + 1}`, text: pages[match.page] ?? '' };
  }
  return {
    party,
    source: { id: source.id, title: source.title, kind: source.kind, date: source.date },
    page: match.page,
    pageText,
    neighbour,
    // Omitted entirely (not even as an `undefined`-valued key) on a first-time submission, so a
    // test asserting "exactly these context keys" (S-2) is unaffected by this field's existence.
    ...(input.prComment !== undefined ? { prComment: input.prComment } : {}),
  };
}

/**
 * The full drafting step (design points 1-6): deterministic locate + pre-checks (no model call on
 * any of those paths), then one structured-judge call, then deterministic record assembly.
 * `confidence < 'high'` or `quote_confirms_position: false` always rejects (design point 5),
 * whatever the model's own reasoning says — the caller never has to re-check that itself.
 */
export async function draftNewPromise(
  input: DraftNewPromiseInput,
  deps: DraftNewPromiseDeps,
): Promise<DraftNewPromiseOutcome> {
  const { party, source, term, existingPromises, rejectedCandidates, existingIds, verdictDate } =
    input;

  if (!source.parties.includes(party)) {
    return {
      kind: 'rejected',
      reason_en: `party ${party} is not among the source's own parties (${source.parties.join(', ')})`,
      reason_sv: `Partiet ${party} är inte ett av källans partier.`,
    };
  }

  const located = locateQuote(input.pages, input.submittedQuote);
  if (!located.ok) {
    return { kind: 'rejected', reason_en: located.reasonEn, reason_sv: located.reasonSv };
  }
  const { page, quote } = located.match;

  const duplicateId = findDuplicateSourceQuote(existingPromises, quote);
  if (duplicateId) {
    return {
      kind: 'rejected',
      reason_en: `the quote already backs the existing promise "${duplicateId}"`,
      reason_sv: `Citatet används redan som belägg för löftet "${duplicateId}".`,
    };
  }

  const rejectedEntry = findRejectedQuote(rejectedCandidates, source.id, page, quote);
  if (rejectedEntry) {
    const suffix = rejectedEntry.reason ? `: ${rejectedEntry.reason}` : '';
    return {
      kind: 'rejected',
      reason_en: `this exact quote was already reviewed and rejected${suffix}`,
      reason_sv: `Det här citatet har redan granskats och avvisats tidigare${suffix}.`,
    };
  }

  const context = buildContext(input, located.match);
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
        deps.budget.record('promise-draft', cost_usd);
      } catch {
        // `record` throws if this cost lands too far over what was left (an overspend) — the
        // call was already billed either way, so the real cost is still recorded (hemsida-50gr)
        // via `recordRegardless` instead of letting it silently vanish from `summary().spent_usd`.
        // `err` (the judge failure) is the real error here, not the budget bookkeeping, so it is
        // rethrown unchanged below rather than replaced by a `budget_exceeded` outcome.
        deps.budget.recordRegardless('promise-draft', cost_usd);
      }
    }
    throw err;
  }
  if (result.cost_usd !== undefined) {
    try {
      deps.budget.record('promise-draft', result.cost_usd);
    } catch {
      // Unlike the catch above, the judge call itself succeeded here: an overspend on recording
      // its real cost is the only failure, so it is recorded regardless (hemsida-50gr) and
      // reported as `budget_exceeded`, the same outcome the pre-send estimate check above returns.
      deps.budget.recordRegardless('promise-draft', result.cost_usd);
      return { kind: 'budget_exceeded', estimated_usd: estimate, remaining_usd: remaining };
    }
  }

  const { output } = result;
  if (output.confidence !== 'high' || !output.quote_confirms_position) {
    return {
      kind: 'rejected',
      reason_en: output.reason_en,
      reason_sv:
        'En modell kunde inte med hög säkerhet bekräfta att citatet stödjer ett nytt löfte.',
      cost_usd: result.cost_usd,
    };
  }

  const record = buildDraftedRecord({
    judgement: output,
    party,
    source,
    page,
    quote,
    term,
    existingIds,
    verdictDate,
    reuseId: input.reuseId,
  });

  return {
    kind: 'drafted',
    record,
    reason_en: output.reason_en,
    cost_usd: result.cost_usd,
    otherPages: located.otherPages,
  };
}
