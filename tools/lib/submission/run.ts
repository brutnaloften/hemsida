/**
 * The submission orchestrator (epic hemsida-fngu, bead hemsida-fngu.8): one confirmed GitHub issue
 * in, a working-tree change (or nothing) plus a `SubmissionOutcome` out. Never touches git or `gh`
 * — `tools/process-submission.ts` and the calling workflow do that — so this module is fully
 * testable offline with fake deps/judges.
 *
 * Flow (design doc section 2-3, epic S-3, S-4, S-9): parse the issue body (`./issue.ts`) -> cheap,
 * no-spend pre-checks (S-9) -> `resolveSources` (hemsida-fngu.4) -> branch on submission type:
 *  - evidence: for each resolved Riksdag document (already capped at `MAX_SOURCE_REFS` by
 *    `./types.ts`), run the drafter (`./evidence-draft.ts`) independently (its judgement is per
 *    document, against the promise as it stands today, and never depends on any other document in
 *    the same submission); then fold EVERY kept/contradicting label into ONE candidate with a
 *    single batched call (`./evidence-candidate.ts`'s `buildSubmissionEvidenceCandidateBatch`,
 *    hemsida-gsk1) -> `reviewCandidate` (`../data-review/run.ts`, the EXISTING riksdag-review
 *    reviewer, unchanged). Batching this way (rather than chaining single-pair calls through a
 *    "running" candidate, code review on PR #367, finding #2) is what keeps a planning-evidence
 *    entry one document's own label would add from tripping `../apply-links.ts`'s "curated by
 *    someone" guard against a SIBLING document in the same submission: the guard only ever sees
 *    `base.evidence`, never anything proposed within the same batched call.
 *  - promise: try each resolved source in turn for `draftNewPromise` (`./promise-draft.ts`) until
 *    one locates the quote and drafts a record -> `reviewNewPromise` (`./promise-review.ts`).
 *
 * Behavior change from batching (hemsida-gsk1, inherent to folding every document into one
 * `applyLinksIncremental`/reasoning call rather than a document-by-document chain): a whole-batch
 * failure (the reasoning call erroring or exhausting its budget) now rejects every drafted
 * document in the submission at once, via one generic "Ett tekniskt fel uppstod vid
 * uppdateringen av löftet." / budget-exceeded reason that names no specific document — there is
 * no longer a per-document failure to attribute, since there is only the one batched call. This
 * is not a bug to fix, just a consequence of there being a single call where the chained version
 * had one per document.
 *
 * Decision (design): `open_pr` only if every model step returned and the reviewer decision is
 * defensible at confidence high with zero hard findings; `budget_exceeded` if the caller's `Budget`
 * ever refused a call; `reject` with Swedish+English per-step reasons otherwise. This function
 * writes NOTHING until the final decision is known (`writeJsonAtomic`, called only on `open_pr`) —
 * an abort never leaves a partial change. A genuinely unexpected throw (a bug, a thrown judge
 * error from a step that has no `failed`/`rejected` outcome of its own) propagates out of this
 * function; the CLI's own top-level try/catch turns that into `action: 'error'`.
 *
 * `--revise` (epic design S-2, hemsida-fngu.11's review workflow): `ProcessSubmissionInput.prComment`
 * threads the triggering PR comment's own text into the drafter only (`draftSubmissionEvidenceLabel`/
 * `draftNewPromise`, both wrapped `renderUntrusted` the same way as fetched document/source text) —
 * the reviewer (`reviewCandidate`/`reviewNewPromise`) stays blind to it, unchanged from the
 * first-time-submission path. `tools/process-submission.ts` is the one that decides whether the
 * resulting `open_pr`-shaped outcome is reported as `no_change` or `revised` (by diffing the
 * written file against the PR branch's current HEAD) — this module itself always reports `open_pr`
 * for that outcome, same as a first-time submission.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReviewCache } from '../data-review/cache.ts';
import { reviewCandidate } from '../data-review/run.ts';
import type { FileJudge } from '../data-review/judge.ts';
import { blockedDokIds, loadVerdictHistory } from '../data-review/history.ts';
import { loadTermLinkConfig } from '../data-review/retry-prompt.ts';
import { loadVerdictRules } from '../data-review/prompt.ts';
import type { RelabelJudge } from '../data-review/retry-judge.ts';
import type { Budget } from '../run-budget.ts';
import { isRiksdagEvidence, promiseSchema, type PromiseRecord } from '../schema.ts';
import { looseKey } from '../manifesto-extract.ts';
import {
  rejectedCandidatesFileSchema,
  type RejectedCandidate,
} from '../../../src/schema/rejected.ts';
import { loadJson, writeJsonAtomic } from '../json.ts';
import {
  documentDateOverridesSchema,
  withDocumentDates,
  type DocumentDateOverride,
} from '../link-overrides.ts';
import type { StoreDocument } from '../apply-links.ts';
import { parseSubmissionIssue } from './issue.ts';
import {
  currentTermId,
  resolveSources,
  type ResolvedItem,
  type SourceResolutionDeps,
} from './sources.ts';
import type { Submission } from './types.ts';
import {
  buildSubmissionEvidenceCandidateBatch,
  type SubmissionEvidenceBatchItem,
  type SubmissionEvidenceLabel,
  type SubmissionEvidenceNoChangeReason,
} from './evidence-candidate.ts';
import { draftSubmissionEvidenceLabel } from './evidence-draft.ts';
import { submissionExtract } from './extract.ts';
import type { ReasoningJudge } from '../write-reasoning.ts';
import {
  buildPromiseDraftSystemPrompt,
  draftNewPromise,
  estimatePromiseDraftCostUsd,
  loadPromiseFieldRules,
  locateQuote,
  type PromiseDraftJudge,
} from './promise-draft.ts';
import {
  buildPromiseReviewSystemPrompt,
  estimatePromiseReviewCostUsd,
  reviewNewPromise,
  type PromiseReviewJudge,
} from './promise-review.ts';
import type { SubmissionFinding, SubmissionOutcome } from './outcome.ts';
import { loadSourceDates, promiseMadeOn } from '../source-dates.ts';

export interface ProcessSubmissionDeps {
  root: string;
  /** ISO `YYYY-MM-DD`, injectable for deterministic tests. */
  today: string;
  /** Drives `currentTermId`/`urlDeadAsOf` for the promise flow; defaults to `new Date(today)`. */
  now?: () => Date;
  sourceDeps: SourceResolutionDeps;
  /** The same cached-text fetcher `reviewCandidate` uses (`../riksdag-text.ts`'s
   * `createTextFetcher`, bound to `sourceDeps.riksdagTextCacheDir` so a document already fetched
   * during source resolution is a cache hit here too). */
  fetchText: (dokId: string) => Promise<string | null>;
  reviewCache: ReviewCache;
  /** One shared ledger for every model call this run makes, across however many documents/sources
   * it tries — never per-document. */
  budget: Budget;
  judgeKind: string;
  draftModel: string;
  reviewerModel: string;
  evidenceDrafterJudge: RelabelJudge;
  fileReviewerJudge: FileJudge;
  promiseDrafterJudge: PromiseDraftJudge;
  promiseReviewerJudge: PromiseReviewJudge;
  reasoningJudge: ReasoningJudge;
}

export interface ProcessSubmissionInput {
  issueNumber: number;
  issueBody: string;
  /** `--revise` only (epic S-2, hemsida-fngu.11): the triggering PR comment's own text, threaded
   * into the drafter only (never the reviewer, which stays blind to it — design S-2 "reviewers
   * never see submitter or PR-comment text at all"). Absent on a first-time submission
   * (`tools/process-submission.ts`'s ordinary, non-`--revise` run). */
  prComment?: string;
}

// ---------------------------------------------------------------------------
// Repo-data helpers (no git; plain fs reads under `root`)
// ---------------------------------------------------------------------------

function listTermIds(root: string): string[] {
  const dataDir = resolve(root, 'src/data');
  if (!existsSync(dataDir)) return [];
  return readdirSync(dataDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{4}-\d{4}$/.test(e.name))
    .filter((e) => existsSync(resolve(dataDir, e.name, 'term.json')))
    .map((e) => e.name);
}

interface LoadedPromise {
  term: string;
  id: string;
  path: string;
  record: PromiseRecord;
}

/** Every promise file across every term that parses cleanly; a file that fails to parse is
 * silently skipped (this tool never reports on the HEALTH of other promises, only the submission
 * at hand). */
function loadAllPromises(root: string): LoadedPromise[] {
  const out: LoadedPromise[] = [];
  for (const term of listTermIds(root)) {
    const dir = resolve(root, 'src/data', term, 'promises');
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const path = resolve(dir, f);
      try {
        const parsed = promiseSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
        if (parsed.success) out.push({ term, id: parsed.data.id, path, record: parsed.data });
      } catch {
        // Not valid JSON; skip.
      }
    }
  }
  return out;
}

function loadRejectedCandidates(root: string, term: string): RejectedCandidate[] {
  const path = resolve(root, 'src/data', term, 'rejected-candidates.json');
  if (!existsSync(path)) return [];
  return rejectedCandidatesFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

function loadDateOverrides(root: string): DocumentDateOverride[] {
  const path = resolve(root, 'tools/document-date-overrides.json');
  return existsSync(path) ? documentDateOverridesSchema.parse(loadJson(path)) : [];
}

function withItemDates<I extends { doc: StoreDocument }>(
  items: readonly I[],
  overrides: readonly DocumentDateOverride[],
): I[] {
  const docs = withDocumentDates(new Map(items.map((i) => [i.doc.dok_id, i.doc])), overrides);
  return items.map((i) => ({ ...i, doc: docs.get(i.doc.dok_id)! }));
}

function repoRelative(root: string, absolutePath: string): string {
  return absolutePath.startsWith(root) ? absolutePath.slice(root.length + 1) : absolutePath;
}

// ---------------------------------------------------------------------------
// Submission key (epic S-6): a stable marker computed from the raw submission, independent of
// how far resolution/drafting got — so even a `budget_exceeded`/`reject` outcome can be matched by
// the calling workflow's 90-day rejection-memory check.
// ---------------------------------------------------------------------------

export function buildSubmissionKey(submission: Submission): string {
  if (submission.type === 'evidence') {
    const doks = submission.refs
      .filter((r) => r.kind === 'riksdag')
      .map((r) => r.dokId)
      .sort()
      .join(',');
    return `promise=${submission.promiseId} dok=${doks}`;
  }
  const locators = submission.refs
    .filter((r) => r.kind === 'url')
    .map((r) => r.url)
    .sort()
    .join(',');
  return `promise=(new) dok=${locators}`;
}

// ---------------------------------------------------------------------------
// Swedish translations for the general data-review reviewer's finding categories (the English
// categories themselves are `../data-review/types.ts`'s `FINDING_CATEGORIES`; matched by string so
// a wording change there never breaks this map, it only falls through to the generic fallback).
// ---------------------------------------------------------------------------

const EVIDENCE_FINDING_SV: Record<string, string> = {
  planned_not_decided: 'Det åberopade betänkandet är ännu inte beslutat av riksdagen.',
  continuing_budget_line: 'Den enda relevanta posten är en löpande budgetpost, inte en ny åtgärd.',
  budget_direction_contradicts: 'Budgetändringen går emot det som löftet gäller.',
  outcome_type_rule: 'Den här typen av löfte kräver statistik, inte bara riksdagsdokument.',
  unit_error: 'En siffra i motiveringen verkar felaktig.',
  false_absence_claim: 'Motiveringen påstår felaktigt att ett dokument inte nämner något.',
  evidence_mismatch: 'Det åberopade dokumentet stödjer inte löftet.',
  false_decision_claim: 'Motiveringen påstår ett riksdagsbeslut som underlaget inte visar.',
  date_inconsistency: 'Datumen i underlaget stämmer inte ihop.',
  other_rule_violation: 'Granskningen bedömde att resultatet bryter mot bedömningsreglerna.',
  minor: 'En mindre anmärkning (blockerar inte i sig).',
};

const PROMISE_FINDING_SV: Record<string, string> = {
  quote_not_a_commitment: 'Citatet uttrycker inte tydligt ett ställningstagande.',
  overreach: 'Beskrivningen påstår mer än citatet säger.',
  wrong_party: 'Citatet visar inte att det är det här partiet som uttalar sig.',
  wrong_type_or_area: 'Typen eller området stämmer inte med citatet.',
  duplicate: 'Det här är troligen samma löfte som ett som redan finns.',
  compound: 'Citatet innehåller flera olika åtaganden som borde delas upp.',
  other: 'Granskningen bedömde att förslaget inte kan publiceras som det är.',
};

function swedishFindingDetail(category: string, table: Record<string, string>): string {
  return table[category] ?? 'Granskningen fann ett problem som inte kunde godkännas automatiskt.';
}

// `applyLinksIncremental` (via `buildSubmissionEvidenceCandidate`) returns null for several
// genuinely different reasons (code review #367, blocking finding #2): a single generic sentence
// ("löftet hade redan annan planerande bevisning") was often factually wrong, since even one
// submitted document can hit any of these. Each reason below is reported with its own, accurate
// Swedish wording instead.
const NO_CHANGE_REASON_SV: Record<SubmissionEvidenceNoChangeReason, string> = {
  already_present: 'det redan finns som belägg på löftet',
  unmanaged_type:
    'den här typen av löfte (budget) inte hanteras via riksdagsdokument, utan via statistik',
  held_for_decision:
    'bedömningen av löftet väntar på ett beslut och inte ändras automatiskt under tiden',
  expired: 'löftet är markerat som avslutat (expired) och inte uppdateras automatiskt',
  not_ai_assessed: 'löftets nuvarande bedömning är satt manuellt och inte ändras automatiskt',
  unreproducible_verdict:
    'löftets nuvarande bedömning (uppfylld eller delvis uppfylld) inte kan räknas om från den här typen av dokument',
  curated_planning_evidence:
    'löftet redan hade annan planerande bevisning kopplad till sig, så den här granskningen inte rör den bevisningen',
  no_actual_change: 'dokumentet inte ändrade belägget eller bedömningen för löftet',
};

function noChangeReasonSv(dokId: string, reason: SubmissionEvidenceNoChangeReason): string {
  return `Dokumentet ${dokId} lades inte till som belägg, eftersom ${NO_CHANGE_REASON_SV[reason]}.`;
}

// ---------------------------------------------------------------------------
// Shared outcome builders
// ---------------------------------------------------------------------------

function spendOf(deps: Pick<ProcessSubmissionDeps, 'budget'>) {
  const s = deps.budget.summary();
  return { cap_usd: s.cap_usd, spent_usd: s.spent_usd };
}

function baseOutcome(
  input: ProcessSubmissionInput,
  deps: ProcessSubmissionDeps,
  submission: Submission | undefined,
): Omit<SubmissionOutcome, 'action'> {
  return {
    issue: input.issueNumber,
    type: submission?.type,
    files: [],
    reasons: [],
    quotes: [],
    submission_key: submission ? buildSubmissionKey(submission) : undefined,
    spend: spendOf(deps),
    models: { drafter: deps.draftModel, reviewer: deps.reviewerModel },
  };
}

// ---------------------------------------------------------------------------
// Evidence flow
// ---------------------------------------------------------------------------

function findPromiseById(root: string, promiseId: string): LoadedPromise | undefined {
  return loadAllPromises(root).find((p) => p.id === promiseId);
}

async function runEvidenceFlow(
  submission: Extract<Submission, { type: 'evidence' }>,
  input: ProcessSubmissionInput,
  deps: ProcessSubmissionDeps,
): Promise<SubmissionOutcome> {
  const base = baseOutcome(input, deps, submission);
  const found = findPromiseById(deps.root, submission.promiseId);
  if (!found) {
    return {
      ...base,
      action: 'reject',
      reject_reason: 'promise_not_found',
      reasons: [`Löftet "${submission.promiseId}" kunde inte hittas.`],
      spend: spendOf(deps),
    };
  }
  // `--revise` only (`input.prComment !== undefined`): the document(s) this revise is about were
  // very likely already written to `found.record.evidence` by the first run this is re-reviewing
  // — strip those specific entries back out before anything below sees `originalBase`, so the
  // rest of this flow (the drafter, and `./evidence-candidate.ts`'s own independent "already
  // present" guard) re-derives the candidate exactly as if this were the first time, rather than
  // immediately rejecting a document it finds already present. Never strips an entry for a
  // DIFFERENT document than the one(s) actually being revised.
  const revise = input.prComment !== undefined;
  const reviseDokIds = new Set(
    submission.refs.filter((r) => r.kind === 'riksdag').map((r) => r.dokId),
  );
  const originalBase = revise
    ? {
        ...found.record,
        evidence: found.record.evidence.filter(
          (e) => !(isRiksdagEvidence(e) && reviseDokIds.has(e.dok_id)),
        ),
      }
    : found.record;
  const term = found.term;

  const history = loadVerdictHistory(deps.root, term);
  const rejectedDokIds = blockedDokIds(history, originalBase.id);

  // S-9 pre-checks (design doc, epic design): "already present" and "previously rejected" cost
  // nothing to detect, since a `riksdag` ref already carries its raw `dok_id` before any
  // resolution/fetch happens. Running them here, BEFORE `resolveSources`, avoids a wasted network
  // fetch on a document the rest of this function would reject anyway (code review #367,
  // non-blocking finding #1) — no model spend ever happened before them either way, so this is a
  // politeness/performance fix, not a security one.
  const reasons: string[] = [];
  const refsToResolve: typeof submission.refs = [];
  for (const ref of submission.refs) {
    if (ref.kind === 'riksdag') {
      // `originalBase` already has this revise's own document(s) stripped back out above, so this
      // check (same as a first-time submission) only ever fires for a DIFFERENT, genuinely
      // already-present document — never for the one(s) this revise is actually about.
      const alreadyPresent = originalBase.evidence
        .filter(isRiksdagEvidence)
        .some((e) => e.dok_id === ref.dokId);
      if (alreadyPresent) {
        reasons.push(`Dokumentet ${ref.dokId} finns redan som belägg på löftet.`);
        continue;
      }
      if (rejectedDokIds.has(ref.dokId)) {
        reasons.push(`Dokumentet ${ref.dokId} har redan granskats och avvisats tidigare.`);
        continue;
      }
    }
    refsToResolve.push(ref);
  }

  if (refsToResolve.length === 0) {
    return {
      ...base,
      action: 'reject',
      reject_reason: 'already_known',
      reasons: reasons.length ? reasons : ['Inget av de inskickade dokumenten kunde verifieras.'],
      spend: spendOf(deps),
    };
  }

  const resolved = await resolveSources({ ...submission, refs: refsToResolve }, deps.sourceDeps);
  if (!resolved.ok) {
    return {
      ...base,
      action: 'reject',
      // A line already turned away above for being known makes this a mix of reasons.
      reject_reason: reasons.length ? 'source_not_accepted' : resolved.reason,
      reasons: [...reasons, ...resolved.problems],
      spend: spendOf(deps),
    };
  }
  reasons.push(...resolved.problems);

  const linkConfig = loadTermLinkConfig(deps.root, term);
  const verdictRules = loadVerdictRules(deps.root);

  let running: PromiseRecord = originalBase;
  let anyKept = false;
  // Verbatim quote(s)/English note(s) for only the documents that actually ended up in `running`
  // (reported `included` by the batch below) — the PR body's "what grounds this" (code review
  // #367, blocking finding #1), never a translation of `reasons`.
  const quotes: string[] = [];
  const noteEnParts: string[] = [];

  // The register date is wrong for some documents (tools/document-date-overrides.json); correct it
  // before it reaches the evidence, as apply-links does.
  // Deduped by `dok_id` (hemsida-z5x0): two source lines naming the same document (e.g. its id and
  // its URL) must not draft and bill it twice.
  const riksdagItems = withItemDates(
    [
      ...new Map(
        resolved.items
          .filter((i): i is Extract<ResolvedItem, { kind: 'riksdag' }> => i.kind === 'riksdag')
          .map((i) => [i.doc.dok_id, i]),
      ).values(),
    ],
    loadDateOverrides(deps.root),
  );

  // Drafting (hemsida-gsk1): independent per document — each is judged against the promise as it
  // stands TODAY (`originalBase`), never against a "running" candidate carrying a sibling
  // document's own proposed evidence, since no two submitted documents ever depend on each
  // other's draft outcome.
  const batchItems: SubmissionEvidenceBatchItem[] = [];
  // Draft-side note/quote for every document that made it into `batchItems`, looked up by dok_id
  // once the batch below tells us which of them were actually `included`.
  const draftByDokId = new Map<string, { quote: string; noteEn: string | undefined }>();
  // The drafter's passages per document, also shown to the reviewer.
  const passagesByDokId: Record<string, string[]> = {};
  for (const item of riksdagItems) {
    const dokId = item.doc.dok_id;

    // A bounded extract, never the raw dokumentstatus XML (hemsida-zmky). The submitter's note
    // only ranks which of the document's paragraphs get in; it is never part of the text.
    const extract = submissionExtract(
      { dok_id: dokId, doktyp: item.doc.doktyp, title: item.doc.titel },
      item.text,
      originalBase,
      submission.notes,
      linkConfig.evidence,
    );
    passagesByDokId[dokId] = extract.passages;

    const draftOutcome = await draftSubmissionEvidenceLabel({
      promise: {
        id: originalBase.id,
        title: originalBase.title,
        description: originalBase.description,
        type: originalBase.type,
        baseVerdict: originalBase.verdict.value,
      },
      doc: item.doc,
      text: extract.text,
      quotable: extract.quotable,
      judge: deps.evidenceDrafterJudge,
      model: deps.draftModel,
      linkInstructions: linkConfig.instructions,
      verdictRules,
      budget: deps.budget,
      prComment: input.prComment,
    });

    if (draftOutcome.kind === 'budget_exceeded') {
      return {
        ...base,
        action: 'budget_exceeded',
        reasons: [
          ...reasons,
          `Kostnadsgränsen nåddes vid granskning av dokument ${dokId} ` +
            `(uppskattat $${draftOutcome.estimated_usd.toFixed(4)}, $${draftOutcome.remaining_usd.toFixed(4)} kvar).`,
        ],
        spend: spendOf(deps),
      };
    }
    if (draftOutcome.kind === 'rejected') {
      reasons.push(draftOutcome.reason_sv);
      continue;
    }
    if (draftOutcome.kind === 'failed') {
      reasons.push(`Ett tekniskt fel uppstod vid granskningen av dokument ${dokId}.`);
      continue;
    }

    const label: SubmissionEvidenceLabel =
      draftOutcome.kind === 'kept'
        ? { kind: 'kept', label: draftOutcome.label }
        : { kind: 'contradicts', label: draftOutcome.label };

    batchItems.push({ doc: item.doc, text: item.text, label });
    draftByDokId.set(dokId, {
      quote: draftOutcome.quote,
      noteEn: draftOutcome.kind === 'kept' ? draftOutcome.label.note_en : draftOutcome.label.reason,
    });
  }

  // Folding (hemsida-gsk1): every kept/contradicting document goes into ONE batched
  // `applyLinksIncremental` call, instead of a chain of single-pair calls threaded through a
  // "running" candidate — see this module's own doc comment and `./evidence-candidate.ts`'s
  // `buildSubmissionEvidenceCandidateBatch` for why that chaining could silently drop a document.
  if (batchItems.length > 0) {
    const batchOutcome = await buildSubmissionEvidenceCandidateBatch({
      base: originalBase,
      items: batchItems,
      history,
      today: deps.today,
      madeOn: promiseMadeOn(originalBase, loadSourceDates(deps.root)),
      reasoningJudge: deps.reasoningJudge,
      term,
      maxCostUsd: deps.budget.remaining(),
    });

    const batchDokIds = batchItems.map((i) => i.doc.dok_id);
    const budgetStep = `submission-evidence-candidate:${batchDokIds.join(',')}`;

    // The batch's `cost_usd` is the real cost of the ONE reasoning call it may have made
    // (possibly 0 when it never reached that step at all, e.g. every document was already
    // present or the batch left the verdict `unassessed`); recorded against the shared budget
    // once for the whole batch, same contract the old per-document accounting had.
    if (batchOutcome.record || batchOutcome.failed) {
      try {
        deps.budget.record(budgetStep, batchOutcome.cost_usd);
      } catch {
        // A real overspend, not legitimate accounting — the call was still real money, so record
        // it anyway via `recordRegardless` (hemsida-50gr) before reporting the budget outcome.
        deps.budget.recordRegardless(budgetStep, batchOutcome.cost_usd);
        return {
          ...base,
          action: 'budget_exceeded',
          reasons: [...reasons, 'Kostnadsgränsen nåddes vid uppdateringen av löftet.'],
          spend: spendOf(deps),
        };
      }
    }

    if (batchOutcome.failed) {
      // A reasoning call that itself ran out of its own `maxCostUsd` reports this exact prefix
      // (`buildSubmissionEvidenceCandidateBatch`'s own `summary.status === 'budget_exceeded'`
      // branch): surface it as a real `budget_exceeded` outcome, not a generic "tekniskt fel".
      if (batchOutcome.failed.reason.startsWith('reasoning budget exhausted')) {
        return {
          ...base,
          action: 'budget_exceeded',
          reasons: [...reasons, 'Kostnadsgränsen nåddes vid uppdateringen av löftet.'],
          spend: spendOf(deps),
        };
      }
      reasons.push('Ett tekniskt fel uppstod vid uppdateringen av löftet.');
    } else {
      if (batchOutcome.record) running = batchOutcome.record;
      for (const dokId of batchDokIds) {
        const docOutcome = batchOutcome.perDoc.get(dokId);
        if (docOutcome?.kind === 'included') {
          anyKept = true;
          const drafted = draftByDokId.get(dokId);
          if (drafted?.quote) quotes.push(drafted.quote);
          if (drafted?.noteEn) noteEnParts.push(drafted.noteEn);
        } else {
          // `no_change`/`already_present`: `applyLinksIncremental` decided this document changes
          // nothing, for one of several genuinely different reasons
          // (`SubmissionEvidenceNoChangeReason`) — reported accurately per-reason, never collapsed
          // into one guessed cause (code review #367, blocking finding #2). Explicit, never
          // silent: a visitor whose document is dropped this way must see that it was considered.
          const reason: SubmissionEvidenceNoChangeReason =
            docOutcome?.kind === 'no_change' ? docOutcome.reason : 'already_present';
          reasons.push(noChangeReasonSv(dokId, reason));
        }
      }
    }
  }

  if (!anyKept) {
    return {
      ...base,
      action: 'reject',
      reject_reason: 'evidence_not_supported',
      reasons: reasons.length ? reasons : ['Inget av de inskickade dokumenten kunde verifieras.'],
      spend: spendOf(deps),
    };
  }

  const path = resolve(deps.root, 'src/data', term, 'promises', `${originalBase.id}.json`);
  const result = await reviewCandidate({
    path: repoRelative(deps.root, path),
    id: originalBase.id,
    term,
    base: originalBase,
    candidate: running,
    fetchText: deps.fetchText,
    judge: deps.fileReviewerJudge,
    judgeKind: deps.judgeKind,
    model: deps.reviewerModel,
    rulesText: verdictRules,
    cache: deps.reviewCache,
    budget: deps.budget,
    furtherPassages: passagesByDokId,
  });

  const findings: SubmissionFinding[] = result.findings.map((f) => ({
    category: f.category,
    severity: f.severity,
    detail: swedishFindingDetail(f.category, EVIDENCE_FINDING_SV),
  }));
  const review = { decision: result.decision, confidence: result.confidence, findings };

  if (result.decision === 'unjudged' && result.error?.startsWith('budget_exceeded')) {
    return {
      ...base,
      action: 'budget_exceeded',
      reasons: [...reasons, 'Kostnadsgränsen nåddes vid den slutliga granskningen.'],
      review,
      spend: spendOf(deps),
    };
  }
  if (result.decision === 'defensible' && result.confidence === 'high') {
    writeJsonAtomic(path, running);
    return {
      ...base,
      action: 'open_pr',
      promise_id: originalBase.id,
      term,
      files: [repoRelative(deps.root, path)],
      reasons,
      quotes,
      note_en: noteEnParts.length > 0 ? noteEnParts.join('; ') : undefined,
      review,
      spend: spendOf(deps),
    };
  }
  return {
    ...base,
    action: 'reject',
    reject_reason: result.error ? 'technical_error' : 'review_not_confirmed',
    promise_id: originalBase.id,
    term,
    reasons: [
      ...reasons,
      // Never interpolate `result.error`'s own (English) text directly into this Swedish
      // sentence (code review #367, non-blocking finding #3): either message below stays
      // entirely Swedish regardless of whether the reviewer failed outright or simply did not
      // reach a defensible/high-confidence verdict.
      result.error
        ? 'Granskningen kunde inte slutföras på grund av ett tekniskt fel.'
        : 'Den oberoende granskningen kunde inte bekräfta ändringen med hög säkerhet.',
    ],
    review,
    spend: spendOf(deps),
  };
}

// ---------------------------------------------------------------------------
// Promise flow
// ---------------------------------------------------------------------------

/** Mirrors `./promise-draft.ts`'s own (unexported) `buildContext`'s neighbour selection, so the
 * reviewer sees exactly the same page/neighbour the drafter saw. Kept here rather than exported
 * from that already-merged module, to avoid touching it for this bead. */
function neighbourFor(
  pages: readonly string[],
  match: { page: number; nearStart: boolean; nearEnd: boolean },
): { label: string; text: string } | undefined {
  if (match.nearStart && match.page > 1) {
    return { label: `sida ${match.page - 1}`, text: pages[match.page - 2] ?? '' };
  }
  if (match.nearEnd && match.page < pages.length) {
    return { label: `sida ${match.page + 1}`, text: pages[match.page] ?? '' };
  }
  return undefined;
}

async function runPromiseFlow(
  submission: Extract<Submission, { type: 'promise' }>,
  input: ProcessSubmissionInput,
  deps: ProcessSubmissionDeps,
): Promise<SubmissionOutcome> {
  const base = baseOutcome(input, deps, submission);

  const resolved = await resolveSources(submission, deps.sourceDeps);
  if (!resolved.ok) {
    return {
      ...base,
      action: 'reject',
      reject_reason: resolved.reason,
      reasons: resolved.problems,
      spend: spendOf(deps),
    };
  }
  const reasons: string[] = [...resolved.problems];

  const now = (deps.now ?? (() => new Date(deps.today)))();
  const term = currentTermId(listTermIds(deps.root), now);
  const allPromises = loadAllPromises(deps.root);
  const existingOfTermRaw = allPromises.filter((p) => p.term === term);
  // `--revise` only (`input.prComment !== undefined`): on a comment-triggered re-review, this
  // workflow runs against the PR branch's own already-written new-promise file from round 1 — a
  // promise record whose `source.quote` is, by construction, this exact submission's own quote.
  // Without stripping it back out below, two separate things go wrong:
  //  1. `findDuplicateSourceQuote` (`./promise-draft.ts`) finds the submitted quote "already
  //     backs" that record and self-rejects every single revise attempt, since round 1's own
  //     draft is included in `existingOfTerm`.
  //  2. Even once (1) is fixed, `deriveDraftId` (same module) still sees the PR's own id in
  //     `existingIds` as "taken" and appends a `-2` suffix to what would otherwise be the exact
  //     same id — so an UNCHANGED re-run would never actually report `no_change` (it would draft
  //     a second, genuinely new file every time, forever).
  // Both are fixed the same way: drop the PR's own record from both sets before drafting, so the
  // rest of this flow (the drafter, its duplicate-quote guard) re-derives the candidate exactly
  // as if this were the first time — mirrors `runEvidenceFlow`'s own "already present" exclusion
  // for the PR's own existing evidence entries. Safe to identify that record by quote match alone
  // (not a known id): round 1 already passed this same duplicate check against every OTHER
  // existing promise before it was ever written, so the only way a match exists now is the
  // record this PR itself created — never a different submission's own promise (that would have
  // already blocked round 1 from drafting this quote in the first place).
  //
  // Review on PR #370 blocking finding #2: excluding the self-record from `existingIds` alone is
  // NOT enough — once it is no longer "taken", a title-changing revise would have `deriveDraftId`
  // mint a genuinely NEW id/file while nothing deleted the original, leaving two promise files
  // for the same quote in the PR. `selfRecord.id` is therefore threaded through as
  // `draftNewPromise`'s `reuseId` below, so the redraft REUSES the original record's own id (and
  // therefore its own file path) verbatim, whatever the (possibly changed) title would otherwise
  // slugify to. An unchanged redraft reports `no_change` (same id, same content); a changed one
  // reports `revised` (same id, different content) — see `./process-submission.ts`'s own
  // `git status --porcelain` fix for that detection — but either way there is exactly one file.
  //
  // The quote comparison below uses `looseKey`, not plain `normalizeText`, for the same reason
  // `findDuplicateSourceQuote`/`rejectedQuoteKey` do (`./promise-draft.ts`): round 1 may have
  // located the submitted quote on the page via the loose (hyphen/line-wrap) fallback, in which
  // case the record this PR wrote keeps the page's own unhealed text while a later revise's
  // visitor-submitted quote may be healed (or vice versa). A strict `normalizeText` comparison
  // would then fail to find the PR's own record here, leaving it in `existingOfTerm` -- where the
  // now loose-key-aware `findDuplicateSourceQuote` would flag the revise's quote as a duplicate of
  // the PR's own record and reject every revise on such a PR. The safety argument above still
  // holds with `looseKey`: round 1 already passed the same loose duplicate check, so a match here
  // can still only be this PR's own record.
  const revise = input.prComment !== undefined;
  const submittedQuoteLoose = looseKey(submission.quote);
  const selfRecord = revise
    ? existingOfTermRaw.find(
        (p) => p.record.source.quote && looseKey(p.record.source.quote) === submittedQuoteLoose,
      )
    : undefined;
  const existingOfTerm = selfRecord
    ? existingOfTermRaw.filter((p) => p.id !== selfRecord.id)
    : existingOfTermRaw;
  const existingIds = new Set(
    (selfRecord ? allPromises.filter((p) => p.id !== selfRecord.id) : allPromises).map((p) => p.id),
  );
  const rejectedCandidates = loadRejectedCandidates(deps.root, term);

  const sourceItems = resolved.items.filter(
    (i): i is Extract<ResolvedItem, { kind: 'source' }> => i.kind === 'source',
  );

  const systemPrompt = buildPromiseDraftSystemPrompt(loadPromiseFieldRules(deps.root));
  const estimateCostUsd = (sp: string, ctx: Parameters<typeof estimatePromiseDraftCostUsd>[1]) =>
    estimatePromiseDraftCostUsd(sp, ctx, deps.draftModel);

  for (const item of sourceItems) {
    const draftOutcome = await draftNewPromise(
      {
        party: submission.party,
        source: item.source,
        pages: item.pages,
        submittedQuote: submission.quote,
        term,
        existingPromises: existingOfTerm.map((p) => ({
          id: p.id,
          source: { quote: p.record.source.quote },
        })),
        rejectedCandidates,
        existingIds,
        // Review on PR #370, non-blocking note #2: on a revise, reuse the ORIGINAL record's own
        // `verdict.date` rather than `deps.today` -- without this, an otherwise-UNCHANGED revise
        // run on a LATER calendar day than round 1 would still touch this one field, making
        // `./process-submission.ts`'s own `git status --porcelain` diff see a change and report
        // `revised` instead of `no_change`, even though nothing substantive changed. The verdict
        // stays `unassessed` either way, so its `date` only ever means "when this (empty)
        // verdict was first set" -- preserving it on a revise is the more correct reading, not
        // just a workaround.
        verdictDate: selfRecord?.record.verdict.date ?? deps.today,
        prComment: input.prComment,
        // Review on PR #370 blocking finding #2: reuse the PR's own existing record's id so a
        // title-changing revise overwrites the SAME file rather than leaving two promise files
        // for the same quote (one from round 1, one from this revise) in the diff.
        reuseId: selfRecord?.id,
      },
      { judge: deps.promiseDrafterJudge, systemPrompt, estimateCostUsd, budget: deps.budget },
    );

    if (draftOutcome.kind === 'budget_exceeded') {
      return {
        ...base,
        action: 'budget_exceeded',
        reasons: [
          ...reasons,
          `Kostnadsgränsen nåddes vid utkastet (uppskattat $${draftOutcome.estimated_usd.toFixed(4)}, ` +
            `$${draftOutcome.remaining_usd.toFixed(4)} kvar).`,
        ],
        spend: spendOf(deps),
      };
    }
    if (draftOutcome.kind === 'rejected') {
      reasons.push(draftOutcome.reason_sv);
      continue;
    }

    // Drafted: locate the match again (deterministic, no model call) purely to build the SAME
    // blind-review context (page/neighbour) the drafter itself saw.
    const located = locateQuote(item.pages, submission.quote);
    if (!located.ok) {
      // Unreachable in practice (draftNewPromise just located this same quote successfully), but
      // never trust that invariant blindly: fall through to a generic rejection instead of a crash.
      reasons.push(located.reasonSv);
      continue;
    }
    const { page, quote } = located.match;
    const pageText = item.pages[page - 1] ?? '';
    const neighbour = neighbourFor(item.pages, located.match);

    const reviewOutcome = await reviewNewPromise(
      {
        candidate: {
          title: draftOutcome.record.title,
          description: draftOutcome.record.description,
          type: draftOutcome.record.type,
          area: draftOutcome.record.area,
          committee: draftOutcome.record.committee,
          parties: draftOutcome.record.parties,
          roles: draftOutcome.record.roles,
        },
        candidateKeywords: draftOutcome.record.keywords,
        source: { title: item.source.title, kind: item.source.kind, date: item.source.date },
        page,
        pageText,
        neighbour,
        existingPromises: existingOfTerm.map((p) => ({
          id: p.id,
          title: p.record.title,
          description: p.record.description,
          keywords: p.record.keywords,
        })),
      },
      {
        judge: deps.promiseReviewerJudge,
        systemPrompt: buildPromiseReviewSystemPrompt(),
        estimateCostUsd: (sp, ctx) => estimatePromiseReviewCostUsd(sp, ctx, deps.reviewerModel),
        budget: deps.budget,
      },
    );

    if (reviewOutcome.kind === 'budget_exceeded') {
      return {
        ...base,
        action: 'budget_exceeded',
        reasons: [
          ...reasons,
          `Kostnadsgränsen nåddes vid den oberoende granskningen (uppskattat ` +
            `$${reviewOutcome.estimated_usd.toFixed(4)}, $${reviewOutcome.remaining_usd.toFixed(4)} kvar).`,
        ],
        spend: spendOf(deps),
      };
    }

    const judgement = reviewOutcome.judgement;
    const findings: SubmissionFinding[] = judgement.findings.map((f) => ({
      category: f.category,
      severity: f.severity,
      detail: swedishFindingDetail(f.category, PROMISE_FINDING_SV),
    }));
    const review = { decision: judgement.decision, confidence: judgement.confidence, findings };

    if (judgement.decision === 'defensible') {
      const path = resolve(
        deps.root,
        'src/data',
        term,
        'promises',
        `${draftOutcome.record.id}.json`,
      );
      writeJsonAtomic(path, draftOutcome.record);
      return {
        ...base,
        action: 'open_pr',
        promise_id: draftOutcome.record.id,
        term,
        files: [repoRelative(deps.root, path)],
        reasons: [...reasons, `Citat: "${quote}"`],
        quotes: [quote],
        note_en: draftOutcome.reason_en,
        review,
        spend: spendOf(deps),
      };
    }
    return {
      ...base,
      action: 'reject',
      reject_reason: 'review_not_confirmed',
      term,
      reasons: [
        ...reasons,
        'Den oberoende granskningen kunde inte bekräfta förslaget med hög säkerhet.',
      ],
      review,
      spend: spendOf(deps),
    };
  }

  return {
    ...base,
    action: 'reject',
    reject_reason: 'promise_not_drafted',
    term,
    reasons: reasons.length ? reasons : ['Citatet kunde inte hittas i någon av källorna.'],
    spend: spendOf(deps),
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function processSubmission(
  input: ProcessSubmissionInput,
  deps: ProcessSubmissionDeps,
): Promise<SubmissionOutcome> {
  const parsed = parseSubmissionIssue(input.issueBody);
  if (!parsed.ok) {
    return {
      issue: input.issueNumber,
      action: 'reject',
      reject_reason: 'invalid_submission',
      files: [],
      reasons: parsed.problems,
      quotes: [],
      spend: spendOf(deps),
      models: { drafter: deps.draftModel, reviewer: deps.reviewerModel },
    };
  }
  const { submission } = parsed;
  if (submission.type === 'evidence') return runEvidenceFlow(submission, input, deps);
  return runPromiseFlow(submission, input, deps);
}
