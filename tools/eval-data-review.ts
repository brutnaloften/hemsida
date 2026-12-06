/**
 * The PR #326 eval (hemsida-bss6.4): runs the REAL data-PR review core (`tools/lib/data-review/run.ts`,
 * hemsida-bss6.3) over the frozen fixture at `tools/data-review-eval/pr326/` -- the base/head content
 * of every promise file PR #326's pipeline run actually changed, snapshotted so this eval never
 * depends on that PR's branch (long since deleted after merge) or on live document status drifting
 * over time -- and scores the result against `labels.json`'s ground truth (`tools/lib/data-review/
 * eval.ts`), derived from PR #326's own review comments and revert commits (see the fixture's
 * README.md for the full derivation).
 *
 *   node --experimental-strip-types tools/eval-data-review.ts [--judge claude|fake] [--model M]
 *     [--max-cost <usd>] [--concurrency N] [--out-dir <dir>] [--fixture <dir>] [--cache-dir <dir>]
 *
 * `--judge` defaults to `claude` (the local subscription login, same gate as `judge.ts`'s `createJudge`
 * -- refuses to run with `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` set). There is deliberately no `api`
 * judge kind here: `assertCiApiBilling` only ever passes inside the CI workflow, and this eval is meant
 * to run locally/interactively, through the subscription, never billed per token. `--judge fake` is the
 * offline, no-credentials, deterministic path this tool's own CLI test uses.
 *
 * A scratch git repo is built on the fly (same pattern as `tools/review-data-pr.cli.test.ts`'s own
 * `setup()`): every `tools/data-review-eval/pr326/base/<id>.json` is committed as `base`, then every
 * `tools/data-review-eval/pr326/head/<id>.json` is committed as `HEAD` -- so `runReview` sees an
 * ordinary two-commit PR, with no git object from the real (long-gone) PR branch involved.
 *
 * Document text, ALL of it, is pre-seeded into the committed fixture -- this eval (including
 * `--judge fake`) must make ZERO network calls, from a cold checkout with no pre-populated
 * `tools/out/riksdag-text`, full stop (code review round 1 on this bead caught a live-fetch
 * fallback here that made the "offline" CLI test depend on both network reachability and a
 * developer's local cache already having the right documents -- a real CI flakiness risk, not a
 * theoretical one). `tools/data-review-eval/pr326/dokumentstatus/<dok_id>.xml` freezes the live
 * status of the 11 betänkanden PR #326's review depended on (so a bet that has since actually been
 * decided does not silently change this eval's answer); `tools/data-review-eval/pr326/
 * riksdag-text/<dok_id>.xml` holds the full text of every other cited document (the SOUs, Ds and
 * non-bet propositions -- their content never changes once published, so freezing them costs
 * nothing in reproducibility and buys determinism). `--cache-dir` is an ADDITIONAL fallback cache
 * for a dok_id the fixture does not cover (should never happen for this fixture; it exists so the
 * same fetcher code can still serve a future, larger fixture without being rewritten) -- it
 * defaults to this repo's own `tools/out/riksdag-text`, but `tools/eval-data-review.cli.test.ts`
 * passes an empty, isolated temp directory instead, so a fixture coverage gap fails loudly (a
 * network error) rather than silently reading another tool's shared cache.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { writeJsonAtomic } from './lib/json.ts';
import { createTextFetcher } from './lib/riksdag-text.ts';
import { isUndecidedBet } from './lib/decided-by.ts';
import { DEFAULT_REVIEW_MODEL, judgeFor } from './lib/data-review/judge.ts';
import { buildReviewSystemPrompt, loadVerdictRules } from './lib/data-review/prompt.ts';
import { runReview } from './lib/data-review/run.ts';
import { createReviewFileCache } from './lib/data-review/cache.ts';
import {
  renderReviewMarkdown,
  reviewRunReportSchema,
  type ReviewRunReport,
} from './lib/data-review/report.ts';
import {
  evalLabelSchema,
  renderEvalMarkdown,
  scoreReport,
  type EvalLabel,
} from './lib/data-review/eval.ts';

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Builds the scratch git repo from the fixture's `base/`/`head/` snapshots, two commits (`base`
 * branch, then `HEAD`). Every promise file in the fixture is written under
 * `src/data/<term>/promises/<id>.json`, same layout `runReview` expects from a real checkout.
 */
export function buildScratchRepo(fixtureDir: string, term: string): string {
  const root = mkdtempSync(join(tmpdir(), 'eval-data-review-'));
  const promisesDir = join(root, 'src/data', term, 'promises');
  mkdirSync(promisesDir, { recursive: true });

  const baseDir = join(fixtureDir, 'base');
  const headDir = join(fixtureDir, 'head');
  const ids = readdirSync(headDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''));

  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'eval-data-review@example.com');
  git(root, 'config', 'user.name', 'eval-data-review');

  for (const id of ids)
    writeFileSync(join(promisesDir, `${id}.json`), readFileSync(join(baseDir, `${id}.json`)));
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base (pr326 fixture)');
  git(root, 'branch', 'base');

  for (const id of ids)
    writeFileSync(join(promisesDir, `${id}.json`), readFileSync(join(headDir, `${id}.json`)));
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'head (pr326 fixture)');

  return root;
}

/**
 * `fetchText` for the eval. Checked in order: (1) the fixture's own `dokumentstatus/<dok_id>.xml`
 * (the 11 betänkanden, frozen decided/planned status), (2) the fixture's own
 * `riksdag-text/<dok_id>.xml` (every other document PR #326 cited, full text, frozen), (3) a real
 * `createTextFetcher` against `cacheDir` -- a fallback for a dok_id the fixture does not cover,
 * which must never be reached for THIS fixture (every dok_id any of its 55 files cite is one of
 * the 28 committed under (1)/(2)); `tools/eval-data-review.cli.test.ts` points `cacheDir` at an
 * empty temp directory precisely so a coverage gap shows up as a loud network error in that test,
 * never a silent read from this repo's shared `tools/out/riksdag-text`.
 */
export function createEvalTextFetcher(
  fixtureDir: string,
  cacheDir: string,
): (dokId: string) => Promise<string | null> {
  const dokStatusDir = join(fixtureDir, 'dokumentstatus');
  const frozenTextDir = join(fixtureDir, 'riksdag-text');
  const real = createTextFetcher({
    cacheDir,
    refetchIf: (_dokId, cachedXml) => isUndecidedBet(cachedXml),
  });
  return async (dokId) => {
    const frozenStatus = join(dokStatusDir, `${dokId}.xml`);
    if (existsSync(frozenStatus)) return readFileSync(frozenStatus, 'utf8');
    const frozenText = join(frozenTextDir, `${dokId}.xml`);
    if (existsSync(frozenText)) return readFileSync(frozenText, 'utf8');
    return real(dokId);
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      judge: { type: 'string', default: 'claude' },
      model: { type: 'string', default: DEFAULT_REVIEW_MODEL },
      'max-cost': { type: 'string', default: '20' },
      concurrency: { type: 'string', default: '4' },
      fixture: { type: 'string' },
      'out-dir': { type: 'string' },
      'cache-dir': { type: 'string' },
      'review-cache-dir': { type: 'string' },
      term: { type: 'string', default: '2026-2030' },
    },
  });

  const judgeKind = values.judge!;
  if (judgeKind !== 'claude' && judgeKind !== 'fake') {
    throw new Error(
      `eval-data-review: --judge must be 'claude' (local subscription login) or 'fake' (offline); ` +
        `got '${judgeKind}'. There is no 'api' kind here -- this eval never bills per token.`,
    );
  }
  const model = values.model!;
  const maxCostUsd = Number(values['max-cost']);
  if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0)
    throw new Error('--max-cost must be a positive number');
  const concurrency = Number(values.concurrency);
  if (!Number.isFinite(concurrency) || concurrency <= 0)
    throw new Error('--concurrency must be a positive number');
  const term = values.term!;
  const fixtureDir = resolve(values.fixture ?? join(scriptRoot, 'tools/data-review-eval/pr326'));
  const outDir = resolve(values['out-dir'] ?? join(fixtureDir, 'out'));
  mkdirSync(outDir, { recursive: true });

  const labelsPath = join(fixtureDir, 'labels.json');
  const labels = evalLabelSchema
    .array()
    .parse(JSON.parse(readFileSync(labelsPath, 'utf8'))) as EvalLabel[];

  const scratchRoot = buildScratchRepo(fixtureDir, term);
  try {
    const judge = judgeFor(judgeKind, model, false, process.env, { ciApiBilling: false });
    const rulesText = loadVerdictRules(scriptRoot);
    const cacheDir = resolve(values['cache-dir'] ?? join(scriptRoot, 'tools/out/riksdag-text'));
    const fetchText = createEvalTextFetcher(fixtureDir, cacheDir);
    // Persistent, content-addressed cache OUTSIDE the scratch repo (which is deleted at the end of
    // every run): the scratch root's own content never changes between reruns of this same fixture,
    // so a rerun (e.g. retrying a single file that errored with `error_max_turns`) is a cache hit
    // for every other file instead of re-paying its full cost -- same key shape `./cache.ts` uses
    // everywhere else (kind, model, template version, rules hash, exact prompt). Defaults to this
    // repo's own shared `tools/out/data-review-eval-cache` for interactive reruns against real
    // `--judge claude` spend, but `--review-cache-dir` lets `tools/eval-data-review.cli.test.ts`
    // point this at an isolated, empty temp directory instead (code review round 2 on this bead:
    // without this, the CLI test's `--judge fake` run would write into -- and read stale entries
    // from -- the same shared cache a real `--judge claude` run uses, so a committed report's cost
    // figures could silently diverge from what a fresh, uncached run actually spends).
    const reviewCacheDir = resolve(
      values['review-cache-dir'] ?? join(scriptRoot, 'tools/out/data-review-eval-cache'),
    );
    const cache = createReviewFileCache(reviewCacheDir);

    console.log(
      `eval-data-review: judging ${labels.length} fixture files with ${judgeKind}/${model}...`,
    );
    const report: ReviewRunReport = await runReview({
      root: scratchRoot,
      baseRef: 'base',
      headRef: 'HEAD',
      term,
      fetchText,
      judge,
      judgeKind,
      model,
      rulesText,
      maxCostUsd,
      concurrency,
      cache,
      log: (m) => console.error(m),
    });
    reviewRunReportSchema.parse(report);

    const result = scoreReport(report, labels);
    const base = `${model}-${judgeKind}`;
    writeJsonAtomic(join(outDir, `${base}.report.json`), report);
    writeJsonAtomic(join(outDir, `${base}.eval.json`), result);
    writeFileSync(
      join(outDir, `${base}.md`),
      `${renderReviewMarkdown(report)}\n${renderEvalMarkdown(result)}`,
    );

    console.log(renderEvalMarkdown(result));
    console.log(
      `Reports written under ${outDir} (${base}.report.json, ${base}.eval.json, ${base}.md)`,
    );
    // Build, system prompt sanity: never silently review against an empty rules section.
    if (buildReviewSystemPrompt(rulesText).length < 100) {
      throw new Error(
        'eval-data-review: internal error, the rendered system prompt looks too short',
      );
    }
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
}

// Guarded, not a bare top-level `await main()` (hemsida-rbfg.8): `tools/eval-regrounding.ts`
// imports this module's own `buildScratchRepo`/`createEvalTextFetcher`/`git` to reuse the exact
// same PR #326 fixture plumbing rather than duplicating it -- an unconditional `main()` call here
// would run THIS script's own CLI parsing against that OTHER script's `process.argv` the moment it
// is imported as a library, crashing on an unrecognised flag before the importer's own `main` ever
// runs. Running this file directly (`node ... tools/eval-data-review.ts ...`) is unaffected: the
// condition is true exactly when this module is the process entry point.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
