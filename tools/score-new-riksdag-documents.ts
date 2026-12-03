/**
 * Scheduled incremental pipeline: ingest newly published Riksdag documents, fetch their text,
 * score them against promises with Jev only, link the high-scoring pairs to candidates, and open
 * one PR with the result.
 *
 *   node --experimental-strip-types tools/score-new-riksdag-documents.ts [--term 2022-2026]
 *     [--dry-run] [--max-cost <usd>] [--skip-cache-restore]
 *
 * Intended for the scheduled `riksdag-incremental` GitHub Actions workflow (every other week; see
 * hemsida-4np.21). Steps:
 *
 *   1. Restore the `riksdag-text` and `score-cache` archives (`tools/cache-archive.ts fetch`), so
 *      this run never refetches the ~2.5 GB corpus from scratch and reuses prior score results.
 *      Skip with --skip-cache-restore for a local run against an already-populated cache.
 *   2. `tools/ingest-riksdag.ts --term <term>`: moves the per-doktyp cursors forward and updates
 *      `src/data/freshness.json`.
 *   3. `tools/fetch-riksdag-text.ts --term <term>`: fetches the text of documents not already in
 *      the cache, i.e. only the ones step 2 just added.
 *   4. `tools/score.ts` on a generated copy of `tools/score-configs/tido-incremental-v1.json`
 *      with `inputs.documents.since` filled in from the *previous* `riksdag-<term>` freshness
 *      watermark (captured before step 2 moves it), minus the ingest lookback window. Documents
 *      scored in an earlier run fall inside that overlap but are free cache hits (`docs/
 *      scoring-harness.md`), not reprocessed. The config's scorer is hardcoded to `jev`: there is
 *      no flag to switch it to `claude`, which needs an interactive subscription login CI cannot
 *      provide.
 *   5. `tools/link-scores.ts` turns the run's results into `riksdag-candidates/` file changes.
 *   6. If anything changed (candidates or the freshness watermark), commit it on a dated branch
 *      and open one PR for the whole run (not one per document), via `git`/`gh` the same way
 *      `tools/lib/pr.ts` does (no shell interpolation).
 *
 * Nothing here sets or edits a verdict; it only proposes candidates for later review. A run with
 * no previous `riksdag-<term>` freshness watermark refuses to start — run the corpus-wide scoring
 * job (hemsida-4np.18) once first, so there is a watermark to score forward from.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultManifestPath, loadManifest } from './lib/freshness.ts';
import { git } from './lib/pr.ts';
import { addDays, DEFAULT_LOOKBACK_DAYS } from './lib/riksdag-ingest.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    'dry-run': { type: 'boolean', default: false },
    'max-cost': { type: 'string' },
    'skip-cache-restore': { type: 'boolean', default: false },
  },
});
const term = values.term!;
const dryRun = values['dry-run']!;
const today = new Date().toISOString().slice(0, 10);

function run(cmd: string, args: string[]): void {
  console.error(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
}
function nodeRun(script: string, args: string[] = []): void {
  run('node', ['--experimental-strip-types', resolve(root, script), ...args]);
}

// --- 0. Previous watermark, read before ingest moves it. -------------------------------------
const manifestPath = defaultManifestPath(root);
const freshnessId = `riksdag-${term}`;
const previous = loadManifest(manifestPath).datasets[freshnessId];
if (!previous) {
  throw new Error(
    `No "${freshnessId}" entry in ${manifestPath} yet, so there is no watermark to score ` +
      `forward from. Run the corpus-wide scoring job (hemsida-4np.18) once first.`,
  );
}
const since = addDays(previous.latestPeriod, -DEFAULT_LOOKBACK_DAYS);
console.error(`Previous watermark: ${previous.latestPeriod}; scoring documents dated >= ${since}.`);

// --- 1. Restore caches, so this run never refetches the corpus from scratch. ------------------
if (!values['skip-cache-restore']) {
  nodeRun('tools/cache-archive.ts', ['fetch', 'riksdag-text']);
  nodeRun('tools/cache-archive.ts', ['fetch', 'score-cache']);
}

// --- 2. Ingest new documents (moves cursors, updates freshness.json). -------------------------
nodeRun('tools/ingest-riksdag.ts', ['--term', term]);

// --- 3. Fetch text of documents not already cached, i.e. the newly ingested ones. --------------
nodeRun('tools/fetch-riksdag-text.ts', ['--term', term]);

// --- 4. Score the new window with Jev only. -----------------------------------------------------
const templatePath = resolve(root, 'tools/score-configs/tido-incremental-v1.json');
const template = JSON.parse(readFileSync(templatePath, 'utf8')) as Record<string, unknown> & {
  inputs: { documents: Record<string, unknown> };
  budget: { max_cost_usd: number; usd_per_million_tokens: number };
};
if (template.scorer && (template.scorer as { kind: string }).kind !== 'jev') {
  // Belt and suspenders: this pipeline must never run the `claude` scorer kind unattended.
  throw new Error(
    `${templatePath} must use the jev scorer kind in CI, got ${JSON.stringify(template.scorer)}`,
  );
}
const runName = `tido-incremental-${term}-${today}`;
const maxCost = values['max-cost'] ? Number(values['max-cost']) : undefined;
if (maxCost !== undefined && !(maxCost > 0))
  throw new Error('--max-cost must be a positive number');
const generated = {
  ...template,
  name: runName,
  inputs: {
    ...template.inputs,
    documents: { ...template.inputs.documents, since },
  },
  budget: maxCost === undefined ? template.budget : { ...template.budget, max_cost_usd: maxCost },
};
const generatedDir = resolve(root, 'tools/out/score-configs-generated');
mkdirSync(generatedDir, { recursive: true });
const generatedPath = resolve(generatedDir, `${runName}.json`);
writeFileSync(generatedPath, JSON.stringify(generated, null, 2));
console.error(`Generated scoring config: ${generatedPath}`);

if (dryRun) {
  run('node', [
    '--max-old-space-size=4096',
    '--experimental-strip-types',
    resolve(root, 'tools/score.ts'),
    generatedPath,
    '--dry-run',
  ]);
  console.error('Dry run: stopping before a real scoring run, linking and PR.');
  process.exit(0);
}

run('node', [
  '--max-old-space-size=4096',
  '--experimental-strip-types',
  resolve(root, 'tools/score.ts'),
  generatedPath,
]);

const runManifestPath = resolve(root, 'tools/out/runs', runName, 'manifest.json');
const runManifest = JSON.parse(readFileSync(runManifestPath, 'utf8')) as { status: string };
if (runManifest.status !== 'complete') {
  throw new Error(
    `Score run ${runName} did not complete (status: ${runManifest.status}). Nothing was linked ` +
      'or opened as a PR; investigate and re-run (results already sent are cached).',
  );
}

// --- 5. Link scores to candidates. --------------------------------------------------------------
nodeRun('tools/link-scores.ts', ['--run', runName, '--term', term]);

// --- 6. One PR for the whole run, if anything changed. ------------------------------------------
const candidatesDir = `src/data/${term}/riksdag-candidates`;
const changedPaths = git('status', '--porcelain', '--', 'src/data/freshness.json', candidatesDir)
  .split('\n')
  .filter((l) => l.trim().length > 0)
  .map((l) => l.slice(3).trim());

if (changedPaths.length === 0) {
  console.error('No candidate or freshness changes; nothing to open a PR for.');
  process.exit(0);
}

const linkReportPath = resolve(root, 'tools/out/runs', runName, 'link-report.json');
const linkReport = JSON.parse(readFileSync(linkReportPath, 'utf8')) as { summary: unknown };

const branch = `data/riksdag-incremental-${term}-${today}`;
const title = `data(riksdag): incremental scoring ${today} (${term})`;
const body = [
  `Bead: hemsida-4np.21`,
  '',
  `Scheduled incremental Riksdag pipeline for ${today}.`,
  `- Scored documents dated on/after ${since} (previous watermark ${previous.latestPeriod}, ${DEFAULT_LOOKBACK_DAYS}-day lookback) with the \`jev\` scorer only.`,
  `- Run: \`tools/out/runs/${runName}\` (not committed).`,
  `- Link summary: \`\`\`${JSON.stringify(linkReport.summary)}\`\`\``,
  `- Changed files: ${changedPaths.join(', ')}`,
  '',
  'Candidate changes only; no verdict was set or changed. Review each candidate before promoting it to evidence.',
].join('\n');

const baseBranch = git('rev-parse', '--abbrev-ref', 'HEAD');
git('checkout', '-B', branch);
try {
  git('add', '--', ...changedPaths);
  git('commit', '-m', title);
  git('push', '-u', 'origin', branch);
  const pr = execFileSync('gh', ['pr', 'create', '--title', title, '--body', body], {
    cwd: root,
    encoding: 'utf-8',
  }).trim();
  console.error(`PR: ${pr}`);
} finally {
  try {
    git('checkout', baseBranch);
  } catch {
    // Best-effort cleanup; don't mask a real failure above.
  }
}
