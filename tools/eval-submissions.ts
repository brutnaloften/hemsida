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
import {
  buildReport,
  loadCase,
  renderReportMarkdown,
  runCase,
  scoreCase,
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
    throw new Error('--max-cost and --concurrency must be positive numbers');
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

  console.log(`eval-submissions: ${cases.length} case(s) with ${judgeKind}/${model}...`);

  const scores: CaseScore[] = [];
  let index = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = index++;
      if (i >= cases.length) return;
      const c = cases[i]!;
      const result = await runCase(
        scriptRoot,
        c,
        judges,
        judgeKind,
        { draftModel, reviewerModel: model },
        reviewCache,
      );
      if (result.error) console.error(`eval-submissions: case ${c.id} errored: ${result.error}`);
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
