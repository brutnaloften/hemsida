/**
 * After one of the deterministic ingest tools (ingest-budget.ts, ingest-macro.ts,
 * ingest-riksdag.ts) has run and rewritten its data files in the working tree, decide whether a PR
 * is worth opening and write its body -- the script-computed replacement for
 * `.claude/skills/refresh-data/SKILL.md`'s step 4 ("Summarise the diff") in the no-model CI path
 * (hemsida-71s3, .github/workflows/data-ingest.yml).
 *
 *   node --experimental-strip-types tools/ingest-diff-summary.ts --dataset budget|macro|riksdag-2022-2026
 *     [--base-ref HEAD] [--tool-log <path>] [--out <summary.md>]
 *
 * `--base-ref` is the ref to diff the working tree against (default `HEAD`, i.e. "what the ingest
 * tool just changed" -- there is no need for `origin/main` here, unlike riksdag-incremental.ts's
 * verdict-history diff, since this always runs on a fresh checkout of main with nothing committed
 * yet). The skip rule (`computeWatermarkChange` in `tools/lib/ingest-refresh.ts`) combines two
 * freshness notions: by default (matching the skill's own "latestPeriod did not advance" rule), if
 * `src/data/freshness.json`'s `latestPeriod` for this dataset is unchanged, no PR is worth opening,
 * even if some other file happened to change (e.g. the fetchedAt date bump always writes
 * something) -- but for a max-age dataset (`tools/lib/freshness-check.ts`'s `RULES`) that is
 * already permanently closed (one fetch on/after its rule's `closeAfter`), no PR is worth opening
 * either, regardless of what `latestPeriod` says: that dataset will never get new evidence again.
 *
 * Writes `changed`, `previous_period` and `latest_period` to `$GITHUB_OUTPUT` (or prints them to
 * stderr when that is unset, for a local run), and the markdown summary to `--out` (or stdout).
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  computeWatermarkChange,
  DATASETS,
  type DatasetId,
  readJsonAtRef,
  readJsonFile,
  summarizeBudget,
  summarizeMacro,
  summarizeRiksdag,
} from './lib/ingest-refresh.ts';
import { RULES } from './lib/freshness-check.ts';

const root = resolve(import.meta.dirname, '..');

const { values } = parseArgs({
  options: {
    dataset: { type: 'string' },
    'base-ref': { type: 'string', default: 'HEAD' },
    'tool-log': { type: 'string' },
    out: { type: 'string' },
  },
});

const dataset = values.dataset as DatasetId | undefined;
if (!dataset || !(dataset in DATASETS)) {
  throw new Error(
    `--dataset must be one of ${Object.keys(DATASETS).join(', ')}, got ${values.dataset}`,
  );
}
const baseRef = values['base-ref']!;
const config = DATASETS[dataset];

const freshnessPath = 'src/data/freshness.json';
const oldManifest = readJsonAtRef(root, baseRef, freshnessPath) as
  | { datasets?: Record<string, { fetchedAt: string; latestPeriod?: string }> }
  | undefined;
const newManifest = readJsonFile(resolve(root, freshnessPath)) as
  | { datasets?: Record<string, { fetchedAt: string; latestPeriod?: string }> }
  | undefined;

const oldEntry = oldManifest?.datasets?.[config.freshnessId];
const previousPeriod = oldEntry?.latestPeriod;
const newEntry = newManifest?.datasets?.[config.freshnessId];
const latestPeriod = newEntry?.latestPeriod;
// Reconciles the latestPeriod-based "new periods appeared" check with the max-age/closeAfter-
// based "is this dataset still within its staleness window at all" check from
// tools/lib/freshness-check.ts (see computeWatermarkChange's own comment) -- generic over any
// dataset's rule, so a future max-age dataset (riksdag-2026-2030) gets the same closed-dataset
// handling for free once it has a rule there. Both the OLD (base-ref) and NEW (just-fetched)
// entries are needed: the ingest tool always stamps `fetchedAt` with today's date, so checking
// "closed" on the new entry alone would also call the one-time crossing run "closed" and skip
// the final-snapshot PR it should produce.
const { changed, reason: watermarkReason } = computeWatermarkChange(
  oldEntry,
  newEntry,
  RULES[config.freshnessId],
);

let summary: { markdown: string; suspicious: boolean };
if (dataset === 'budget') {
  summary = summarizeBudget(root, baseRef);
} else if (dataset === 'macro') {
  summary = summarizeMacro(root, baseRef);
} else {
  const toolLog = values['tool-log'] ? readTextFileSafe(resolve(values['tool-log'])) : '';
  summary = summarizeRiksdag(previousPeriod, latestPeriod, toolLog);
}

function readTextFileSafe(path: string): string {
  try {
    return readFileSync(path, 'utf-8');
  } catch {
    return '';
  }
}

const markdown = `${watermarkReason}\n\n${summary.markdown}${summary.suspicious ? '\n\n:warning: one or more lines above are flagged suspicious -- check them before merging.' : ''}`;

if (values.out) {
  writeFileSync(resolve(values.out), markdown + '\n');
} else {
  console.log(markdown);
}

function writeGithubOutput(entries: Record<string, string>): void {
  const outputPath = process.env.GITHUB_OUTPUT;
  for (const [key, value] of Object.entries(entries)) {
    const line = `${key}=${value}\n`;
    if (outputPath) {
      appendFileSync(outputPath, line);
    } else {
      console.error(line.trimEnd());
    }
  }
}

writeGithubOutput({
  changed: String(changed),
  previous_period: previousPeriod ?? '',
  latest_period: latestPeriod ?? '',
  suspicious: String(summary.suspicious),
});
