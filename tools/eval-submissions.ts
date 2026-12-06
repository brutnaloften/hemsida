#!/usr/bin/env node
/**
 * The submission-pipeline eval CLI (epic hemsida-fngu, bead hemsida-fngu.13; design S-10, go-live
 * decision hemsida-fngu.15): runs every frozen fixture case under `tools/submission-eval/cases/`
 * through the REAL `processSubmission` orchestrator (`tools/lib/submission/run.ts`) and scores the
 * result (`tools/lib/submission/eval.ts`). Mirrors `tools/eval-data-review.ts`/`tools/
 * eval-regrounding.ts`'s own shape: a `--judge claude|fake` gate, direct library calls (no
 * subprocess, no git), a committed markdown+JSON report.
 *
 *   node --experimental-strip-types tools/eval-submissions.ts [--judge claude|fake] [--model M]
 *     [--draft-model M] [--max-cost <usd>] [--concurrency N] [--cases-dir <dir>] [--out-dir <dir>]
 *
 * `--judge` defaults to `claude` (the local subscription login, same gate every other judge
 * factory in this repo enforces -- refuses to run with `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`
 * set). There is no `api` kind here, same reasoning as the sibling evals: this tool runs
 * locally/interactively through the subscription, never billed per token, never in CI. `--max-cost`
 * is the OVERALL budget cap for the whole run (shared across every case's own smaller
 * `maxCostUsd`, set per fixture file; see `tools/submission-eval/README.md`) -- NOT the same number
 * as `SUBMISSION_MAX_COST_USD`'s per-submission default (2), which this eval's own report compares
 * real per-case spend against.
 *
 * Every case's fixtures are frozen document/page text (`SubmissionEvalCase.fixtures`), so this
 * tool makes ZERO network calls under either judge kind -- `--judge claude` only changes which
 * model drafts/reviews, never whether a document is fetched live.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createJudge, DEFAULT_REVIEW_MODEL } from './lib/data-review/judge.ts';
import { createReviewFileCache } from './lib/data-review/cache.ts';
import { createRelabelJudge, DEFAULT_RELABEL_MODEL } from './lib/data-review/retry-judge.ts';
import { createReasoningJudge } from './lib/write-reasoning.ts';
import { createPromiseDraftJudge } from './lib/submission/promise-draft.ts';
import { createPromiseReviewJudge } from './lib/submission/promise-review.ts';
import { writeJsonAtomic } from './lib/json.ts';
import { createBudget } from './lib/run-budget.ts';
import {
  buildReport,
  loadCase,
  renderReportMarkdown,
  runCase,
  scoreCase,
  skippedForOverallBudget,
  type CaseScore,
} from './lib/submission/eval.ts';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      judge: { type: 'string', default: 'claude' },
      model: { type: 'string', default: DEFAULT_REVIEW_MODEL },
      'draft-model': { type: 'string', default: DEFAULT_RELABEL_MODEL },
      'max-cost': { type: 'string', default: '40' },
      concurrency: { type: 'string', default: '3' },
      'cases-dir': { type: 'string' },
      'out-dir': { type: 'string' },
      'review-cache-dir': { type: 'string' },
    },
  });

  const judgeKind = values.judge!;
  if (judgeKind !== 'claude' && judgeKind !== 'fake') {
    throw new Error(
      `eval-submissions: --judge must be 'claude' (local subscription login) or 'fake' (offline); ` +
        `got '${judgeKind}'. There is no 'api' kind here -- this eval never bills per token.`,
    );
  }
  const model = values.model!;
  const draftModel = values['draft-model']!;
  const concurrency = Number(values.concurrency);
  if (!Number.isFinite(concurrency) || concurrency <= 0) {
    throw new Error('--concurrency must be a positive number');
  }
  const maxCostUsd = Number(values['max-cost']);
  if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0) {
    throw new Error('--max-cost must be a positive number');
  }
  const casesDir = resolve(values['cases-dir'] ?? join(scriptRoot, 'tools/submission-eval/cases'));
  const outDir = resolve(values['out-dir'] ?? join(scriptRoot, 'tools/submission-eval'));
  mkdirSync(outDir, { recursive: true });

  const caseFiles = readdirSync(casesDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (caseFiles.length === 0) throw new Error(`no fixture cases found under ${casesDir}`);
  const cases = caseFiles.map((f) => loadCase(join(casesDir, f)));

  const judgeOpts = { ciApiBilling: false };
  const judges = {
    evidenceDrafterJudge: createRelabelJudge(judgeKind, draftModel, model, process.env, judgeOpts),
    fileReviewerJudge: createJudge(judgeKind, model, process.env, judgeOpts),
    promiseDrafterJudge: createPromiseDraftJudge(judgeKind, draftModel, process.env, judgeOpts),
    promiseReviewerJudge: createPromiseReviewJudge(
      judgeKind,
      model,
      draftModel,
      process.env,
      judgeOpts,
    ),
    reasoningJudge: createReasoningJudge(judgeKind, draftModel, process.env, judgeOpts),
  };
  const reviewCache = createReviewFileCache(
    resolve(values['review-cache-dir'] ?? join(scriptRoot, 'tools/out/submission-eval-cache')),
  );

  console.log(
    `eval-submissions: ${cases.length} case(s) with ${judgeKind}/${model}, overall --max-cost $${maxCostUsd.toFixed(2)}...`,
  );

  // Overall budget for the WHOLE run (code review on PR #369, blocking finding #4): `--max-cost`
  // used to be parsed and validated but never actually enforced -- every case ran regardless,
  // each capped only by its own, much smaller, per-case `maxCostUsd`. This mirrors
  // `tools/lib/data-review/run.ts`'s `judgeFiles` admission-control pattern (a shared `Budget`
  // plus an `inflight` reservation checked before starting each unit of work, a `budgetExceeded`
  // latch once it is exhausted) rather than `tools/eval-data-review.ts`'s single-threaded
  // `runReview`, since this tool runs its cases concurrently. The reservation per case is a flat,
  // small estimate (matching `run-budget.ts`'s own `DEFAULT_REQUEST_ESTIMATE_USD`) rather than the
  // case's own `maxCostUsd` cap (2 by default): reserving the full per-case cap would make the
  // admission check wildly over-conservative relative to real per-case spend (a few cents to
  // ~$0.15 in practice) and could abort a normal run well before it actually approached
  // `--max-cost`'s default of $40.
  const overallBudget = createBudget(maxCostUsd);
  // Known limitation: this makes the cap "soft", not hard. The admission check only reserves
  // this flat $0.05 per in-flight case, not that case's real (potentially much larger) eventual
  // cost, so once a case is admitted it can finish for more than the reserve -- the enforced
  // total can overshoot `--max-cost` by up to one in-flight case's real cost per worker
  // (confirmed in testing: a $0.30 cap overshot to a noticeably higher actual spend, on the
  // order of 60% over). This is a deliberate tradeoff (see the comment above) to avoid aborting
  // a normal run early, not a bug to fix here -- a future reader relying on `--max-cost` as a
  // hard ceiling should account for this bounded overshoot.
  const ADMISSION_RESERVE_USD = 0.05;
  let inflight = 0;
  let budgetExceeded = false;

  const scores: CaseScore[] = [];
  let index = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = index++;
      if (i >= cases.length) return;
      const c = cases[i]!;

      if (budgetExceeded) {
        const skipped = skippedForOverallBudget(
          c,
          { draftModel, reviewerModel: model },
          maxCostUsd,
        );
        scores[i] = scoreCase(skipped, judgeKind);
        console.error(
          `  ${c.id}: SKIPPED (overall --max-cost $${maxCostUsd.toFixed(2)} exhausted)`,
        );
        continue;
      }
      if (overallBudget.remaining() - inflight < ADMISSION_RESERVE_USD) {
        budgetExceeded = true;
        console.error(
          `eval-submissions: overall --max-cost exhausted before case ${c.id} ` +
            `($${overallBudget.remaining().toFixed(4)} left, $${inflight.toFixed(4)} in flight)`,
        );
        const skipped = skippedForOverallBudget(
          c,
          { draftModel, reviewerModel: model },
          maxCostUsd,
        );
        scores[i] = scoreCase(skipped, judgeKind);
        continue;
      }
      inflight += ADMISSION_RESERVE_USD;
      const result = await runCase(
        scriptRoot,
        c,
        judges,
        judgeKind,
        { draftModel, reviewerModel: model },
        reviewCache,
      );
      inflight -= ADMISSION_RESERVE_USD;
      if (result.error) console.error(`eval-submissions: case ${c.id} errored: ${result.error}`);
      try {
        overallBudget.record(`case:${c.id}`, result.costUsd);
      } catch {
        // The real spend overshot the admission reservation by more than its tolerance (a case
        // can legitimately cost more than `ADMISSION_RESERVE_USD`) -- force-record it anyway so
        // the ledger never under-reports real spend, same pattern `./lib/submission/run.ts` uses
        // for its own shared budget.
        overallBudget.record(`case:${c.id}`, result.costUsd, Number.POSITIVE_INFINITY);
      }
      if (overallBudget.remaining() <= 0) budgetExceeded = true;
      const score = scoreCase(result, judgeKind);
      scores[i] = score;
      console.error(
        `  ${c.id}: expected ${score.expected.outcome}, got ${score.actualOutcome} ` +
          `(${score.correct ? 'OK' : 'MISMATCH'}, $${score.costUsd.toFixed(4)})`,
      );
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const report = buildReport(scores, { judgeKind, model, draftModel });
  const base = `${model}-${judgeKind}`;
  writeJsonAtomic(join(outDir, `${base}.report.json`), report);
  const md = renderReportMarkdown(report);
  writeFileSync(join(outDir, `${base}.report.md`), md);
  console.log(md);
  console.log(`Reports written under ${outDir} (${base}.report.json, ${base}.report.md)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
