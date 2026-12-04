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
 *     [--max-cost <usd>] [--concurrency N] [--out-dir <dir>] [--fixture <dir>]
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
 * ordinary two-commit PR, with no git object from the real (long-gone) PR branch involved. Document
 * text: the fixture's own `dokumentstatus/<dok_id>.xml` freezes the live status of the 11 betänkanden
 * PR #326's review depended on (so a bet that has since actually been decided does not silently change
 * this eval's answer); every OTHER cited document is fetched on demand into this repo's own
 * `tools/out/riksdag-text` cache (design D-12 -- unchanging content, safe to (re)fetch over the real
 * network, exactly like a standalone review job would).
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
import { fileURLToPath } from 'node:url';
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
 * `fetchText` for the eval: the fixture's own `dokumentstatus/<dok_id>.xml` wins when present
 * (freezes the 11 betänkandens' decided/planned status); anything else falls through to the real
 * `createTextFetcher`, cached in THIS repo's own `tools/out/riksdag-text` (shared with every other
 * tool here, never the fixture -- unchanging document content is fine to (re)fetch, design D-12).
 */
export function createEvalTextFetcher(
  fixtureDir: string,
  realCacheDir: string,
): (dokId: string) => Promise<string | null> {
  const dokStatusDir = join(fixtureDir, 'dokumentstatus');
  const real = createTextFetcher({
    cacheDir: realCacheDir,
    refetchIf: (_dokId, cachedXml) => isUndecidedBet(cachedXml),
  });
  return async (dokId) => {
    const frozen = join(dokStatusDir, `${dokId}.xml`);
    if (existsSync(frozen)) return readFileSync(frozen, 'utf8');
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
    const fetchText = createEvalTextFetcher(
      fixtureDir,
      resolve(scriptRoot, 'tools/out/riksdag-text'),
    );
    // Persistent, content-addressed cache OUTSIDE the scratch repo (which is deleted at the end of
    // every run): the scratch root's own content never changes between reruns of this same fixture,
    // so a rerun (e.g. retrying a single file that errored with `error_max_turns`) is a cache hit
    // for every other file instead of re-paying its full cost -- same key shape `./cache.ts` uses
    // everywhere else (kind, model, template version, rules hash, exact prompt).
    const cache = createReviewFileCache(resolve(scriptRoot, 'tools/out/data-review-eval-cache'));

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

await main();
