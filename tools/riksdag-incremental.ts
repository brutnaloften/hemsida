/**
 * Single-job CI pipeline: ingest newly published Riksdag documents, fetch their text, score them
 * (Jev), judge the high-scoring pairs and their reached laws with the billed Messages API, write
 * evidence/verdicts and plain-Swedish reasoning, and open ONE PR of the result.
 * Renamed and reworked from the earlier, unmerged `tools/score-new-riksdag-documents.ts` (PR #311)
 * to also run the judge/reasoning steps added since: the `api` judge kind behind `--ci-api-billing`,
 * `apply-links --incremental`, `judge-sfs --since`, `write-reasoning --judge api`, and one shared
 * `tools/lib/run-budget.ts` ledger across all three billed steps.
 *
 *   node --experimental-strip-types tools/riksdag-incremental.ts [--term 2026-2030]
 *     [--max-cost <usd>] [--ci-api-billing] [--dry-run] [--skip-cache-restore] [--fake] [--root <dir>]
 *     [--bead <id>]
 *
 * `--max-cost` is REQUIRED unless `--dry-run` is given — this script never falls back to a
 * hardcoded cap. The workflow resolves the cap (dispatch input > `vars.JUDGE_MAX_COST_USD` > 20,
 * `tools/lib/riksdag-incremental.ts`'s `resolveMaxCostUsd`) BEFORE calling this script; the 20 USD
 * fallback lives only in that resolution step, never here.
 *
 * `--dry-run` needs no credentials and touches no real state: it reads the current freshness
 * watermark (local, read only) and prints the plan — window, generated config names, every step it
 * would run — then exits 0 before calling anything else (no `gh`, no cache restore, no ingest, no
 * scoring, no judging). It cannot show real pair/judgement counts, because those only exist after a
 * real (or `--fake`) run actually scores and links.
 *
 * `--fake` is the offline, no-network, no-credentials smoke mode (an "equivalent test harness" run):
 * it skips the `gh pr list` check, cache restore, and the real `ingest-riksdag`/`fetch-riksdag-text`/
 * `ingest-sfs` network calls (the store/text/sfs-store under `--root`'s `tools/out/` must already
 * exist — a test seeds them directly), runs `score.ts --scorer fake`, `link.ts`/`judge-sfs.ts` with
 * judge kind `fake`, skips `write-reasoning` (hemsida-4np.21.6: it has no fake judge kind, so the
 * touched promises keep their mechanical placeholder reasoning instead of a wrong one), and stops
 * after `git commit` — no `git push`, no `gh pr create` (no real remote to push to under a scratch
 * `--root`). `--root <dir>` (default: this repo) is threaded through every path the pipeline itself
 * controls (generated configs, run output, `freshness.json`, `apply-links --root`, `score.ts`/
 * `link.ts`/`judge-sfs.ts`'s `--promises-root`, `link-scores.ts --root`, and every git operation),
 * so a `--fake` run against a scratch git repository never touches this actual repo's tree.
 *
 * Steps (docs/riksdag-linking.md, "CI: the incremental pipeline"):
 *   1. Exit 0, spending nothing, if an open PR labelled `riksdag-incremental` already exists.
 *   2. Restore the `riksdag-text` and `score-cache` archives (skip with `--skip-cache-restore`).
 *   3. Read the previous `riksdag-<term>` freshness watermark; refuse if there is none yet (run the
 *      corpus-wide scoring job once first). Window start = watermark minus the ingest lookback.
 *   4. `ingest-riksdag.ts`, `fetch-riksdag-text.ts`, `score.ts` (Jev, `--dry-run` stops here),
 *      `link-scores.ts` — exactly as in #311.
 *   5. `link-pairs` on a generated copy of `tools/link-configs/ci-incremental-<term>-v1.json`
 *      (`found_by: score:<run>`, `documents_since: <window start>`), `--ci-api-billing --max-cost
 *      <ledger.remaining()>`.
 *   6. `apply-links.ts --incremental` WITHOUT the SFS run — this is what actually WRITES this run's
 *      new `prop` (and `dir`/`sou`/`ds`/`bet`) evidence to the promise files. This has to happen
 *      BEFORE judge-sfs: `judge-sfs.ts` only plans pairs for propositions already present in a
 *      promise's OWN evidence (`tools/lib/sfs-judge.ts`'s `planSfsPairs`), so judging first would
 *      mean no run could ever judge the law behind a proposition this same run just found — no CI
 *      run could ever produce a `fulfilled`/`partially_fulfilled` verdict. (Found in review of the
 *      first version of this pipeline.)
 *   7. `ingest-sfs.ts` (free), then `judge-sfs.ts --judge api --since <window start> --ids <promises
 *      this run's own link results proposed a NEW prop pair for>` — now that step 6 has written that
 *      prop evidence, there is something for it to find.
 *   8. `apply-links.ts --incremental` AGAIN, this time WITH the SFS run, to fold the law judgement
 *      into the verdict. `--touched-out` from steps 6 and 8 are unioned for write-reasoning below.
 *   9. `write-reasoning.ts --judge api --ids-file <touched>` (write-reasoning DOES run in CI, per
 *      decision hemsida-4np.21.1), then `pnpm fmt`.
 *  10. Revert `riksdag-candidates/` on disk, then the staging guard (`assertStagingGuard`): compute
 *      the FULL changed-path set under `src/data/` and `tools/out/` (not just the paths this script
 *      intended to touch) and hard-abort if it contains anything other than a promise file or
 *      `freshness.json`, before any `git add`. The same check runs again against what was actually
 *      staged, after `git add`, so an `-A`-style mistake could never slip past it either.
 *  11. Open ONE PR (`tools/lib/pr.ts`), labelled `riksdag-incremental`, never auto-merged; no PR when
 *      nothing besides `fetchedAt` changed.
 *
 * Recovery (hemsida-4np.21.9): any billed step ending `budget_exceeded`/`incomplete`/`failed` aborts
 * the whole run before step 10 — no commit, no PR either way — and writes a job summary (the GitHub
 * Actions run page, or stderr when `$GITHUB_STEP_SUMMARY` is unset) with each billed step's
 * sent/cached/skipped/remaining counts. `budget_exceeded` exits 0 with a `::warning::` annotation (a
 * capped run is expected, not a red CI failure); `incomplete`/`failed` exit 1. Either way, nothing
 * already judged is lost: link-pairs/judge-sfs/write-reasoning each cache a judgement by a
 * content-addressed key (judge kind, model, template version, prompt) that never folds in the run
 * name, so the NEXT invocation — same window, any `GITHUB_RUN_ID` — only pays for what is still
 * `remaining` above. The CI workflow persists those cache directories (`tools/out/{link-cache,
 * sfs-judge-cache,reasoning-cache,score-cache,sfsr-cache,sfs-store}`) across workflow runs with
 * `actions/cache`, scoped by the committed freshness watermark (it only moves once this run's PR
 * merges, so a recovery run sees the same window). See docs/riksdag-linking.md, "Recovery".
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { changedPathsAt, gitAt, parseNameList } from './lib/pr.ts';
import { defaultManifestPath, loadManifest } from './lib/freshness.ts';
import { createBudget, stepSummarySchema, type StepSummary } from './lib/run-budget.ts';
import {
  assertStagingGuard,
  buildPrBody,
  buildPrTitle,
  interruptedOutcome,
  jobSummaryLines,
  promiseIdsWithNewPropPairs,
  shouldOpenPr,
  type StepReport,
  windowStart,
} from './lib/riksdag-incremental.ts';

// `scriptRoot` locates this script's OWN sibling tools/config files (tools/score.ts,
// tools/link-configs/..., tools/sfs-overrides.json, ...) and is never affected by `--root`.
// `root` is where every path the pipeline itself WRITES is resolved from — freshness.json, generated
// configs, run output, promises, candidates, and every git operation — and defaults to `scriptRoot`
// (an ordinary production run) unless `--root <dir>` points it at a scratch tree (for `--fake`).
const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PR_LABEL = 'riksdag-incremental';

const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2026-2030' },
    bead: { type: 'string', default: 'hemsida-4np.21' },
    'max-cost': { type: 'string' },
    'ci-api-billing': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'skip-cache-restore': { type: 'boolean', default: false },
    fake: { type: 'boolean', default: false },
    root: { type: 'string' },
  },
});
const term = values.term!;
const bead = values.bead!;
const dryRun = values['dry-run']!;
const fake = values.fake!;
const ciApiBilling = values['ci-api-billing']!;
const root = values.root ? resolve(values.root) : scriptRoot;
const today = new Date().toISOString().slice(0, 10);
// Lowercase, no colons/`T` — several generated names (score/link config `name` fields) must match
// `/^[a-z0-9][a-z0-9._-]*$/`.
const stamp = new Date()
  .toISOString()
  .replace(/[:.]/g, '-')
  .replace('T', '-')
  .slice(0, 19)
  .toLowerCase();

if (fake && ciApiBilling) {
  throw new Error(
    '--fake and --ci-api-billing are mutually exclusive (fake runs are never billed)',
  );
}

// --- --dry-run: a plan, not a partial real run. No network, no credentials, no state change. ------
if (dryRun) {
  const manifestPath = defaultManifestPath(root);
  const freshnessId = `riksdag-${term}`;
  const previous = loadManifest(manifestPath).datasets[freshnessId];
  // Checked here too (not just discovered on a real run): a term with no per-term config should
  // fail --dry-run as loudly as a missing watermark, not pass dry-run and only blow up for real.
  const dryRunScoreConfigPath = resolve(
    scriptRoot,
    `tools/score-configs/incremental-${term}-v1.json`,
  );
  const dryRunLinkConfigPath = resolve(
    scriptRoot,
    `tools/link-configs/ci-incremental-${term}-v1.json`,
  );
  const missingConfigs = [dryRunScoreConfigPath, dryRunLinkConfigPath].filter(
    (p) => !existsSync(p),
  );
  console.log(`riksdag-incremental --dry-run (term ${term}, root ${root})`);
  console.log(`1. Check for an open PR labelled "${PR_LABEL}" (gh pr list) — exit if one exists.`);
  console.log(
    '2. Restore the riksdag-text and score-cache archives (unless --skip-cache-restore).',
  );
  if (missingConfigs.length > 0) {
    console.log(
      `REFUSE: missing per-term config file(s) for "${term}": ${missingConfigs.join(', ')} — ` +
        'add them before running the pipeline for this term (docs/riksdag-linking.md, ' +
        '"Bootstrapping a new term").',
    );
  } else if (!previous) {
    console.log(
      `3. REFUSE: no "${freshnessId}" entry in ${manifestPath} yet — run ingest-riksdag.ts --term ` +
        `${term} once first to bootstrap the watermark. (The plan below assumes one exists.)`,
    );
  } else {
    const since = windowStart(previous.latestPeriod);
    console.log(`3. Previous watermark ${previous.latestPeriod} -> window start ${since}.`);
    console.log(
      '4. ingest-riksdag, fetch-riksdag-text, score.ts (jev) since that date, link-scores.',
    );
    console.log('5. link-pairs on a generated ci-incremental config, scoped to this run’s score.');
    console.log('6. apply-links --incremental (no SFS) — writes this run’s new Riksdag evidence.');
    console.log('7. ingest-sfs, then judge-sfs on promises with a NEW prop pair from step 6.');
    console.log('8. apply-links --incremental again, with the SFS run, to fold in law coverage.');
    console.log('9. write-reasoning on the touched promises, then pnpm fmt.');
    console.log('10. Revert riksdag-candidates/, then the staging guard on the full change set.');
    console.log(`11. One PR labelled "${PR_LABEL}", only if a promise or freshness.json changed.`);
  }
  console.log('Dry run: no network call made, no credential needed, no file changed. Exiting 0.');
  process.exit(0);
}

if (values['max-cost'] === undefined) {
  throw new Error(
    'riksdag-incremental: --max-cost is required unless --dry-run (the workflow resolves the cap ' +
      'before calling this script — see resolveMaxCostUsd in tools/lib/riksdag-incremental.ts)',
  );
}
const capUsd = Number(values['max-cost']);
if (!Number.isFinite(capUsd) || capUsd <= 0) {
  throw new Error('--max-cost must be a positive number');
}

function run(cmd: string, args: string[], cwd = scriptRoot): void {
  console.error(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}
function nodeRun(script: string, args: string[] = []): void {
  run('node', ['--experimental-strip-types', resolve(scriptRoot, script), ...args]);
}
/** Reads a `--summary-out` file (tools/lib/run-budget.ts's StepSummary), printing it either way. */
function readSummary(path: string, step: string): StepSummary {
  const summary = stepSummarySchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  console.error(
    `${step}: ${summary.status}, $${summary.cost_usd.toFixed(4)} (${summary.sent} sent, ` +
      `${summary.cached} cached, ${summary.skipped} skipped` +
      (summary.remaining !== undefined ? `, ${summary.remaining} remaining` : '') +
      ')',
  );
  return summary;
}

// One row per billed step actually attempted this run (hemsida-4np.21.9), in order, for the job
// summary of an interrupted run — so a human (or the next run) can see at a glance what is already
// done and what is still left, without reading the raw tool logs.
const stepReports: StepReport[] = [];
function reportOf(step: string, runName: string, summary: StepSummary): StepReport {
  return {
    step,
    run_name: runName,
    status: summary.status,
    sent: summary.sent,
    cached: summary.cached,
    skipped: summary.skipped,
    total: summary.total,
    remaining: summary.remaining,
    cost_usd: summary.cost_usd,
  };
}

/**
 * Thrown by `runBilled` for any non-`complete` step outcome (budget_exceeded, incomplete, failed):
 * the pipeline must abort before step 10 (no commit, no PR either way), but the exit code and
 * annotation differ by `summary.status` — handled once, at the top level, not here.
 */
class BilledStepInterrupted extends Error {
  step: string;
  runName: string;
  summary: StepSummary;
  constructor(step: string, runName: string, summary: StepSummary, cause?: unknown) {
    super(
      `${step} run ${runName} ended with status "${summary.status}" (spent $${summary.cost_usd.toFixed(4)})` +
        (cause ? `: ${cause instanceof Error ? cause.message : String(cause)}` : ''),
      cause ? { cause } : undefined,
    );
    this.name = 'BilledStepInterrupted';
    this.step = step;
    this.runName = runName;
    this.summary = summary;
  }
}

/**
 * Runs a billed step (`node ...args`) and always reads/prints its `--summary-out` afterwards, even
 * when the subprocess itself exits non-zero (link.ts/judge-sfs.ts/write-reasoning.ts exit 1 on a
 * non-`complete` status via `execFileSync`, which throws BEFORE a plain `readSummary` call after it
 * would ever run — the summary file itself is still written, in the sub-tool's own try/finally, so
 * this catches that exact case instead of silently losing the spend visibility on abort). Every
 * attempted step — successful or not — is pushed onto `stepReports` before this returns or throws.
 */
function runBilled(
  args: string[],
  summaryPath: string,
  step: string,
  runName: string,
): StepSummary {
  let summary: StepSummary;
  try {
    run('node', args);
    summary = readSummary(summaryPath, step);
  } catch (err) {
    if (existsSync(summaryPath)) {
      summary = readSummary(summaryPath, step);
      stepReports.push(reportOf(step, runName, summary));
      throw new BilledStepInterrupted(step, runName, summary, err);
    }
    throw err;
  }
  stepReports.push(reportOf(step, runName, summary));
  if (summary.status !== 'complete') {
    throw new BilledStepInterrupted(step, runName, summary);
  }
  return summary;
}

/**
 * Writes the job summary GitHub Actions renders on the run page (`$GITHUB_STEP_SUMMARY`), or prints
 * the same table to stderr when that env var is unset (a local run, or a test). Called only for an
 * interrupted run (budget_exceeded/incomplete/failed): a completed run's PR body already carries
 * the same spend/progress information. The table itself (`jobSummaryLines`) is a pure helper, unit
 * tested in `riksdag-incremental.test.ts`; only the "where to write it" side effect lives here.
 */
function writeJobSummary(reports: readonly StepReport[], outcomeStatus: string): void {
  const text = jobSummaryLines(reports, outcomeStatus).join('\n') + '\n';
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    appendFileSync(summaryPath, text);
  } else {
    console.error(text);
  }
}

// --- 1. Already an open PR for this pipeline? Spend nothing. -----------------------------------
if (!fake) {
  const openPrs = JSON.parse(
    execFileSync('gh', ['pr', 'list', '--label', PR_LABEL, '--state', 'open', '--json', 'number'], {
      cwd: root,
      encoding: 'utf-8',
    }),
  ) as { number: number }[];
  if (openPrs.length > 0) {
    console.error(
      `An open PR labelled "${PR_LABEL}" already exists (#${openPrs.map((p) => p.number).join(', #')}); ` +
        'nothing to do. Spent nothing.',
    );
    process.exit(0);
  }
}

// --- 2. Restore caches, so this run never refetches the corpus from scratch. ------------------
if (!fake && !values['skip-cache-restore']) {
  nodeRun('tools/cache-archive.ts', ['fetch', 'riksdag-text']);
  nodeRun('tools/cache-archive.ts', ['fetch', 'score-cache']);
}

// --- 3. Previous watermark, read before ingest moves it. ---------------------------------------
const manifestPath = defaultManifestPath(root);
const freshnessId = `riksdag-${term}`;
const previous = loadManifest(manifestPath).datasets[freshnessId];
if (!previous) {
  throw new Error(
    `No "${freshnessId}" entry in ${manifestPath} yet, so there is no watermark to score forward ` +
      `from. Run the corpus-wide scoring job once first.`,
  );
}
const since = windowStart(previous.latestPeriod);
console.error(`Previous watermark: ${previous.latestPeriod}; scoring documents dated >= ${since}.`);

// --- 4. Ingest, fetch text, score (Jev), link scores to candidates. See #311. --------------------
if (!fake) {
  nodeRun('tools/ingest-riksdag.ts', ['--term', term]);
  nodeRun('tools/fetch-riksdag-text.ts', ['--term', term]);
}

const scoreTemplatePath = resolve(scriptRoot, `tools/score-configs/incremental-${term}-v1.json`);
const scoreTemplate = JSON.parse(readFileSync(scoreTemplatePath, 'utf8')) as Record<
  string,
  unknown
> & {
  inputs: { documents: Record<string, unknown> };
  budget: { max_cost_usd: number; usd_per_million_tokens: number };
};
if (!fake && scoreTemplate.scorer && (scoreTemplate.scorer as { kind: string }).kind !== 'jev') {
  // Belt and suspenders: this pipeline must never run anything but the jev scorer unattended.
  throw new Error(
    `${scoreTemplatePath} must use the jev scorer kind in CI, got ${JSON.stringify(scoreTemplate.scorer)}`,
  );
}
const scoreRunName = `incremental-${term}-${stamp}`;
const generatedScoreConfig = {
  ...scoreTemplate,
  name: scoreRunName,
  inputs: { ...scoreTemplate.inputs, documents: { ...scoreTemplate.inputs.documents, since } },
};
const generatedConfigDir = resolve(root, 'tools/out/score-configs-generated');
mkdirSync(generatedConfigDir, { recursive: true });
const generatedScoreConfigPath = resolve(generatedConfigDir, `${scoreRunName}.json`);
writeFileSync(generatedScoreConfigPath, JSON.stringify(generatedScoreConfig, null, 2));
console.error(`Generated scoring config: ${generatedScoreConfigPath}`);

const scoreOutDir = resolve(root, 'tools/out');
const scoreArgs = [
  generatedScoreConfigPath,
  '--store-file',
  resolve(scoreOutDir, 'riksdag-store', `${term}.json`),
  '--cache-dir',
  resolve(scoreOutDir, 'score-cache'),
  '--runs-dir',
  resolve(scoreOutDir, 'runs'),
  '--text-dir',
  resolve(scoreOutDir, 'riksdag-text'),
  '--promises-root',
  root,
  ...(fake ? ['--scorer', 'fake'] : []),
];
run('node', [
  '--max-old-space-size=4096',
  '--experimental-strip-types',
  resolve(scriptRoot, 'tools/score.ts'),
  ...scoreArgs,
]);
const scoreRunActualName = fake ? `${scoreRunName}-fake` : scoreRunName;
const scoreManifest = JSON.parse(
  readFileSync(resolve(scoreOutDir, 'runs', scoreRunActualName, 'manifest.json'), 'utf8'),
) as { status: string };
if (scoreManifest.status !== 'complete') {
  throw new Error(
    `Score run ${scoreRunActualName} did not complete (status: ${scoreManifest.status}). Nothing ` +
      'was linked, judged or opened as a PR; investigate and re-run (results already sent are cached).',
  );
}

nodeRun('tools/link-scores.ts', [
  '--run',
  scoreRunActualName,
  '--term',
  term,
  '--store',
  resolve(scoreOutDir, 'riksdag-store', `${term}.json`),
  '--results',
  resolve(scoreOutDir, 'runs', scoreRunActualName, 'results.json'),
  '--root',
  root,
]);

// --- The shared CI budget: link-pairs, judge-sfs and write-reasoning each get remaining(). --------
const budget = createBudget(capUsd);

// Steps 5-11 (hemsida-4np.21.9): any billed step ending budget_exceeded/incomplete/failed throws a
// BilledStepInterrupted, caught below — no commit, no PR either way, but the exit code and
// annotation differ by status (budget_exceeded exits 0 with a warning; incomplete/failed exit 1).
try {
  // --- 5. Judge the candidates (link-pairs). -------------------------------------------------------
  const linkTemplatePath = resolve(scriptRoot, `tools/link-configs/ci-incremental-${term}-v1.json`);
  const linkTemplate = JSON.parse(readFileSync(linkTemplatePath, 'utf8')) as Record<
    string,
    unknown
  > & { inputs: { pairs: Record<string, unknown> } };
  const linkRunName = `${term}-${since}-${process.env.GITHUB_RUN_ID ?? 'local'}`;
  const generatedLinkConfig = {
    ...linkTemplate,
    name: linkRunName,
    judge: fake ? { kind: 'fake', model: 'fake' } : linkTemplate.judge,
    inputs: {
      ...linkTemplate.inputs,
      pairs: {
        ...linkTemplate.inputs.pairs,
        found_by: `score:${scoreRunActualName}`,
        documents_since: since,
      },
    },
  };
  const generatedLinkConfigPath = resolve(generatedConfigDir, `${linkRunName}-link.json`);
  writeFileSync(generatedLinkConfigPath, JSON.stringify(generatedLinkConfig, null, 2));

  const linkSummaryPath = resolve(scoreOutDir, `${linkRunName}-link-summary.json`);
  const linkSummary = runBilled(
    [
      '--experimental-strip-types',
      resolve(scriptRoot, 'tools/link.ts'),
      generatedLinkConfigPath,
      ...(fake ? [] : ciApiBilling ? ['--ci-api-billing'] : []),
      '--max-cost',
      String(budget.remaining()),
      '--summary-out',
      linkSummaryPath,
      '--cache-dir',
      resolve(scoreOutDir, 'link-cache'),
      '--runs-dir',
      resolve(scoreOutDir, 'link-runs'),
      '--text-dir',
      resolve(scoreOutDir, 'riksdag-text'),
      '--promises-root',
      root,
    ],
    linkSummaryPath,
    'link-pairs',
    linkRunName,
  );
  budget.record('link-pairs', linkSummary.cost_usd);
  const linkResultsPath = resolve(scoreOutDir, 'link-runs', linkRunName, 'results.json');
  const linkResults = JSON.parse(readFileSync(linkResultsPath, 'utf8')) as {
    results: { promise_id: string; document_id: string; proposed: boolean }[];
  };

  // A scratch `--root` (used by --fake) is never a real clone of `origin/main`, so there is nothing
  // sensible to diff verdict history against except its own initial commit (HEAD before this run).
  const baseRef = fake ? 'HEAD' : 'origin/main';

  function applyLinks(touchedOutPath: string, sfs?: { store: string; run: string }): void {
    nodeRun('tools/apply-links.ts', [
      '--root',
      root,
      '--run',
      linkRunName,
      '--term',
      term,
      '--today',
      today,
      '--base-ref',
      baseRef,
      '--incremental',
      '--touched-out',
      touchedOutPath,
      ...(sfs
        ? [
            '--sfs-store',
            sfs.store,
            '--sfs-run',
            sfs.run,
            '--sfs-overrides',
            resolve(scriptRoot, 'tools/sfs-overrides.json'),
          ]
        : []),
    ]);
  }
  function readTouched(path: string): string[] {
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as string[]) : [];
  }

  // --- 6. Evidence and verdicts, FIRST pass, WITHOUT the SFS run. ----------------------------------
  // This writes this run's new prop/dir/sou/ds/bet evidence. It has to run before judge-sfs: judge-sfs
  // only plans pairs for propositions already present in a promise's OWN evidence, so a new prop pair
  // this run just proposed is invisible to it until apply-links has written that evidence to disk.
  const touchedPath1 = resolve(scoreOutDir, `${linkRunName}-touched-1.json`);
  applyLinks(touchedPath1);
  const touched1 = readTouched(touchedPath1);

  // --- 7. SFS: ingest (free, skipped under --fake), then judge only promises with a NEW prop pair. ---
  if (!fake) nodeRun('tools/ingest-sfs.ts', ['--term', term]);
  const storePath = resolve(scoreOutDir, 'riksdag-store', `${term}.json`);
  const store = JSON.parse(readFileSync(storePath, 'utf8')) as {
    documents: Record<string, { doktyp: string; datum: string }>;
  };
  const sfsIds = promiseIdsWithNewPropPairs(
    linkResults.results,
    (dokId) => store.documents[dokId]?.doktyp,
  );

  const sfsRunName = `${linkRunName}-sfs`;
  let sfsResultsPath: string | undefined;
  let sfsPairsJudged = 0;
  if (sfsIds.length > 0) {
    const sfsSummaryPath = resolve(scoreOutDir, `${sfsRunName}-summary.json`);
    const sfsSummary = runBilled(
      [
        '--experimental-strip-types',
        resolve(scriptRoot, 'tools/judge-sfs.ts'),
        '--term',
        term,
        '--since',
        since,
        '--ids',
        sfsIds.join(','),
        '--name',
        sfsRunName,
        '--judge',
        fake ? 'fake' : 'api',
        ...(fake ? [] : ciApiBilling ? ['--ci-api-billing'] : []),
        '--max-cost',
        String(budget.remaining()),
        '--summary-out',
        sfsSummaryPath,
        '--out-dir',
        scoreOutDir,
        '--promises-root',
        root,
      ],
      sfsSummaryPath,
      'judge-sfs',
      sfsRunName,
    );
    budget.record('judge-sfs', sfsSummary.cost_usd);
    sfsPairsJudged = sfsSummary.sent + sfsSummary.cached;
    sfsResultsPath = resolve(scoreOutDir, 'sfs-judge-runs', sfsRunName, 'results.json');
  } else {
    console.error('No promise proposed a new prop pair this run; skipping judge-sfs.');
  }

  // --- 8. Evidence and verdicts, SECOND pass, now WITH the SFS run: folds law coverage in. -----------
  const touchedPath2 = resolve(scoreOutDir, `${linkRunName}-touched-2.json`);
  let touched2: string[] = [];
  if (sfsResultsPath) {
    applyLinks(touchedPath2, {
      store: resolve(scoreOutDir, 'sfs-store', `${term}.json`),
      run: sfsResultsPath,
    });
    touched2 = readTouched(touchedPath2);
  }
  const touchedIds = [...new Set([...touched1, ...touched2])].sort();

  // --- Verdict transitions for the PR body: base (before this run) vs the file apply-links just wrote,
  // read from the actual working tree — NOT from a git ref, since nothing has been committed yet. -----
  const verdictFromBase = (id: string): string | undefined => {
    try {
      const text = gitAt(root, 'show', `${baseRef}:src/data/${term}/promises/${id}.json`);
      return (JSON.parse(text) as { verdict?: { value?: string } }).verdict?.value;
    } catch {
      return undefined;
    }
  };
  const verdictOnDisk = (id: string): string | undefined => {
    try {
      const text = readFileSync(resolve(root, 'src/data', term, 'promises', `${id}.json`), 'utf8');
      return (JSON.parse(text) as { verdict?: { value?: string } }).verdict?.value;
    } catch {
      return undefined;
    }
  };
  const transitions = touchedIds
    .map((id) => ({
      id,
      from: verdictFromBase(id) ?? 'unassessed',
      to: verdictOnDisk(id) ?? 'unassessed',
    }))
    .filter((t) => t.from !== t.to);

  // --- 9. Plain-Swedish reasoning for the touched promises, then pnpm fmt. --------------------------
  if (!fake && touchedIds.length > 0) {
    const touchedPath = resolve(scoreOutDir, `${linkRunName}-touched.json`);
    writeFileSync(touchedPath, JSON.stringify(touchedIds));
    const reasoningSummaryPath = resolve(scoreOutDir, `${linkRunName}-reasoning-summary.json`);
    const reasoningSummary = runBilled(
      [
        '--experimental-strip-types',
        resolve(scriptRoot, 'tools/write-reasoning.ts'),
        '--run',
        linkRunName,
        '--term',
        term,
        '--ids-file',
        touchedPath,
        '--judge',
        'api',
        ...(ciApiBilling ? ['--ci-api-billing'] : []),
        '--max-cost',
        String(budget.remaining()),
        '--summary-out',
        reasoningSummaryPath,
      ],
      reasoningSummaryPath,
      'write-reasoning',
      linkRunName,
    );
    budget.record('write-reasoning', reasoningSummary.cost_usd);
    run('pnpm', ['fmt'], root);
  } else if (fake && touchedIds.length > 0) {
    console.error(
      '--fake: skipping write-reasoning (no fake judge kind exists for it); the touched promises ' +
        'keep their mechanical placeholder reasoning.',
    );
  }

  // --- 10. Revert candidates, then the staging guard: the single most important correctness check. ---
  // Two separate git operations, because a candidate file link-scores just created for a promise with
  // no earlier candidates is UNTRACKED — `git checkout --` only restores a tracked file's committed
  // content, it does nothing for a new untracked one (and errors if the path matches no tracked file
  // at all); `git clean -fd` is what removes that. Both are best-effort: either can legitimately find
  // nothing to do (a run that only modified already-tracked candidates, or only added new ones).
  const candidatesPath = `src/data/${term}/riksdag-candidates`;
  try {
    gitAt(root, 'checkout', '--', candidatesPath);
  } catch {
    // No tracked candidate changes to revert.
  }
  try {
    gitAt(root, 'clean', '-fd', '--', candidatesPath);
  } catch {
    // No untracked candidate files to remove.
  }

  // The FULL change set under `src/data` — not just the promise files this run meant to touch — so a
  // bug anywhere upstream that also left a `riksdag-candidates/` file dirty (the revert above is
  // best-effort: it silently does nothing when there is nothing to revert) is caught here, not just by
  // the belt-and-suspenders re-check after `git add` below. `tools/out/` is excluded on purpose: it is
  // gitignored in this repo, so it is never part of `changedPathsAt`'s tracked-or-untracked result
  // anyway, and scoping to it would make the guard depend on a `.gitignore` existing at `--root`.
  const allChanged = changedPathsAt(root, ['src/data']);

  assertStagingGuard(allChanged);

  // A run that ingests nothing new still bumps `fetchedAt`; that alone, with no promise file changed
  // AND no actual advance of the watermark's `latestPeriod`, is never worth a PR
  // (`tools/score-new-riksdag-documents.ts`, PR #311). But a run that found nothing to judge still
  // needs to move `latestPeriod` forward, or the window this pipeline scores from next time never
  // grows and the site's Riksdag freshness date goes stale forever on every quiet run — so PR #311's
  // gating is "a promise changed OR the watermark period itself advanced", not "a promise changed".
  const promiseChanges = allChanged.filter((p) => p.includes('/promises/'));
  const after = loadManifest(manifestPath).datasets[freshnessId];
  const watermarkAdvanced = Boolean(after && after.latestPeriod !== previous.latestPeriod);
  if (!shouldOpenPr({ promiseChanged: promiseChanges.length > 0, watermarkAdvanced })) {
    console.error('No promise changes and the watermark did not advance; no PR to open.');
    try {
      gitAt(root, 'checkout', '--', 'src/data/freshness.json');
    } catch {
      // Best-effort; nothing downstream depends on this succeeding.
    }
    process.exit(0);
  }

  // --- 11. One PR for the whole run. -----------------------------------------------------------------
  const spend = budget.summary().entries.map((e) => ({ step: e.step, cost_usd: e.cost_usd }));
  const title = buildPrTitle({ windowStart: since, windowEnd: today });
  const body = buildPrBody({
    bead,
    term,
    windowStart: since,
    windowEnd: today,
    previousWatermark: previous.latestPeriod,
    documentsIngested: Object.values(store.documents).filter((d) => d.datum >= since).length,
    linkPairsJudged: linkResults.results.length,
    sfsPairsJudged,
    transitions,
    spend,
    capUsd,
    changedPaths: allChanged,
  });

  const branch = `data/riksdag-incremental-${term}-${stamp}`;
  const baseBranch = gitAt(root, 'rev-parse', '--abbrev-ref', 'HEAD');
  gitAt(root, 'checkout', '-B', branch);
  try {
    gitAt(root, 'add', '--', ...allChanged);
    // Re-check exactly what was staged, not just what this run intended to add: a bug upstream that
    // also dirtied something outside the allow-list must never slip through via `git add -A` drift.
    assertStagingGuard(parseNameList(gitAt(root, 'diff', '--cached', '--name-only')));
    gitAt(root, 'commit', '-m', title);
    if (fake) {
      console.error(
        `--fake: committed on scratch branch ${branch} (not pushed, no PR). Would-be PR title: ${title}`,
      );
      console.error(body);
    } else {
      gitAt(root, 'push', '-u', 'origin', branch);
      try {
        execFileSync('gh', ['label', 'create', PR_LABEL, '--color', '0E8A16', '--force'], {
          cwd: root,
          stdio: 'ignore',
        });
      } catch {
        // Best-effort: an existing label (or no `gh` label-admin rights) must never block the PR.
      }
      const pr = execFileSync(
        'gh',
        ['pr', 'create', '--title', title, '--body', body, '--label', PR_LABEL],
        { cwd: root, encoding: 'utf-8' },
      ).trim();
      console.error(`PR: ${pr}`);
    }
  } finally {
    try {
      gitAt(root, 'checkout', baseBranch);
    } catch {
      // Best-effort cleanup; don't mask a real failure above.
    }
  }
} catch (err) {
  if (err instanceof BilledStepInterrupted) {
    writeJobSummary(stepReports, err.summary.status);
    const outcome = interruptedOutcome(err.step, err.runName, err.summary.status);
    console.error(outcome.annotation);
    process.exit(outcome.exitCode);
  }
  throw err;
}
