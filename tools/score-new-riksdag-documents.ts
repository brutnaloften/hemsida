/**
 * Scheduled incremental pipeline: ingest newly published Riksdag documents, fetch their text,
 * score them against promises with Jev only, link the high-scoring pairs to candidates, and open
 * one PR with the result.
 *
 *   node --experimental-strip-types tools/score-new-riksdag-documents.ts [--term 2022-2026]
 *     [--bead hemsida-4np.21] [--dry-run] [--max-cost <usd>] [--skip-cache-restore]
 *
 * Intended for the `riksdag-incremental` GitHub Actions workflow (currently `workflow_dispatch`
 * only — see the workflow file for why — meant to run every other week once that's safe). Steps:
 *
 *   1. Restore the `riksdag-text` and `score-cache` archives (`tools/cache-archive.ts fetch`), so
 *      this run never refetches the ~2.5 GB corpus from scratch and reuses prior score results.
 *      Skip with --skip-cache-restore for a local run against an already-populated cache. Only
 *      the text/score caches are restored this way: the ingest *store*
 *      (`tools/out/riksdag-store/<term>.json`, cursors + document metadata) is gitignored and not
 *      archived, so every CI run starts from an empty store and `ingest-riksdag.ts` does a full
 *      metadata backfill (cheap: ~20 requests for the whole term, well under a minute; only the
 *      *text* fetch and the scoring are what the cache restore is there to keep incremental).
 *   2. `tools/ingest-riksdag.ts --term <term>`: moves the per-doktyp cursors forward and updates
 *      `src/data/freshness.json`.
 *   3. `tools/fetch-riksdag-text.ts --term <term>`: fetches the text of documents not already in
 *      the cache, i.e. only the ones step 2 just added (the ingest *store* backfills every run,
 *      but the *text* cache persists across runs via step 1, so this stays incremental).
 *   4. `tools/score.ts` on a generated copy of `tools/score-configs/tido-incremental-v1.json`
 *      with `inputs.documents.since` filled in from the *previous* `riksdag-<term>` freshness
 *      watermark (captured before step 2 moves it), minus the ingest lookback window. Documents
 *      scored in an earlier run fall inside that overlap but are free cache hits (`docs/
 *      scoring-harness.md`), not reprocessed. The config's scorer is hardcoded to `jev`: there is
 *      no flag to switch it to `claude`, which needs an interactive subscription login CI cannot
 *      provide.
 *   5. `tools/link-scores.ts` turns the run's results into `riksdag-candidates/` file changes.
 *   6. Open one PR for the whole run (not one per document) only if something a reviewer would
 *      actually want to look at changed: a candidate file, or the freshness watermark advancing
 *      past where it was before step 2 (so a run that only bumps `fetchedAt` opens nothing). Uses
 *      `tools/lib/pr.ts`'s `git()`/`changedPaths()` (no shell interpolation).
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
import { changedPaths, git } from './lib/pr.ts';
import { addDays, DEFAULT_LOOKBACK_DAYS } from './lib/riksdag-ingest.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    bead: { type: 'string', default: 'hemsida-4np.21' },
    'dry-run': { type: 'boolean', default: false },
    'max-cost': { type: 'string' },
    'skip-cache-restore': { type: 'boolean', default: false },
  },
});
const term = values.term!;
const bead = values.bead!;
const dryRun = values['dry-run']!;
const today = new Date().toISOString().slice(0, 10);
// Full timestamp (not just the date), so two runs the same day never collide on a branch or run
// name — e.g. a manual re-run after a failure, or two workflow_dispatch runs in one day.
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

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
const runName = `tido-incremental-${term}-${stamp}`;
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

// --- 6. One PR for the whole run, only if there is something to review. ------------------------
const candidatesDir = `src/data/${term}/riksdag-candidates`;
const candidatesChanged = changedPaths([candidatesDir]);
const after = loadManifest(manifestPath).datasets[freshnessId];
// A run that ingests nothing new still bumps `fetchedAt`; that alone is never worth a PR, so the
// freshness file is only part of the diff when the watermark itself actually moved.
const watermarkAdvanced = Boolean(after && after.latestPeriod !== previous.latestPeriod);

if (candidatesChanged.length === 0 && !watermarkAdvanced) {
  console.error('No candidate changes and the freshness watermark did not advance; no PR to open.');
  try {
    // Discard the fetchedAt-only bump so a local/manual re-run starts from a clean tree.
    git('checkout', '--', 'src/data/freshness.json');
  } catch {
    // Best-effort; nothing downstream depends on this succeeding.
  }
  process.exit(0);
}

const paths = watermarkAdvanced
  ? [...candidatesChanged, 'src/data/freshness.json']
  : candidatesChanged;

const linkReportPath = resolve(root, 'tools/out/runs', runName, 'link-report.json');
const linkReport = JSON.parse(readFileSync(linkReportPath, 'utf8')) as { summary: unknown };

const branch = `data/riksdag-incremental-${term}-${stamp}`;
const title = `feat(data): riksdag incremental scoring ${today} (${term})`;
const body = [
  `Bead: ${bead}`,
  '',
  `Scheduled incremental Riksdag pipeline for ${today}.`,
  `- Scored documents dated on/after ${since} (previous watermark ${previous.latestPeriod}, ${DEFAULT_LOOKBACK_DAYS}-day lookback) with the \`jev\` scorer only.`,
  `- Run: \`tools/out/runs/${runName}\` (not committed).`,
  `- Link summary: \`\`\`${JSON.stringify(linkReport.summary)}\`\`\``,
  `- Changed files: ${paths.join(', ')}`,
  '',
  'Candidate changes only; no verdict was set or changed. Review each candidate before promoting it to evidence.',
].join('\n');

const baseBranch = git('rev-parse', '--abbrev-ref', 'HEAD');
git('checkout', '-B', branch);
try {
  git('add', '--', ...paths);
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
