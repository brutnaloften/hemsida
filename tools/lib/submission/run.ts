/**
 * The submission orchestrator (epic hemsida-fngu, bead hemsida-fngu.8): one confirmed GitHub issue
 * in, a working-tree change (or nothing) plus a `SubmissionOutcome` out. Never touches git or `gh`
 * — `tools/process-submission.ts` and the calling workflow do that — so this module is fully
 * testable offline with fake deps/judges.
 *
 * Flow (design doc section 2-3, epic S-3, S-4, S-9): parse the issue body (`./issue.ts`) -> cheap,
 * no-spend pre-checks (S-9) -> `resolveSources` (hemsida-fngu.4) -> branch on submission type:
 *  - evidence: for each resolved Riksdag document (already capped at `MAX_SOURCE_REFS` by
 *    `./types.ts`), run the drafter (`./evidence-draft.ts`) and, for a kept/contradicting label,
 *    fold it into a running candidate (`./evidence-candidate.ts`, chained call to call so every
 *    kept document ends up on ONE final candidate record) -> `reviewCandidate`
 *    (`../data-review/run.ts`, the EXISTING riksdag-review reviewer, unchanged).
 *  - promise: try each resolved source in turn for `draftNewPromise` (`./promise-draft.ts`) until
 *    one locates the quote and drafts a record -> `reviewNewPromise` (`./promise-review.ts`).
 *
 * Decision (design): `open_pr` only if every model step returned and the reviewer decision is
 * defensible at confidence high with zero hard findings; `budget_exceeded` if the caller's `Budget`
 * ever refused a call; `reject` with Swedish+English per-step reasons otherwise. This function
 * writes NOTHING until the final decision is known (`writeJsonAtomic`, called only on `open_pr`) —
 * an abort never leaves a partial change. A genuinely unexpected throw (a bug, a thrown judge
 * error from a step that has no `failed`/`rejected` outcome of its own) propagates out of this
 * function; the CLI's own top-level try/catch turns that into `action: 'error'`.
 *
 * `--revise` (epic design, the not-yet-built hemsida-fngu.11 review workflow) is NOT implemented by
 * this bead — see hemsida-fngu.8's own follow-up bead (`discovered-from`) for threading a PR
 * comment into the drafter only, blind to the reviewer.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReviewCache } from '../data-review/cache.ts';
import { reviewCandidate } from '../data-review/run.ts';
import type { FileJudge } from '../data-review/judge.ts';
import { blockedDokIds, loadVerdictHistory } from '../data-review/history.ts';
import { loadLinkInstructions } from '../data-review/retry-prompt.ts';
import { loadVerdictRules } from '../data-review/prompt.ts';
import type { RelabelJudge } from '../data-review/retry-judge.ts';
import type { Budget } from '../run-budget.ts';
import { isRiksdagEvidence, promiseSchema, type PromiseRecord } from '../schema.ts';
import {
  rejectedCandidatesFileSchema,
  type RejectedCandidate,
} from '../../../src/schema/rejected.ts';
import { writeJsonAtomic } from '../json.ts';
import { parseSubmissionIssue } from './issue.ts';
import {
  currentTermId,
  resolveSources,
  type ResolvedItem,
  type SourceResolutionDeps,
} from './sources.ts';
import type { Submission } from './types.ts';
import {
  buildSubmissionEvidenceCandidate,
  type SubmissionEvidenceLabel,
} from './evidence-candidate.ts';
import { draftSubmissionEvidenceLabel } from './evidence-draft.ts';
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
      reasons: [`Löftet "${submission.promiseId}" kunde inte hittas.`],
      spend: spendOf(deps),
    };
  }
  const originalBase = found.record;
  const term = found.term;

  const resolved = await resolveSources(submission, deps.sourceDeps);
  if (!resolved.ok) {
    return { ...base, action: 'reject', reasons: resolved.problems, spend: spendOf(deps) };
  }
  const reasons: string[] = [...resolved.problems];

  const history = loadVerdictHistory(deps.root, term);
  const rejectedDokIds = blockedDokIds(history, originalBase.id);
  const linkInstructions = loadLinkInstructions(deps.root, term);
  const verdictRules = loadVerdictRules(deps.root);

  let running: PromiseRecord = originalBase;
  let anyKept = false;

  const riksdagItems = resolved.items.filter(
    (i): i is Extract<ResolvedItem, { kind: 'riksdag' }> => i.kind === 'riksdag',
  );
  for (const item of riksdagItems) {
    const dokId = item.doc.dok_id;
    const alreadyPresent = running.evidence
      .filter(isRiksdagEvidence)
      .some((e) => e.dok_id === dokId);
    if (alreadyPresent) {
      reasons.push(`Dokumentet ${dokId} finns redan som belägg på löftet.`);
      continue;
    }
    if (rejectedDokIds.has(dokId)) {
      reasons.push(`Dokumentet ${dokId} har redan granskats och avvisats tidigare.`);
      continue;
    }

    const draftOutcome = await draftSubmissionEvidenceLabel({
      promise: {
        id: running.id,
        title: running.title,
        description: running.description,
        type: running.type,
        baseVerdict: running.verdict.value,
      },
      doc: item.doc,
      text: item.text,
      judge: deps.evidenceDrafterJudge,
      model: deps.draftModel,
      linkInstructions,
      verdictRules,
      budget: deps.budget,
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

    const candidateOutcome = await buildSubmissionEvidenceCandidate({
      base: running,
      doc: item.doc,
      text: item.text,
      label,
      history,
      today: deps.today,
      reasoningJudge: deps.reasoningJudge,
      term,
      maxCostUsd: deps.budget.remaining(),
    });
    if (candidateOutcome.kind === 'candidate') {
      running = candidateOutcome.record;
      anyKept = true;
    } else if (candidateOutcome.kind === 'failed') {
      reasons.push(`Ett tekniskt fel uppstod vid uppdateringen av löftet för dokument ${dokId}.`);
    }
    // 'no_change' needs no reason; applyLinksIncremental decided nothing changed.
  }

  if (!anyKept) {
    return {
      ...base,
      action: 'reject',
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
      review,
      spend: spendOf(deps),
    };
  }
  return {
    ...base,
    action: 'reject',
    promise_id: originalBase.id,
    term,
    reasons: [
      ...reasons,
      result.error
        ? `Granskningen kunde inte slutföras: ${result.error}`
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
    return { ...base, action: 'reject', reasons: resolved.problems, spend: spendOf(deps) };
  }
  const reasons: string[] = [...resolved.problems];

  const now = (deps.now ?? (() => new Date(deps.today)))();
  const term = currentTermId(listTermIds(deps.root), now);
  const allPromises = loadAllPromises(deps.root);
  const existingIds = new Set(allPromises.map((p) => p.id));
  const existingOfTerm = allPromises.filter((p) => p.term === term);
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
        verdictDate: deps.today,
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
        review,
        spend: spendOf(deps),
      };
    }
    return {
      ...base,
      action: 'reject',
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
      files: [],
      reasons: parsed.problems,
      spend: spendOf(deps),
      models: { drafter: deps.draftModel, reviewer: deps.reviewerModel },
    };
  }
  const { submission } = parsed;
  if (submission.type === 'evidence') return runEvidenceFlow(submission, input, deps);
  return runPromiseFlow(submission, input, deps);
}
