/**
 * Single-job CI pipeline: ingest newly published Riksdag documents, fetch their text, score them
 * (Jev), judge the high-scoring pairs and their reached laws with the billed Messages API, write
 * evidence/verdicts and plain-Swedish reasoning, and open ONE PR of the result.
 * Renamed and reworked from the earlier, unmerged `tools/score-new-riksdag-documents.ts` (PR #311)
 * to also run the judge/reasoning steps added since: the `api` judge kind behind `--ci-api-billing`,
 * `apply-links --incremental`, `judge-sfs --since`, `write-reasoning --judge api`, and one shared
 * `tools/lib/run-budget.ts` ledger across all three billed steps. It also writes the decision files
 * (hemsida-5l60.6), free of charge.
 *
 *   node --experimental-strip-types tools/riksdag-incremental.ts [--term 2026-2030]
 *     [--max-cost <usd>] [--analysis-max-cost <usd>] [--ci-api-billing] [--dry-run]
 *     [--skip-cache-restore] [--fake] [--root <dir>] [--bead <id>]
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
 * exist — a test seeds them directly), and runs `score.ts`/`link.ts`/`judge-sfs.ts`/`write-reasoning.ts`
 * with judge kind `fake` (hemsida-hmf2 added `write-reasoning.ts`'s: `createFakeReasoningJudge` in
 * `tools/lib/write-reasoning.ts`, deterministic and never billed), then stops after `git commit` — no
 * `git push`, no `gh pr create` (no real remote to push to under a scratch `--root`). `--root <dir>`
 * (default: this repo) is threaded through every path the pipeline itself controls (generated
 * configs, run output, `freshness.json`, `apply-links --root`, `score.ts`/`link.ts`/`judge-sfs.ts`'s
 * `--promises-root`, `link-scores.ts --root`, and every git operation), so a `--fake` run against a
 * scratch git repository never touches this actual repo's tree.
 *
 * Steps (docs/riksdag-linking.md, "CI: the incremental pipeline"):
 *   1. Exit 0, spending nothing, if an open PR labelled `riksdag-incremental` already exists, with a
 *      `::warning::` and a job summary naming the PR and how long it has been open.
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
 *      prop evidence, there is something for it to find. Plus `--laws <keys>` (hemsida-8acj): laws new to the
 *      SFS store since the last merged run (a ledger committed as src/data/<term>/sfs-considered-laws.json), judged for every
 *      promise whose already linked proposition reaches them, so a law issued after an earlier run
 *      linked its proposition is not missed.
 *   8. `apply-links.ts --incremental` AGAIN, this time WITH the SFS run, to fold the law judgement
 *      into the verdict. `--touched-out` from steps 6 and 8 are unioned for write-reasoning below.
 *   9. `write-reasoning.ts --judge api --ids-file <touched + pending> --skipped-out <pending file>`
 *      (write-reasoning DOES run in CI, per decision hemsida-4np.21.1), then `pnpm fmt`. The ids-file
 *      is this run's own `touched` union with `src/data/<term>/reasoning-pending.json` — the
 *      AUTHORITATIVE list of promises still on apply-links' mechanical placeholder, read back from
 *      write-reasoning's own prior `--skipped-out` report rather than re-derived by scanning promise
 *      content (hemsida-hmf2: scanning the reasoning text for a
 *      designation substring false-positived on real, already-written AI reasoning that happens to
 *      cite a designation for an unrelated reason). The file is overwritten after every write-reasoning
 *      call with whatever it reports is STILL pending, so a promise write-reasoning alone failed to
 *      finish keeps being retried on later runs — `apply-links --touched-out` only lists promises IT
 *      changed, so relying on that alone would mean it is never retried once its evidence stops
 *      changing (the bead's motivating case: 2 of 45 promises, every later run since).
 *  9b. (hemsida-jpgr, docs/design/analys-page.md) Only while the term runs: `write-analysis.ts
 *      --sections progress` on the promises this run changed or wrote reasoning for, less those still
 *      on placeholder reasoning (`analysisStepIds`), under `budget.remaining()`: it writes the Klart /
 *      Återstår lists where they are missing-but-eligible or stale and skips promises whose lists are
 *      current. Then `write-analysis.ts --stale-only` on the same promises rewrites an `analysis` that
 *      exists and went stale, under its OWN cap `--analysis-max-cost` (default 0: off; the workflow
 *      resolves it with `resolveAnalysisMaxCostUsd`), never more than the shared budget has left. When a
 *      cap stops either, the field stays stale, which the site treats as absent; neither step holds
 *      the watermark back. Any error in either (write-analysis crashing, a `failed` summary) is
 *      recorded as `incomplete` and never loses the run. A promise whose evidence has no text in CI
 *      (`--doc-text-dir`, no `--allow-missing-text`) gets no list and makes the step `incomplete`.
 *      No promise nobody touched ever gets a list (no backfill). Then `pnpm fmt`.
 *  9c. (hemsida-5l60.6) Refresh the most recently ended term (its decisions still get laws):
 *      `ingest-riksdag --doktyp prop,bet`, `fetch-riksdag-text --types bet` and `ingest-sfs`, under
 *      one time limit (shorter when the run is already long), then `build-decisions.ts --keep-published` for that term and `--term`. No
 *      model, no cost. A failure is recorded as `incomplete` and never loses the run. Then
 *      `refresh-repeals.ts` rereads the register pages of 400 of the base acts in the decision files of
 *      all terms (1 request/s) and writes their repeal dates. `ingest-chamber-votes.ts` writes the
 *      prime minister votes and declarations of no confidence of the same terms (hemsida-w7hx).
 *  9d. (hemsida-5l60.25) `ingest-motions.ts` for the same terms (offline under `--fake`): motion
 *      files for new motions of the decisions and new `mot` evidence, answers and points for those
 *      awaiting them. Bounded requests; a failure is `incomplete` and never loses the run.
 *  9e. (hemsida-5l60.12) Decision texts, after the decision files they are written from: headlines
 *      (`write-decision-texts.ts`) for linked decisions and stored texts without a current one,
 *      newest first, at most MAX_HEADLINES_PER_RUN, under what is left of `--analysis-max-cost`
 *      (0: off) and of the shared budget, each approved by a second model before it is written; the rewrite in 9b leaves `decisionTextReserveUsd` of that
 *      cap for it. Any failure is `incomplete`, never loses the run or holds the watermark back, and
 *      a file that fails `decisionTextProblem` is put back.
 *  9f. (hemsida-5l60.19) Reverse check (`reverse-check.ts`): the run term's contested bills that have
 *      no linked promise and are not yet recorded, at most MAX_REVERSE_CHECKS_PER_RUN, judged against
 *      their 8 closest promises under at most REVERSE_CHECK_MAX_COST_USD of what the shared budget has
 *      left; findings are applied and worded, the rest recorded in decisions-checked-unlinked.json.
 *      Only the run's own term, so a PR never changes two terms' promises (the review's freshness
 *      check takes its term from the changed promise files). A failure is `incomplete`. Then, always
 *      and free, record entries whose decision has got a promise are dropped.
 *  10. Revert `riksdag-candidates/` on disk, then the staging guard (`assertStagingGuard`): compute
 *      the FULL changed-path set under `src/data/` and `tools/out/` (not just the paths this script
 *      intended to touch) and hard-abort if it contains anything other than a promise file or
 *      `freshness.json`, before any `git add`. The same check runs again against what was actually
 *      staged, after `git add`, so an `-A`-style mistake could never slip past it either.
 *  11. Open ONE PR (`tools/lib/pr.ts`), labelled `riksdag-incremental`, never auto-merged; no PR when
 *      nothing besides `fetchedAt` changed (a decision file alone is enough for a PR).
 *
 * Recovery (hemsida-4np.21.9, revised by hemsida-hmf2): a billed step ending `failed` — a genuine
 * unrecovered error, not a budget cap or an exhausted validator — still aborts the whole run before
 * step 10: nothing it judged or wrote is committed, and the run exits 1. The free decision and motion
 * files are not lost with it (hemsida-xuhh): after putting `src/data` back, the run builds them (9c,
 * 9d, after ingest-sfs for the term if step 7 was not reached) and opens a PR with those files only,
 * which the review job merges like any other. The same happens when anything from scoring (in step 4)
 * up to 9c throws; a failure in steps 1-3, `ingest-riksdag` or `fetch-riksdag-text` ends the run with
 * no PR at all. A step reporting `failed` includes one
 * whose own finalizing write (its results/manifest file, or — for write-reasoning — a promise file
 * itself) throws partway through; `link.ts`/`judge-sfs.ts`/`write-reasoning.ts` all force `failed` in
 * that case rather than keep reporting whatever judging status they had reached, so a caller never
 * treats a results file that failed to write as a usable partial result. `budget_exceeded` and
 * `incomplete` (the cost cap, or transient API errors/validator exhaustion that exhausted their
 * retries) do NOT abort any more: the pipeline reads whatever that step DID judge/write before it
 * stopped — its results/output files are written regardless of final status — and carries it through
 * the remaining steps (apply-links, write-reasoning, commit) instead of discarding already-paid-for,
 * already-safe-to-publish work. `budget.remaining()` still caps what a later step is handed; once it
 * reaches zero the pipeline skips that step outright rather than calling it with a doomed `--max-cost`.
 * A run that ends up with nothing to commit (its capped/incomplete step produced zero usable results)
 * still opens no PR, per the usual `shouldOpenPr` guard, and exits 0 only if every partial step was
 * `budget_exceeded` (an uncommitted `incomplete` still exits 1 — nothing was gained, so it stays a
 * real CI signal). A run that DOES commit partial progress also NEVER advances the freshness
 * watermark's `latestPeriod` (`src/data/freshness.json` is reverted before staging, same as the
 * no-op-PR path) — its capped/incomplete step's unfinished candidates live inside the window
 * `[windowStart, latestPeriod)`, so moving `latestPeriod` forward now would mean a LATER run's window
 * starts after them and they are never revisited. Either way — committed or not — a job summary (the
 * GitHub Actions run page, or stderr when `$GITHUB_STEP_SUMMARY` is unset) lists each billed step's
 * sent/cached/skipped/remaining counts, and a committed partial run says so in its PR body too
 * (`jobSummaryLines`/`buildPrBody`, `committed: true`). `budget_exceeded` and a committed `incomplete`
 * exit 0 with a `::warning::` annotation (a capped or partially-finished-but-published run is
 * expected, not a red CI failure); only an UNCOMMITTED `incomplete` or any `failed` step exits 1.
 * Nothing already judged is ever lost either way: link-pairs/judge-sfs/write-reasoning each cache a
 * judgement by a content-addressed key (judge kind, model, template version, prompt) that never folds
 * in the run name. BUT because this script refuses to start a second run while a `riksdag-incremental`
 * PR is still open (step 1) and a partial run never advances the watermark, "re-run to continue from
 * the cache" only becomes true once this PR is merged OR closed — the annotations and job summary say
 * so explicitly. The CI workflow persists those cache directories (`tools/out/{link-cache,
 * sfs-judge-cache,reasoning-cache,score-cache,sfsr-cache,sfs-store}`) across workflow runs with
 * `actions/cache`. See docs/riksdag-linking.md, "Recovery".
 */
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { changedPathsAt, gitAt, parseNameList } from './lib/pr.ts';
import { defaultManifestPath, loadManifest } from './lib/freshness.ts';
import {
  defaultCompletenessPath,
  loadCompleteThrough,
  shouldAdvanceCompleteness,
  writeCompleteThrough,
} from './lib/reasoning-completeness.ts';
import { decisionTextProblem } from './lib/decision-texts/validate.ts';
import {
  decisionsOfPromises,
  loadAnalysisData,
  selectDecisions,
} from './lib/decision-analysis/data.ts';
import { createBudget, stepSummarySchema, type StepSummary } from './lib/run-budget.ts';
import {
  aggregateStatus,
  analysisStepIds,
  ANALYSIS_STEP,
  assertStagingGuard,
  isTermRunning,
  PROGRESS_STEP,
  buildFreeFilesPrBody,
  buildPrBody,
  buildPrTitle,
  DECISIONS_STEP,
  decisionTextReserveUsd,
  githubOutputLines,
  HEADLINES_STEP,
  DECISION_ANALYSIS_STEP,
  MAX_DECISION_ANALYSES_PER_RUN,
  MAX_HEADLINES_PER_RUN,
  interruptedOutcome,
  jobSummaryLines,
  lastEndedTerm,
  MOTIONS_STEP,
  subprocessTimeoutMs,
  advanceConsideredLaws,
  consideredLawsPath,
  consideredLawsSchema,
  newlyIssuedLaws,
  openPrSkipReport,
  type OpenPr,
  parsePrNumberFromGhPrCreateOutput,
  promiseIdsWithNewPropPairs,
  MAX_REVERSE_CHECKS_PER_RUN,
  REVERSE_CHECK_MAX_COST_USD,
  REVERSE_CHECK_STEP,
  shouldHoldBackWatermark,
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
    'analysis-max-cost': { type: 'string', default: '0' },
    'ci-api-billing': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'skip-cache-restore': { type: 'boolean', default: false },
    fake: { type: 'boolean', default: false },
    'decision-analyses': { type: 'boolean', default: false },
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

/** The terms whose decision files a run writes: the one it runs for and the last ended one. */
const endedTerm = lastEndedTerm(today);
const decisionTerms = [...new Set([endedTerm, term])].sort();
/** All three network steps that refresh the ended term, together. */
const ENDED_TERM_REFRESH_TIMEOUT_MS = 20 * 60 * 1000;
/** 400 register pages at one a second, with room for slow answers. */
const REPEAL_REFRESH_TIMEOUT_MS = 12 * 60 * 1000;
/** Requests to data.riksdagen.se one run spends on motions, at one a second; the rest wait. */
const MOTION_MAX_REQUESTS = 500;
const MOTION_TIMEOUT_MS = 12 * 60 * 1000;
const DECISION_TEXT_TIMEOUT_MS = 5 * 60 * 1000;
const REVERSE_CHECK_TIMEOUT_MS = 5 * 60 * 1000;
const DECISION_ANALYSIS_TIMEOUT_MS = 5 * 60 * 1000;
/** No decision text step runs past this much of the whole run: the commit comes after it. */
const DECISION_TEXT_END_MS = 80 * 60 * 1000;
/** The writers of step 9e, each under what the one before it left. Later texts are added here. */
const DECISION_TEXT_WRITERS = [
  {
    step: HEADLINES_STEP,
    script: 'tools/write-decision-texts.ts',
    args: ['--limit', String(MAX_HEADLINES_PER_RUN)],
  },
];
/** The refresh never runs past this much of the whole run: the commit comes after it, inside the
 * workflow step's own 85-minute timeout. */
const ENDED_TERM_REFRESH_END_MS = 75 * 60 * 1000;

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
    console.log(
      '7. ingest-sfs, then judge-sfs on promises with a NEW prop pair from step 6, plus every ' +
        'promise a law new since the last merged run reaches (src/data/<term>/sfs-considered-laws.json).',
    );
    console.log('8. apply-links --incremental again, with the SFS run, to fold in law coverage.');
    console.log(
      '8b. judge-contrary: the bet/sfs entries this run linked, tested against the same parties’ ' +
        'other promises on the topic; may set broken (strictly reviewed).',
    );
    console.log('9. write-reasoning on the touched promises.');
    const analysisCapText = values['analysis-max-cost']!;
    console.log(
      isTermRunning(term, today)
        ? '9b. write-analysis --sections progress on the touched promises (Klart / Återstår lists, ' +
            'where missing-but-eligible or stale) under the shared cap, then write-analysis ' +
            `--stale-only on their stale analyses under --analysis-max-cost $${analysisCapText}` +
            (Number(analysisCapText) > 0 ? '' : ' (off: stale analyses stay stale)') +
            '; then pnpm fmt.'
        : `9b. Skipped: term ${term} has ended, so no progress lists or analyses are written; then pnpm fmt.`,
    );
    console.log(
      `9c. Decision files (build-decisions --keep-published and ingest-chamber-votes, free) for ` +
        `${decisionTerms.join(' and ')}` +
        (endedTerm === term
          ? '.'
          : `, after ingest-riksdag, fetch-riksdag-text and ingest-sfs for the ended term ${endedTerm}.`),
    );
    console.log(
      `9d. Motion files (ingest-motions, free) for ${decisionTerms.join(' and ')}, at most ` +
        `${MOTION_MAX_REQUESTS} requests.`,
    );
    console.log(
      Number(analysisCapText) > 0
        ? `9e. write-decision-texts: headlines for at most ${MAX_HEADLINES_PER_RUN} decisions without ` +
            'a current one, newest first, under what is left of --analysis-max-cost.'
        : '9e. Skipped: --analysis-max-cost is 0, so no decision texts are written.',
    );
    console.log(
      `9f. reverse-check: at most ${MAX_REVERSE_CHECKS_PER_RUN} contested decisions of ${term} with no ` +
        `linked promise, under at most $${REVERSE_CHECK_MAX_COST_USD} of the shared cap.`,
    );
    console.log(
      !values['decision-analyses']
        ? '9g. Skipped: decision analyses are off (no --decision-analyses).'
        : Number(analysisCapText) > 0
          ? `9g. write-decision-analysis: at most ${MAX_DECISION_ANALYSES_PER_RUN} touched or out-of-date ` +
            'analyses of linked decisions, last, under what is left of --analysis-max-cost.'
          : '9g. Skipped: --analysis-max-cost is 0, so no decision analyses are written.',
    );
    console.log('10. Revert riksdag-candidates/, then the staging guard on the full change set.');
    console.log(
      `11. One PR labelled "${PR_LABEL}", only if a promise, a decision or motion file or freshness.json changed.`,
    );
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
const analysisCapUsd = Number(values['analysis-max-cost']);
if (!Number.isFinite(analysisCapUsd) || analysisCapUsd < 0) {
  throw new Error('--analysis-max-cost must be a non-negative number');
}

function run(cmd: string, args: string[], cwd = scriptRoot, timeout?: number): void {
  console.error(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit', timeout });
}
function nodeRun(script: string, args: string[] = []): void {
  run('node', ['--experimental-strip-types', resolve(scriptRoot, script), ...args]);
}
function ingestSfsArgs(sfsTerm: string, storeFile: string): string[] {
  return ['--term', sfsTerm, ...(existsSync(storeFile) ? ['--refresh'] : [])];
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
 * Thrown by `runBilled` ONLY for a `failed` step outcome (hemsida-hmf2) — a genuine unrecovered
 * error, never `budget_exceeded`/`incomplete`, which `runBilled` now returns normally so the pipeline
 * can carry their partial results through to a commit. The pipeline must abort before step 10 (no
 * commit, no PR either way) on `failed`; the exit code and annotation are handled once, at the top
 * level, not here.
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
 *
 * Returns the summary normally for `complete`, `budget_exceeded` AND `incomplete` (hemsida-hmf2): the
 * caller reads whatever that step's own results/output file holds — written regardless of final
 * status — and carries it through the remaining steps instead of discarding it. Only `failed` (a
 * genuine unrecovered error, never budget or validator exhaustion) throws `BilledStepInterrupted`,
 * which still aborts the whole run before any commit.
 */
function runBilled(
  args: string[],
  summaryPath: string,
  step: string,
  runName: string,
  timeout?: number,
): StepSummary {
  let summary: StepSummary;
  let caughtErr: unknown;
  try {
    run('node', args, scriptRoot, timeout);
    summary = readSummary(summaryPath, step);
  } catch (err) {
    if (!existsSync(summaryPath)) throw err;
    summary = readSummary(summaryPath, step);
    caughtErr = err;
  }
  stepReports.push(reportOf(step, runName, summary));
  if (summary.status === 'failed') {
    throw new BilledStepInterrupted(step, runName, summary, caughtErr);
  }
  return summary;
}

function safeReadSummary(path: string, step: string): StepSummary | undefined {
  try {
    return readSummary(path, step);
  } catch {
    return undefined;
  }
}

/**
 * A billed step that writes optional text: any error in it (a crash or time-out before the summary
 * is written, a `failed` summary, a bad judge setup) is recorded as `incomplete` and never loses
 * the run's evidence, verdicts and reasoning. Every file write of these tools is a whole-file write,
 * so a run cut short leaves valid files.
 */
function runOptionalBilled(
  args: string[],
  summaryPath: string,
  step: string,
  runName: string,
  opts: { total?: number; timeout?: number } = {},
): StepSummary {
  try {
    // A summary left by an earlier run must never stand in for this one's.
    rmSync(summaryPath, { force: true });
    return runBilled(args, summaryPath, step, runName, opts.timeout);
  } catch (err) {
    const known =
      err instanceof BilledStepInterrupted
        ? err.summary
        : existsSync(summaryPath)
          ? safeReadSummary(summaryPath, step)
          : undefined;
    const summary: StepSummary = {
      status: 'incomplete',
      cost_usd: known?.cost_usd ?? 0,
      sent: known?.sent ?? 0,
      cached: known?.cached ?? 0,
      skipped: known?.skipped ?? 0,
      total: opts.total ?? known?.total,
      remaining: known?.remaining ?? opts.total,
    };
    // runBilled already pushed a `failed` report for a BilledStepInterrupted: replace it.
    const last = stepReports.at(-1);
    if (last && last.step === step && last.run_name === runName) stepReports.pop();
    stepReports.push(reportOf(step, runName, summary));
    console.error(
      `::warning::riksdag-incremental: ${step} failed (${err instanceof Error ? err.message : String(err)}); ` +
        'recorded as incomplete, the rest of the run is committed as usual.',
    );
    return summary;
  }
}

/** Removes or puts back every decision text this run wrote that may not be committed. */
function dropBadDecisionTexts(): void {
  for (const path of changedPathsAt(root, ['src/data'])) {
    if (!path.includes('/decision-texts/') || dirtyAtStart.has(path)) continue;
    const read = (p: string): string | undefined =>
      existsSync(resolve(root, p)) ? readFileSync(resolve(root, p), 'utf8') : undefined;
    let base: string | undefined;
    try {
      base = gitAt(root, 'show', `HEAD:${path}`);
    } catch {
      base = undefined;
    }
    const head = read(path);
    const problem =
      head === undefined
        ? 'was deleted'
        : !path.endsWith('.json')
          ? 'is a leftover of a cut-off write'
          : decisionTextProblem({
              path,
              base,
              head,
              decision: read(path.replace('/decision-texts/', '/decisions/')),
            });
    if (!problem) continue;
    console.error(`::warning::riksdag-incremental: ${path} ${problem}; not committed.`);
    if (base === undefined) rmSync(resolve(root, path), { force: true });
    else gitAt(root, 'checkout', 'HEAD', '--', path);
  }
}

/**
 * Step 9e (hemsida-5l60.12): model-written text about decisions, under `capUsd` together and never
 * above what the shared budget has left. Returns whether any writer ran. Never throws.
 */
function writeDecisionTexts(
  capUsd: number,
  budget: ReturnType<typeof createBudget>,
  linkRunName: string,
): boolean {
  if (analysisCapUsd <= 0) {
    console.error('--analysis-max-cost is 0: no decision texts are written.');
    return false;
  }
  let left = capUsd;
  try {
    for (const writer of DECISION_TEXT_WRITERS) {
      const summaryPath = resolve(scoreOutDir, `${linkRunName}-${writer.step}-summary.json`);
      const summary = runOptionalBilled(
        [
          '--experimental-strip-types',
          resolve(scriptRoot, writer.script),
          '--judge',
          fake ? 'fake' : 'api',
          ...(!fake && ciApiBilling ? ['--ci-api-billing'] : []),
          // One at a time, so the reserve of one call is all the cap has to hold back.
          '--concurrency',
          '1',
          '--max-cost',
          String(Math.max(0, Math.min(left, budget.remaining()))),
          '--summary-out',
          summaryPath,
          '--report',
          resolve(scoreOutDir, `${linkRunName}-${writer.step}-report.json`),
          '--root',
          root,
          ...writer.args,
        ],
        summaryPath,
        writer.step,
        linkRunName,
        {
          timeout: subprocessTimeoutMs(
            DECISION_TEXT_TIMEOUT_MS,
            DECISION_TEXT_END_MS - process.uptime() * 1000,
          ),
        },
      );
      budget.recordRegardless(writer.step, summary.cost_usd);
      left -= summary.cost_usd;
    }
    dropBadDecisionTexts();
    if (!fake && changedPathsAt(root, ['src/data']).some((p) => p.includes('/decision-texts/'))) {
      run('pnpm', ['fmt'], root);
    }
  } catch (err) {
    console.error(
      `::warning::riksdag-incremental: decision texts failed (${err instanceof Error ? err.message : String(err)}).`,
    );
    try {
      dropBadDecisionTexts();
    } catch {
      // The staging guard and the review still check what is left.
    }
  }
  return true;
}

/**
 * Step 9g (hemsida-5l60.15): the Analys of decisions linked to a promise this run changed, of new
 * decision files that are linked, and of stored ones that are out of date. The last billed step,
 * so it only gets what every other one has left, and nothing in it can fail the run.
 */
function writeDecisionAnalyses(
  capUsd: number,
  budget: ReturnType<typeof createBudget>,
  linkRunName: string,
  touchedIds: readonly string[],
): void {
  try {
    const cap = Math.min(capUsd, budget.remaining());
    const timeLeft = DECISION_TEXT_END_MS - process.uptime() * 1000;
    if (analysisCapUsd <= 0 || cap <= 0 || timeLeft < 60_000) {
      console.error('No budget or time left for decision analyses; they wait.');
      return;
    }
    const data = loadAnalysisData(root);
    const newFiles = changedPathsAt(root, ['src/data'])
      .filter((p) => p.includes('/decisions/') && !dirtyAtStart.has(p))
      .filter((p) => gitAt(root, 'ls-files', '--', p) === '')
      .map((p) => basename(p, '.json'));
    const ids = [...new Set([...decisionsOfPromises(data, touchedIds), ...newFiles])];
    if (selectDecisions(data, { ids, stale: true }).length === 0) {
      console.error('No touched or out-of-date decision analysis; nothing to write.');
      return;
    }
    const idsPath = resolve(scoreOutDir, `${linkRunName}-decision-analysis-ids.json`);
    writeFileSync(idsPath, JSON.stringify(ids));
    const summaryPath = resolve(
      scoreOutDir,
      `${linkRunName}-${DECISION_ANALYSIS_STEP}-summary.json`,
    );
    const summary = runOptionalBilled(
      [
        '--experimental-strip-types',
        resolve(scriptRoot, 'tools/write-decision-analysis.ts'),
        '--judge',
        fake ? 'fake' : 'api',
        ...(fake ? ['--offline'] : ciApiBilling ? ['--ci-api-billing'] : []),
        '--ids-file',
        idsPath,
        '--stale',
        '--limit',
        String(MAX_DECISION_ANALYSES_PER_RUN),
        '--max-cost',
        String(cap),
        '--summary-out',
        summaryPath,
        '--report',
        resolve(scoreOutDir, `${linkRunName}-${DECISION_ANALYSIS_STEP}-report.json`),
        '--text-dir',
        resolve(scoreOutDir, 'riksdag-text'),
        '--root',
        root,
      ],
      summaryPath,
      DECISION_ANALYSIS_STEP,
      linkRunName,
      { timeout: subprocessTimeoutMs(DECISION_ANALYSIS_TIMEOUT_MS, timeLeft) },
    );
    budget.recordRegardless(DECISION_ANALYSIS_STEP, summary.cost_usd);
    dropBadDecisionTexts();
    if (!fake && changedPathsAt(root, ['src/data']).some((p) => p.includes('/decision-texts/'))) {
      run('pnpm', ['fmt'], root);
    }
  } catch (err) {
    console.error(
      `::warning::riksdag-incremental: decision analyses failed (${err instanceof Error ? err.message : String(err)}).`,
    );
    try {
      dropBadDecisionTexts();
    } catch {
      // The staging guard and the review still check what is left.
    }
  }
}

/**
 * Step 9f (hemsida-5l60.19): contested decisions of the run's term with no linked promise, judged
 * against their closest promises before the site may say they have none. Never throws; the tool
 * calls no model when there is nothing to check.
 */
function runReverseCheck(budget: ReturnType<typeof createBudget>, linkRunName: string): void {
  if (budget.remaining() <= 0) {
    console.error('No budget remaining; contested decisions wait for a later reverse check.');
    return;
  }
  const summaryPath = resolve(scoreOutDir, `${linkRunName}-${REVERSE_CHECK_STEP}-summary.json`);
  const timeout = subprocessTimeoutMs(
    REVERSE_CHECK_TIMEOUT_MS,
    DECISION_TEXT_END_MS - process.uptime() * 1000,
  );
  const summary = runOptionalBilled(
    [
      '--experimental-strip-types',
      resolve(scriptRoot, 'tools/reverse-check.ts'),
      '--term',
      term,
      '--judge',
      fake ? 'fake' : 'api',
      ...(!fake && ciApiBilling ? ['--ci-api-billing'] : []),
      '--max-decisions',
      String(MAX_REVERSE_CHECKS_PER_RUN),
      '--max-cost',
      String(Math.min(REVERSE_CHECK_MAX_COST_USD, budget.remaining())),
      '--today',
      today,
      '--root',
      root,
      '--out-dir',
      scoreOutDir,
      '--summary-out',
      summaryPath,
      // Its own child processes stop before it is stopped: a timeout only kills the direct child.
      '--time-limit',
      String(timeout),
    ],
    summaryPath,
    REVERSE_CHECK_STEP,
    linkRunName,
    { timeout },
  );
  budget.recordRegardless(REVERSE_CHECK_STEP, summary.cost_usd);
  try {
    if (!fake && changedPathsAt(root, ['src/data']).some((p) => !dirtyAtStart.has(p))) {
      run('pnpm', ['fmt'], root);
    }
  } catch (err) {
    console.error(
      `::warning::riksdag-incremental: pnpm fmt after the reverse check failed: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}

/** Drops record entries of decisions that now have a promise (a data test). Free, never throws. */
function pruneCheckedRecords(): void {
  try {
    nodeRun('tools/reverse-check.ts', ['--prune', '--root', root]);
  } catch (err) {
    console.error(
      `::warning::riksdag-incremental: could not prune the reverse-check record: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Writes the job summary GitHub Actions renders on the run page (`$GITHUB_STEP_SUMMARY`), or prints
 * the same table to stderr when that env var is unset (a local run, or a test). Called whenever one
 * or more billed steps ended anything but `complete`, whether the run then aborted (`committed:
 * false`, the default) or went on to commit a partial result anyway (`committed: true`,
 * hemsida-hmf2); a fully `complete` run never calls this — its PR body already carries the same
 * spend/progress information. The table itself (`jobSummaryLines`) is a pure helper, unit tested in
 * `riksdag-incremental.test.ts`; only the "where to write it" side effect lives here.
 */
function writeJobSummary(
  reports: readonly StepReport[],
  outcomeStatus: string,
  opts: { committed?: boolean; freeFiles?: boolean } = {},
): void {
  appendJobSummary(jobSummaryLines(reports, outcomeStatus, opts));
}

function appendJobSummary(lines: string[]): void {
  const text = lines.join('\n') + '\n';
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    appendFileSync(summaryPath, text);
  } else {
    console.error(text);
  }
}

/**
 * Writes `name=value` lines to `$GITHUB_OUTPUT` (the modern replacement for the deprecated
 * `::set-output::` annotation), or prints the same to stderr when that env var is unset (a local
 * run, or a test) — same "write to the real file when running under Actions, else log it" shape as
 * `writeJobSummary` above. hemsida-bss6.6's `review` job reads `pr_number`/`head_sha` from this
 * step's output to decide whether to call the `riksdag-review.yml` reusable workflow at all (`if:`
 * a PR was opened) and which PR/SHA to review; this script writes nothing here when it never opens
 * a PR (no commit, no PR path above, and `--fake`, which never pushes or runs `gh pr create`).
 */
function writeGithubOutput(values: Record<string, string>): void {
  const text = githubOutputLines(values);
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    appendFileSync(outputPath, text);
  } else {
    console.error(text);
  }
}

/**
 * Steps 9c and 9d: the decision and motion files. Offline or plain open data, no model, no cost.
 * Failures are reported as `incomplete` steps and never thrown.
 */
function writeFreeFiles(linkRunName: string): void {
  // --- 9c. Decision files (hemsida-5l60.6): offline and free, after every billed step. ------------
  const decisionFailures: string[] = [];
  const attempt = (what: string, fn: () => void): void => {
    try {
      fn();
    } catch (err) {
      decisionFailures.push(what);
      console.error(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  if (!fake && endedTerm !== term) {
    // Nothing else ingests the ended term. `--doktyp` also keeps its freshness entry untouched.
    const deadline =
      Date.now() +
      Math.min(ENDED_TERM_REFRESH_TIMEOUT_MS, ENDED_TERM_REFRESH_END_MS - process.uptime() * 1000);
    const bounded = (script: string, args: string[]): void => {
      console.error(`$ node ${script} ${args.join(' ')}`);
      execFileSync('node', ['--experimental-strip-types', resolve(scriptRoot, script), ...args], {
        cwd: scriptRoot,
        stdio: 'inherit',
        timeout: subprocessTimeoutMs(deadline - Date.now()),
      });
    };
    attempt(`refresh of ${endedTerm}`, () => {
      bounded('tools/ingest-riksdag.ts', ['--term', endedTerm, '--doktyp', 'prop,bet']);
      bounded('tools/fetch-riksdag-text.ts', ['--term', endedTerm, '--types', 'bet']);
      bounded(
        'tools/ingest-sfs.ts',
        ingestSfsArgs(endedTerm, resolve(scoreOutDir, 'sfs-store', `${endedTerm}.json`)),
      );
    });
  }
  // Also after a failed refresh: what the caches hold is built, and no file loses anything.
  attempt('build-decisions', () =>
    nodeRun('tools/build-decisions.ts', [
      '--root',
      root,
      '--out-dir',
      scoreOutDir,
      '--term',
      decisionTerms.join(','),
      '--keep-published',
    ]),
  );
  // Prime minister votes and declarations of no confidence have no betänkande (hemsida-w7hx).
  if (!fake) {
    attempt('ingest-chamber-votes', () =>
      nodeRun('tools/ingest-chamber-votes.ts', [
        '--root',
        root,
        '--out-dir',
        scoreOutDir,
        '--term',
        decisionTerms.join(','),
      ]),
    );
  }
  // The repeal date of the acts in the decision files of every term (hemsida-5l60.13), a bounded
  // number a run, longest unchecked first. It writes as it goes, so a cut-off run keeps its work.
  if (!fake) {
    attempt('refresh-repeals', () => {
      const args = ['--root', root, '--cache', resolve(scoreOutDir, 'sfsr-cache')];
      console.error(`$ node tools/refresh-repeals.ts ${args.join(' ')}`);
      execFileSync(
        'node',
        ['--experimental-strip-types', resolve(scriptRoot, 'tools/refresh-repeals.ts'), ...args],
        {
          cwd: scriptRoot,
          stdio: 'inherit',
          timeout: subprocessTimeoutMs(
            REPEAL_REFRESH_TIMEOUT_MS,
            ENDED_TERM_REFRESH_END_MS - process.uptime() * 1000,
          ),
        },
      );
    });
  }
  if (decisionFailures.length > 0) {
    stepReports.push(
      reportOf(DECISIONS_STEP, linkRunName, {
        status: 'incomplete',
        cost_usd: 0,
        sent: 0,
        cached: 0,
        skipped: decisionFailures.length,
      }),
    );
  }

  // --- 9d. Motion files (hemsida-5l60.25): after the decision files they are selected from. --------
  // Free; a bounded number of requests a run. It writes file by file, so a failed or cut-off run
  // keeps what it has and the next one takes the rest.
  try {
    const args = [
      '--root',
      root,
      '--out-dir',
      scoreOutDir,
      '--term',
      decisionTerms.join(','),
      ...(fake ? ['--offline'] : ['--max-requests', String(MOTION_MAX_REQUESTS)]),
    ];
    console.error(`$ node tools/ingest-motions.ts ${args.join(' ')}`);
    execFileSync(
      'node',
      ['--experimental-strip-types', resolve(scriptRoot, 'tools/ingest-motions.ts'), ...args],
      {
        cwd: scriptRoot,
        stdio: 'inherit',
        timeout: subprocessTimeoutMs(
          MOTION_TIMEOUT_MS,
          ENDED_TERM_REFRESH_END_MS - process.uptime() * 1000,
        ),
      },
    );
  } catch (err) {
    console.error(`ingest-motions failed: ${err instanceof Error ? err.message : String(err)}`);
    stepReports.push(
      reportOf(MOTIONS_STEP, linkRunName, {
        status: 'incomplete',
        cost_usd: 0,
        sent: 0,
        cached: 0,
        skipped: 1,
      }),
    );
  }
}

/**
 * hemsida-xuhh: a billed step that fails must not lose the free files. Puts back everything this run
 * wrote under `src/data` (unjudged evidence, the watermark, the ledger, candidates), builds the
 * decision and motion files again from what is left, and opens a PR with those only. Returns whether
 * it did; never throws, so the failure that brought the run here is what gets reported.
 */
function publishFreeFiles(linkRunName: string): boolean {
  try {
    const written = changedPathsAt(root, ['src/data']).filter((p) => !dirtyAtStart.has(p));
    const untracked = new Set(
      parseNameList(gitAt(root, 'ls-files', '--others', '--exclude-standard', '--', 'src/data')),
    );
    const tracked = written.filter((p) => !untracked.has(p));
    if (tracked.length > 0) gitAt(root, 'checkout', 'HEAD', '--', ...tracked);
    for (const p of written.filter((path) => untracked.has(path))) rmSync(resolve(root, p));

    // The term's SFS store, if the run stopped before step 7: the decision files take laws from it.
    if (!fake && !sfsIngested) {
      try {
        const args = ingestSfsArgs(term, resolve(scoreOutDir, 'sfs-store', `${term}.json`));
        console.error(`$ node tools/ingest-sfs.ts ${args.join(' ')}`);
        execFileSync(
          'node',
          ['--experimental-strip-types', resolve(scriptRoot, 'tools/ingest-sfs.ts'), ...args],
          {
            cwd: scriptRoot,
            stdio: 'inherit',
            timeout: subprocessTimeoutMs(
              ENDED_TERM_REFRESH_TIMEOUT_MS,
              ENDED_TERM_REFRESH_END_MS - process.uptime() * 1000,
            ),
          },
        );
      } catch (err) {
        console.error(`ingest-sfs failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    writeFreeFiles(linkRunName);
    // A rebuilt decision file can give a recorded decision a promise.
    pruneCheckedRecords();

    const paths = changedPathsAt(root, ['src/data']).filter(
      (p) =>
        !dirtyAtStart.has(p) &&
        /\/(decisions|motions)\/|\/decisions-checked-unlinked\.json$/.test(p),
    );
    if (paths.length === 0) return false;
    assertStagingGuard(paths);
    openPr(
      paths,
      `feat(data): Riksdag decision and motion files ${today}`,
      buildFreeFilesPrBody({ bead, term, changedPaths: paths }),
    );
    return true;
  } catch (err) {
    console.error(
      `::warning::riksdag-incremental: could not publish the decision and motion files: ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return false;
  }
}

// --- 11. One PR for the whole run. -----------------------------------------------------------------
/** Commits `paths` on a fresh branch, pushes it, opens the PR and goes back to the current branch. */
function openPr(paths: string[], title: string, body: string, beforePush?: () => void): void {
  const branch = `data/riksdag-incremental-${term}-${stamp}`;
  const baseBranch = gitAt(root, 'rev-parse', '--abbrev-ref', 'HEAD');
  gitAt(root, 'checkout', '-B', branch);
  try {
    gitAt(root, 'add', '--', ...paths);
    // Re-check exactly what was staged, not just what this run intended to add: a bug upstream that
    // also dirtied something outside the allow-list must never slip through via `git add -A` drift.
    assertStagingGuard(parseNameList(gitAt(root, 'diff', '--cached', '--name-only')));
    gitAt(root, 'commit', '-m', title);
    beforePush?.();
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
      // hemsida-bss6.6: the head sha this PR was opened at — captured HERE, on the branch itself,
      // right after `git push` above, not derived from `baseBranch`/`HEAD` once this script checks
      // back out below. The PR number is parsed from `gh pr create`'s own stdout, a URL ending in
      // `/pull/<n>` (never re-derived by re-querying `gh pr list`, which this run already paid the
      // round-trip for once above in step 1).
      const prNumber = parsePrNumberFromGhPrCreateOutput(pr);
      if (!prNumber) {
        throw new Error(
          `riksdag-incremental: could not parse a PR number out of 'gh pr create' output: ${pr}`,
        );
      }
      writeGithubOutput({
        pr_number: prNumber,
        head_sha: gitAt(root, 'rev-parse', 'HEAD'),
      });
    }
  } finally {
    try {
      gitAt(root, 'checkout', baseBranch);
    } catch {
      // Best-effort cleanup; don't mask a real failure above.
    }
  }
}

// --- 1. Already an open PR for this pipeline? Spend nothing. -----------------------------------
if (!fake) {
  const openPrs = JSON.parse(
    execFileSync(
      'gh',
      ['pr', 'list', '--label', PR_LABEL, '--state', 'open', '--json', 'number,createdAt'],
      { cwd: root, encoding: 'utf-8' },
    ),
  ) as OpenPr[];
  if (openPrs.length > 0) {
    const report = openPrSkipReport(openPrs, new Date());
    console.error(report.annotation);
    appendJobSummary(report.summary);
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
// hemsida-5n3: the dedicated completeness marker, separate from the
// freshness watermark above — see tools/lib/reasoning-completeness.ts for why. Read here, BEFORE
// this run's own write-reasoning call (step 9) and BEFORE the hold-back/revert check below that
// alone decides whether THIS run's own new advance gets to extend it: write-reasoning must only ever
// see a value a PRIOR run already validated, never this run's own, not-yet-validated one.
const completenessPath = defaultCompletenessPath(root, term);
const previousCompleteThrough = loadCompleteThrough(completenessPath);
console.error(`Previous watermark: ${previous.latestPeriod}; scoring documents dated >= ${since}.`);

const scoreOutDir = resolve(root, 'tools/out');
const linkRunName = `${term}-${since}-${process.env.GITHUB_RUN_ID ?? 'local'}`;
/** What `src/data` held before this run wrote anything: never reverted by `publishFreeFiles`. */
const dirtyAtStart = new Set(changedPathsAt(root, ['src/data']));
let sfsIngested = false;
/** Set once the success path reaches step 9c: a failure after that is not a billed step's. */
let freeFilesStarted = false;

// --- 4. Ingest, fetch text, score (Jev), link scores to candidates. See #311. --------------------
if (!fake) {
  nodeRun('tools/ingest-riksdag.ts', ['--term', term]);
  nodeRun('tools/fetch-riksdag-text.ts', ['--term', term]);
}

// --- The shared CI budget: link-pairs, judge-sfs and write-reasoning each get remaining(). --------
const budget = createBudget(capUsd);

// Steps 4-11 (hemsida-4np.21.9, revised by hemsida-hmf2): a billed step ending `failed` throws a
// BilledStepInterrupted, caught below — nothing the billed steps wrote is committed, only the free
// decision and motion files (`publishFreeFiles`, hemsida-xuhh), exit 1. `budget_exceeded` and
// `incomplete` do NOT throw any more: `runBilled` returns their summary so the steps below can carry
// whatever partial results they produced through to a commit; the final partial-run reporting
// (warning annotation, job summary, PR body note) happens once, near the end of this `try`.
try {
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

  // --- 5. Judge the candidates (link-pairs). -------------------------------------------------------
  const linkTemplatePath = resolve(scriptRoot, `tools/link-configs/ci-incremental-${term}-v1.json`);
  const linkTemplate = JSON.parse(readFileSync(linkTemplatePath, 'utf8')) as Record<
    string,
    unknown
  > & { inputs: { pairs: Record<string, unknown> } };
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

  // --- 7. SFS: ingest (free, skipped under --fake), then judge promises with a NEW prop pair, and ----
  // (hemsida-8acj) every promise whose ALREADY linked proposition reaches a law that is new since the
  // last merged run: `--since` alone only plans laws of propositions dated inside this window, so a
  // law issued later for a proposition an earlier run linked would never be judged. "New" is read from
  // a ledger of considered store keys committed next to the promises (`newlyIssuedLaws`). It is
  // advanced in the working tree only once judge-sfs has judged every pair this run planned, and it
  // reaches `main` only inside this run's PR, like `freshness.json`.
  const sfsStorePath = resolve(scoreOutDir, 'sfs-store', `${term}.json`);
  const ledgerPath = resolve(root, consideredLawsPath(term));
  // With a previous store, --refresh searches again for propositions that had no law in it: without
  // it the cached search pages never show a law issued since.
  if (!fake) nodeRun('tools/ingest-sfs.ts', ingestSfsArgs(term, sfsStorePath));
  sfsIngested = true;
  let lawsNow: string[] = [];
  try {
    lawsNow = Object.keys(
      z
        .object({ laws: z.record(z.string(), z.unknown()) })
        .parse(JSON.parse(readFileSync(sfsStorePath, 'utf8'))).laws,
    );
  } catch (err) {
    // No store at all is a term with no laws yet; a store that does not parse is a real failure.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const considered = existsSync(ledgerPath)
    ? consideredLawsSchema.parse(JSON.parse(readFileSync(ledgerPath, 'utf8')))
    : undefined;
  const newLaws = newlyIssuedLaws(lawsNow, considered);
  console.error(
    `${newLaws.length} law(s) new since the last merged run` +
      (considered ? '.' : ` (no ${consideredLawsPath(term)} yet: every law in the store counts).`),
  );
  // Called once judge-sfs has judged every pair this run planned (or there was none to plan).
  let ledgerWritten = false;
  const markLawsConsidered = (): void => {
    const next = advanceConsideredLaws(considered, lawsNow);
    if (considered && next.length === considered.length) return;
    mkdirSync(dirname(ledgerPath), { recursive: true });
    writeFileSync(ledgerPath, `${JSON.stringify(next, null, 2)}\n`);
    ledgerWritten = true;
  };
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
  if (sfsIds.length === 0 && newLaws.length === 0) {
    console.error('No new prop pair and no newly issued law this run; skipping judge-sfs.');
    markLawsConsidered();
  } else if (budget.remaining() <= 0) {
    // hemsida-hmf2 (acceptance criterion 5): link-pairs already spent the whole shared cap. Calling
    // judge-sfs with a zero/negative --max-cost would hit its own argument-validation throw (a bug,
    // not a budget_exceeded outcome) BEFORE it ever writes a --summary-out file — so skip the call
    // entirely and report the same outcome a real call would have reached, without the doomed request.
    // `tools/judge-sfs.cli.test.ts`'s "rejects a non-positive --max-cost" test is the direct exercise
    // of why this guard exists; `budget.remaining()` itself never organically reaches <= 0 in the
    // `--fake` CLI tests (every real spend is strictly less than the pre-send estimate it was checked
    // against, so a chain of successful sends always leaves a strictly positive remainder) — this
    // branch is a defensive guard against a smaller-than-expected remaining cap, not something the
    // deterministic fake-judge cost model can be made to trigger by itself.
    console.error(
      `No budget remaining ($${budget.remaining().toFixed(4)}); skipping judge-sfs for ` +
        `${sfsIds.length} promise(s) and ${newLaws.length} new law(s). A re-run with a ` +
        'higher cap judges them from the cache.',
    );
    stepReports.push(
      reportOf('judge-sfs', sfsRunName, {
        status: 'budget_exceeded',
        cost_usd: 0,
        sent: 0,
        cached: 0,
        skipped: sfsIds.length,
        total: sfsIds.length,
        remaining: sfsIds.length,
      }),
    );
  } else {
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
        ...(newLaws.length > 0 ? ['--laws', newLaws.join(',')] : []),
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
    if (sfsSummary.status === 'complete') markLawsConsidered();
    sfsResultsPath = resolve(scoreOutDir, 'sfs-judge-runs', sfsRunName, 'results.json');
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
  const linkedIds = [...new Set([...touched1, ...touched2])].sort();

  // --- 8b. Contrary decisions (hemsida-fu6g): the bet/sfs entries this run linked are tested
  // against the same parties' other promises on the topic by a stricter judge, which may set
  // `broken` (tools/judge-contrary.ts). The data-PR review checks every new `broken` strictly.
  const contraryRunName = `${linkRunName}-contrary`;
  const contraryTouchedPath = resolve(scoreOutDir, `${contraryRunName}-touched.json`);
  let contraryIds: string[] = [];
  if (linkedIds.length === 0) {
    console.error('No promise changed this run; skipping the contrary-decision check.');
  } else if (budget.remaining() <= 0) {
    console.error(
      `No budget remaining ($${budget.remaining().toFixed(4)}); skipping the contrary-decision check.`,
    );
    stepReports.push(
      reportOf('judge-contrary', contraryRunName, {
        status: 'budget_exceeded',
        cost_usd: 0,
        sent: 0,
        cached: 0,
        skipped: linkedIds.length,
        total: linkedIds.length,
        remaining: linkedIds.length,
      }),
    );
  } else {
    const idsPath = resolve(scoreOutDir, `${contraryRunName}-ids.json`);
    writeFileSync(idsPath, JSON.stringify(linkedIds));
    const contrarySummaryPath = resolve(scoreOutDir, `${contraryRunName}-summary.json`);
    const contrarySummary = runBilled(
      [
        '--experimental-strip-types',
        resolve(scriptRoot, 'tools/judge-contrary.ts'),
        '--term',
        term,
        '--root',
        root,
        '--ids-file',
        idsPath,
        '--base-ref',
        baseRef,
        '--judge',
        fake ? 'fake' : 'api',
        ...(fake ? [] : ciApiBilling ? ['--ci-api-billing'] : []),
        '--max-cost',
        String(budget.remaining()),
        '--today',
        today,
        '--summary-out',
        contrarySummaryPath,
        '--touched-out',
        contraryTouchedPath,
        '--report-out',
        resolve(scoreOutDir, `${contraryRunName}-report.json`),
        '--text-dir',
        resolve(scoreOutDir, 'riksdag-text'),
        '--sfs-text-dir',
        resolve(scoreOutDir, 'sfs-text'),
        '--cache-dir',
        resolve(scoreOutDir, 'contrary-judge-cache'),
        '--votes-cache',
        resolve(scoreOutDir, 'votes-cache'),
      ],
      contrarySummaryPath,
      'judge-contrary',
      contraryRunName,
    );
    budget.record('judge-contrary', contrarySummary.cost_usd);
    contraryIds = readTouched(contraryTouchedPath);
  }
  const touchedIds = [...new Set([...linkedIds, ...contraryIds])].sort();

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

  // --- 9. Plain-Swedish reasoning for the touched promises (PLUS any straggler), then pnpm fmt. ------
  // hemsida-hmf2: `--ids-file` is this run's own `touchedIds`
  // UNIONED with `reasoning-pending.json` — the AUTHORITATIVE list of promises still on apply-links'
  // mechanical placeholder, maintained by reading write-reasoning's own `--skipped-out` report back
  // after every run, never by re-deriving "still a placeholder" from promise content (an earlier
  // version of this bead did that by checking whether the reasoning text contained one of the
  // promise's own evidence designations, which false-positived on real, already-written AI reasoning
  // that happens to cite a designation for an unrelated reason — e.g. a short, generic designation on
  // an outcome/statistics promise). `apply-links --touched-out` only ever lists promises IT changed,
  // so relying on `touchedIds` alone would mean a promise write-reasoning alone failed to finish is
  // never retried once its evidence stops changing — the bead's motivating case (2 of 45 promises)
  // would otherwise stay stuck on the placeholder forever.
  const idArraySchema = z.array(z.string());
  const pendingPath = resolve(root, 'src/data', term, 'reasoning-pending.json');
  const previousPendingIds: string[] = existsSync(pendingPath)
    ? idArraySchema.parse(JSON.parse(readFileSync(pendingPath, 'utf8')))
    : [];
  const reasoningIds = [...new Set([...touchedIds, ...previousPendingIds])].sort();

  if (reasoningIds.length === 0) {
    console.error(
      'No touched or pending promise needs reasoning this run; skipping write-reasoning.',
    );
  } else if (budget.remaining() <= 0) {
    // hemsida-hmf2 (acceptance criterion 5): nothing left in the shared cap. Calling write-reasoning
    // with a zero/negative --max-cost would hit its own argument-validation throw (a bug, not a
    // budget_exceeded outcome) before it writes a --summary-out file — skip it; these promises keep
    // their existing (already safe, factual) placeholder reasoning until a re-run with a higher cap
    // picks them up from the cache. `tools/write-reasoning.cli.test.ts`'s "rejects a non-positive
    // --max-cost" test is the direct exercise of why this guard exists (same reasoning as judge-sfs's
    // identical guard above: a real spend chain never organically drives `remaining()` to <= 0). None
    // of this run's ids were resolved, so the pending list carries all of them forward unchanged.
    console.error(
      `No budget remaining ($${budget.remaining().toFixed(4)}); skipping write-reasoning for ` +
        `${reasoningIds.length} promise(s) — they keep their existing placeholder reasoning.`,
    );
    stepReports.push(
      reportOf('write-reasoning', linkRunName, {
        status: 'budget_exceeded',
        cost_usd: 0,
        sent: 0,
        cached: 0,
        skipped: reasoningIds.length,
        total: reasoningIds.length,
        remaining: reasoningIds.length,
      }),
    );
    writeFileSync(pendingPath, JSON.stringify(reasoningIds));
  } else {
    const reasoningIdsPath = resolve(scoreOutDir, `${linkRunName}-reasoning-ids.json`);
    writeFileSync(reasoningIdsPath, JSON.stringify(reasoningIds));
    const reasoningSummaryPath = resolve(scoreOutDir, `${linkRunName}-reasoning-summary.json`);
    const reasoningSkippedPath = resolve(scoreOutDir, `${linkRunName}-reasoning-skipped.json`);
    const reasoningSummary = runBilled(
      [
        '--experimental-strip-types',
        resolve(scriptRoot, 'tools/write-reasoning.ts'),
        '--run',
        linkRunName,
        '--term',
        term,
        '--ids-file',
        reasoningIdsPath,
        '--judge',
        fake ? 'fake' : 'api',
        ...(fake ? [] : ciApiBilling ? ['--ci-api-billing'] : []),
        '--max-cost',
        String(budget.remaining()),
        '--summary-out',
        reasoningSummaryPath,
        '--skipped-out',
        reasoningSkippedPath,
        // hemsida-5n3: the value a PRIOR run already validated (never this run's own, not-yet-held-
        // back-checked advance) — see the `previousCompleteThrough` read above, step 3.
        ...(previousCompleteThrough ? ['--complete-through', previousCompleteThrough] : []),
        '--root',
        root,
      ],
      reasoningSummaryPath,
      'write-reasoning',
      linkRunName,
    );
    budget.record('write-reasoning', reasoningSummary.cost_usd);
    // Replace the pending list with write-reasoning's own authoritative report of what is STILL on
    // the placeholder after this run — written regardless of final status (`--skipped-out`, like
    // every other billed tool's output), so a budget_exceeded/incomplete run's partial progress is
    // reflected exactly, never re-derived.
    const skippedIds: string[] = existsSync(reasoningSkippedPath)
      ? idArraySchema.parse(JSON.parse(readFileSync(reasoningSkippedPath, 'utf8')))
      : reasoningIds;
    writeFileSync(pendingPath, JSON.stringify(skippedIds));
  }
  // hemsida-hmf2: run unconditionally for whichever branch above wrote
  // `pendingPath` (the budget-skip branch writes it too, with the same bare `JSON.stringify`, so it
  // needs the same formatting pass — oxfmt --check would otherwise reject a real run that happens to
  // land there) — write-reasoning now also runs under --fake (with its own fake judge), but a scratch
  // `--root` has no package.json/node_modules of its own for `pnpm fmt` to run against: real runs
  // still need it (this run's output is not pre-formatted), --fake runs don't (nothing from a
  // scratch root is ever pushed or opened as a PR).

  // --- 9b. Klart / Återstår lists, then stale analyses (hemsida-jpgr). -----------------------------
  // After write-reasoning on purpose: the reasoning is part of the fingerprint (`evidenceBasis`), so a
  // list written before it would be stale at once. See the header comment, step 9b.
  const stillPending: string[] = existsSync(pendingPath)
    ? idArraySchema.parse(JSON.parse(readFileSync(pendingPath, 'utf8')))
    : [];
  const analysisIds = analysisStepIds(touchedIds, reasoningIds, stillPending);
  let analysisRan = false;
  let analysisSpentUsd = 0;
  if (!isTermRunning(term, today)) {
    console.error(`Term ${term} has ended; no progress lists or analyses are written.`);
  } else if (analysisIds.length === 0) {
    console.error('No touched promise for the progress lists; skipping write-analysis.');
  } else {
    const analysisIdsPath = resolve(scoreOutDir, `${linkRunName}-analysis-ids.json`);
    writeFileSync(analysisIdsPath, JSON.stringify(analysisIds));
    // Optional text about promises this run already changed (`runOptionalBilled`).
    const writeAnalysis = (step: string, cap: number, args: string[]): StepSummary => {
      const summaryPath = resolve(scoreOutDir, `${linkRunName}-${step}-summary.json`);
      analysisRan = true;
      return runOptionalBilled(
        [
          '--experimental-strip-types',
          resolve(scriptRoot, 'tools/write-analysis.ts'),
          '--term',
          term,
          '--ids-file',
          analysisIdsPath,
          '--judge',
          fake ? 'fake' : 'api',
          ...(fake ? ['--offline'] : ciApiBilling ? ['--ci-api-billing'] : []),
          // One at a time: the pre-call budget check then never lets the step spend over its cap.
          '--concurrency',
          '1',
          '--date',
          today,
          '--max-cost',
          String(cap),
          '--summary-out',
          summaryPath,
          '--report',
          resolve(scoreOutDir, `${linkRunName}-${step}-report.json`),
          '--root',
          root,
          // Imported text for documents the open data has none for (tools/import-document-text.ts).
          // No --allow-missing-text: a promise whose evidence has no text gets no list (the model
          // would read "(ingen text)" as absence), and write-analysis reports the step as
          // `incomplete` and names the documents on stderr, so the PR shows the step as partial.
          '--doc-text-dir',
          resolve(root, 'tools/out/document-text'),
          ...args,
        ],
        summaryPath,
        step,
        linkRunName,
        { total: analysisIds.length },
      );
    };
    const skippedForBudget = (step: string): void => {
      stepReports.push(
        reportOf(step, linkRunName, {
          status: 'budget_exceeded',
          cost_usd: 0,
          sent: 0,
          cached: 0,
          skipped: analysisIds.length,
          total: analysisIds.length,
          remaining: analysisIds.length,
        }),
      );
    };

    if (budget.remaining() <= 0) {
      console.error(
        `No budget remaining; skipping the progress lists for ${analysisIds.length} promise(s) ` +
          '(a missing or stale list is not shown).',
      );
      skippedForBudget(PROGRESS_STEP);
    } else {
      const progressSummary = writeAnalysis(PROGRESS_STEP, budget.remaining(), [
        '--sections',
        'progress',
      ]);
      budget.record(PROGRESS_STEP, progressSummary.cost_usd);
    }

    if (analysisCapUsd <= 0) {
      console.error('--analysis-max-cost is 0: stale analyses stay stale (the site handles that).');
    } else if (budget.remaining() <= 0) {
      console.error('No budget remaining; stale analyses stay stale.');
      skippedForBudget(ANALYSIS_STEP);
    } else {
      const rewriteCap = Math.min(
        analysisCapUsd - decisionTextReserveUsd(analysisCapUsd),
        budget.remaining(),
      );
      const analysisSummary = writeAnalysis(ANALYSIS_STEP, rewriteCap, [
        '--sections',
        'meaning,perspectives,effects,ideology',
        '--stale-only',
      ]);
      // A rewrite that died without a summary may have spent its whole cap.
      const summaryFile = resolve(scoreOutDir, `${linkRunName}-${ANALYSIS_STEP}-summary.json`);
      analysisSpentUsd = existsSync(summaryFile) ? analysisSummary.cost_usd : rewriteCap;
      budget.record(ANALYSIS_STEP, analysisSummary.cost_usd);
    }
  }
  // A short ledger is not oxfmt-clean as written (hemsida-nrj6), so it needs the pass too.
  if (!fake && (reasoningIds.length > 0 || ledgerWritten || analysisRan))
    run('pnpm', ['fmt'], root);

  freeFilesStarted = true;
  writeFreeFiles(linkRunName);

  // --- 9e. Decision texts (hemsida-5l60.12): after the decision files they are written from. -------
  writeDecisionTexts(analysisCapUsd - analysisSpentUsd, budget, linkRunName);

  // --- 9f. Reverse check (hemsida-5l60.19): last, so it only spends what is left. ------------------
  runReverseCheck(budget, linkRunName);
  pruneCheckedRecords();

  // --- 9g. Decision analyses (hemsida-5l60.15): the last billed step. -------------------------------
  const headlinesSpentUsd = budget
    .summary()
    .entries.filter((e) => e.step === HEADLINES_STEP)
    .reduce((sum, e) => sum + e.cost_usd, 0);
  // Off unless asked for: nobody reads these texts before they are published (hemsida-3da9).
  if (values['decision-analyses']) {
    writeDecisionAnalyses(
      analysisCapUsd - analysisSpentUsd - headlinesSpentUsd,
      budget,
      linkRunName,
      touchedIds,
    );
  }

  // hemsida-hmf2: a link-pairs/judge-sfs
  // step ending anything but `complete` (`failed` never reaches here — it threw
  // `BilledStepInterrupted`, caught at the bottom of this file, before this point) leaves real
  // candidates unjudged INSIDE this run's window `[windowStart, latestPeriod)`; `ingest-riksdag.ts`
  // (step 4, before any billed step ever ran) may already have advanced `latestPeriod` on disk based
  // on what it found, regardless of how much of it got judged. Committing that advance now — even
  // though this run also commits real promise evidence below — would mean a LATER run's window
  // starts AFTER those unjudged candidates, so they are never revisited; only a run where link-pairs
  // AND judge-sfs both fully completed may ever move the watermark forward. A write-reasoning step
  // ending anything but `complete` must NOT hold the watermark back by itself
  // (`shouldHoldBackWatermark`, `tools/lib/riksdag-incremental.ts`): its placeholder is already safe
  // to publish and has nothing to do with the scored window, and the reasoning-pending.json straggler
  // mechanism above already retries it on later runs regardless of the watermark — otherwise a SINGLE
  // promise permanently stuck on write-reasoning's validator would hold the watermark back forever,
  // even once every real candidate in the window is fully judged. Revert freshness.json before
  // `allChanged`/`watermarkAdvanced` are computed, so neither a partial run's commit nor its
  // `shouldOpenPr` decision ever sees the advance.
  const partialSteps = stepReports.filter((r) => r.status !== 'complete');
  if (shouldHoldBackWatermark(stepReports)) {
    try {
      gitAt(root, 'checkout', '--', 'src/data/freshness.json');
    } catch {
      // Nothing to revert: freshness.json was not modified this run, or is not tracked at --root.
    }
  }

  // `after`/`watermarkAdvanced` are computed HERE, right after the hold-back revert above decided
  // whether to roll `freshness.json` back — so both reflect this run's REAL, surviving watermark,
  // never a partial run's optimistic advance (moved up from below the candidates-revert/staging-
  // guard section, which has no bearing on either).
  const after = loadManifest(manifestPath).datasets[freshnessId];
  // A partial run's freshness.json was already reverted above, so this is always false for one — only
  // a fully `complete` run may ever move `latestPeriod` forward.
  const watermarkAdvanced = Boolean(after && after.latestPeriod !== previous.latestPeriod);

  // hemsida-5n3: advance the dedicated completeness marker ONLY now
  // that this run's own hold-back/revert decision is final, and only in lockstep with a REAL,
  // surviving watermark advance (`watermarkAdvanced`) — never from a bare, possibly-reverted ingest
  // advance. `shouldAdvanceCompleteness` additionally requires the marker to already have been
  // exactly caught up with the watermark THIS run started from (`previous.latestPeriod`): a term that
  // was never seeded, or whose marker has fallen behind for any reason, simply never advances
  // automatically. The write happens before `allChanged` below, so a genuine advance is committed
  // in the same PR as everything else this run touched under `src/data`. `shouldAdvanceCompleteness`
  // is a pure function tested directly in `tools/lib/reasoning-completeness.test.ts`, because the `--fake` end-to-end CLI test below cannot exercise the
  // `watermarkAdvanced` gate itself, since the watermark never advances under `--fake` either way.
  if (
    after &&
    shouldAdvanceCompleteness(watermarkAdvanced, previousCompleteThrough, previous.latestPeriod)
  ) {
    writeCompleteThrough(completenessPath, after.latestPeriod);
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
  const decisionsChanged = allChanged.some((p) => p.includes('/decisions/'));
  const motionsChanged = allChanged.some((p) => p.includes('/motions/'));
  const decisionTextsChanged = allChanged.some((p) => p.includes('/decision-texts/'));
  const checkedChanged = allChanged.some((p) => p.endsWith('/decisions-checked-unlinked.json'));

  if (
    !shouldOpenPr({
      promiseChanged: promiseChanges.length > 0,
      decisionsChanged,
      decisionTextsChanged,
      motionsChanged,
      checkedChanged,
      watermarkAdvanced,
    })
  ) {
    // A capped/incomplete step that produced literally nothing usable (acceptance criterion 8): same
    // outward result as the old full-abort path (no commit, no PR), so report it the same way —
    // `committed: false` (the default), per-step annotations via `interruptedOutcome`. Exit code
    // matches `interruptedOutcome`'s own contract: 0 only if EVERY partial step was `budget_exceeded`;
    // an UNCOMMITTED `incomplete` still exits 1 (nothing was gained this run, so it stays a real CI
    // signal) — never silently downgraded just because other steps were merely capped.
    let exitCode: 0 | 1 = 0;
    if (partialSteps.length > 0) {
      writeJobSummary(stepReports, aggregateStatus(partialSteps));
      for (const r of partialSteps) {
        const outcome = interruptedOutcome(r.step, r.run_name, r.status);
        console.error(outcome.annotation);
        // The decision analyses never fail a run.
        if (outcome.exitCode !== 0 && r.step !== DECISION_ANALYSIS_STEP) exitCode = 1;
      }
    }
    // An advanced considered-laws ledger is reverted with freshness.json below: it changed no
    // promise, so the next run plans the same laws again and judges them from the cache.
    console.error(
      'No promise, decision, decision text or motion changes and the watermark did not advance; no PR to open.',
    );
    try {
      gitAt(root, 'checkout', '--', 'src/data/freshness.json');
    } catch {
      // Best-effort; nothing downstream depends on this succeeding.
    }
    try {
      gitAt(root, 'checkout', '--', consideredLawsPath(term));
    } catch {
      // Not tracked yet (a term's first ledger) or unchanged: drop an untracked one instead.
      if (!gitAt(root, 'ls-files', '--', consideredLawsPath(term)))
        rmSync(ledgerPath, { force: true });
    }
    process.exit(exitCode);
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
    partialSteps,
  });

  openPr(allChanged, title, body, () => {
    // hemsida-hmf2: this run committed real, already safe-to-publish work despite one or more billed
    // steps not fully finishing — report that plainly (job summary + warning annotations), rather
    // than the old "no commit, no PR" wording, which would now be false.
    if (partialSteps.length > 0) {
      writeJobSummary(stepReports, aggregateStatus(partialSteps), { committed: true });
      for (const r of partialSteps) {
        console.error(
          interruptedOutcome(r.step, r.run_name, r.status, { committed: true }).annotation,
        );
      }
    }
  });
} catch (err) {
  const freeFiles = !freeFilesStarted && publishFreeFiles(linkRunName);
  if (err instanceof BilledStepInterrupted) {
    writeJobSummary(stepReports, err.summary.status, { freeFiles });
    const outcome = interruptedOutcome(err.step, err.runName, err.summary.status, { freeFiles });
    console.error(outcome.annotation);
    process.exit(outcome.exitCode);
  }
  // A scoring or other failure: say on the run page that the free files have a PR (hemsida-pdwt).
  if (freeFiles) {
    try {
      writeJobSummary(stepReports, 'failed', { freeFiles });
    } catch {
      // The error that brought the run here is what must be reported.
    }
  }
  throw err;
}
