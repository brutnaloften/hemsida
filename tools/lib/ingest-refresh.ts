/**
 * Pure helpers behind `tools/ingest-diff-summary.ts`, the script `.github/workflows/data-ingest.yml`
 * runs after each deterministic ingest tool (`ingest-budget.ts`, `ingest-macro.ts`,
 * `ingest-riksdag.ts`) to decide whether a PR is worth opening and to write its body.
 *
 * This turns `.claude/skills/refresh-data/SKILL.md`'s step 4 ("Summarise the diff") checklist --
 * new periods, restated values, schema/shape changes -- into something a script computes, since
 * these workflows have no model in the loop to write that summary by hand. It is deliberately
 * structural (added/removed/changed keys), not semantic: it cannot judge whether a restatement is
 * *plausible*, only report that one happened, same as a human skimming `git diff --stat` would.
 */
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { hasCloseAfter, isClosed, type Rule } from './freshness-check.ts';

export type DatasetId = 'budget' | 'macro' | 'riksdag-2022-2026';

export interface DatasetConfig {
  /** Key in src/data/freshness.json. */
  freshnessId: string;
  /** Git-tracked data files (relative to repo root) that the ingest tool may rewrite, besides
   * freshness.json itself. Empty for riksdag-2022-2026: its store is gitignored
   * (tools/out/riksdag-store/), so the only tracked file that ever changes is freshness.json. */
  trackedFiles: string[];
}

export const DATASETS: Record<DatasetId, DatasetConfig> = {
  budget: {
    freshnessId: 'budget',
    trackedFiles: [
      'src/data/budget/meta.json',
      'src/data/budget/expenditure.json',
      'src/data/budget/revenue.json',
    ],
  },
  macro: {
    freshnessId: 'macro',
    trackedFiles: ['src/data/budget/macro.json'],
  },
  'riksdag-2022-2026': {
    freshnessId: 'riksdag-2022-2026',
    trackedFiles: [],
  },
};

/** Reads `path` as JSON from the working tree, or `undefined` if it does not exist. */
export function readJsonFile(path: string): unknown | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, 'utf-8'));
}

/** Reads `path` as JSON at `ref` via `git show`, or `undefined` if it did not exist there. */
export function readJsonAtRef(root: string, ref: string, path: string): unknown | undefined {
  try {
    const text = execFileSync('git', ['show', `${ref}:${path}`], { cwd: root, encoding: 'utf-8' });
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export interface KeyedArrayDiff {
  added: string[];
  removed: string[];
  /** Keys present both before and after whose entry (minus `keyField`) serialises differently. */
  changed: string[];
  /** Object.keys() of one entry differs between an added-vs-kept pair and an old one (sorted,
   * de-duplicated) -- a signal the row shape itself changed, not just its values. */
  shapeChanged: boolean;
}

/** Diffs two arrays of objects matched by `keyField` (e.g. `kod`), ignoring order. */
export function diffKeyedArray(
  oldArr: Record<string, unknown>[] | undefined,
  newArr: Record<string, unknown>[] | undefined,
  keyField: string,
): KeyedArrayDiff {
  const oldByKey = new Map((oldArr ?? []).map((o) => [String(o[keyField]), o]));
  const newByKey = new Map((newArr ?? []).map((o) => [String(o[keyField]), o]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const key of newByKey.keys()) if (!oldByKey.has(key)) added.push(key);
  for (const key of oldByKey.keys()) if (!newByKey.has(key)) removed.push(key);
  for (const [key, oldEntry] of oldByKey) {
    const newEntry = newByKey.get(key);
    if (newEntry && JSON.stringify(oldEntry) !== JSON.stringify(newEntry)) changed.push(key);
  }
  const shapeOf = (o: Record<string, unknown>) => Object.keys(o).sort().join(',');
  const oldShape = oldArr && oldArr.length > 0 ? shapeOf(oldArr[0]!) : undefined;
  const newShape = newArr && newArr.length > 0 ? shapeOf(newArr[0]!) : undefined;
  const shapeChanged = oldShape !== undefined && newShape !== undefined && oldShape !== newShape;
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort(), shapeChanged };
}

export interface RecordDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

/** Diffs two `Record<string, value>` maps (e.g. macro's `kpi.values`/`bnp.values` by year). */
export function diffRecord(
  oldRec: Record<string, unknown> | undefined,
  newRec: Record<string, unknown> | undefined,
): RecordDiff {
  const o = oldRec ?? {};
  const n = newRec ?? {};
  const added = Object.keys(n)
    .filter((k) => !(k in o))
    .sort();
  const removed = Object.keys(o)
    .filter((k) => !(k in n))
    .sort();
  const changed = Object.keys(o)
    .filter((k) => k in n && JSON.stringify(o[k]) !== JSON.stringify(n[k]))
    .sort();
  return { added, removed, changed };
}

export interface WatermarkChange {
  /** Whether the diff is worth a PR. */
  changed: boolean;
  /** One-line explanation, for the PR header. */
  reason: string;
}

/**
 * Decides whether `src/data/freshness.json`'s watermark for one dataset moved enough to be worth
 * a PR, reconciling the two different freshness notions a dataset can have (`docs/riksdag-
 * linking.md`, "Dataset freshness and closing a term", is the long version; `tools/lib/freshness-
 * check.ts` is the source of truth for both notions here):
 *
 *  - "did new document periods appear" -- `latestPeriod` advancing. This is the only check that
 *    makes sense for an *annual* dataset (budget, macro, statistics), and is also right for a
 *    *max-age* dataset that is still within its staleness window (it may yet get new periods).
 *  - "is this dataset still within its staleness window at all" -- a *max-age* dataset with a
 *    `closeAfter` date is a permanently final snapshot once one fetch lands on/after that date
 *    (`isClosed` in `freshness-check.ts`): `checkFreshness` never flags it stale again, no matter
 *    what `latestPeriod` says.
 *
 * This needs BOTH the old (base-ref) and new (just-fetched) manifest entries, not just the new
 * one, because the ingest tool stamps `fetchedAt` with today's date on every run -- so checking
 * `isClosed` only on `newEntry` would say "closed" on every run from `closeAfter` onward,
 * including the very first one, which is exactly the run that needs to produce the final,
 * reviewable PR. The three-way rule:
 *
 *  1. `oldEntry` was ALREADY closed (its own `fetchedAt` already on/after `closeAfter`, before
 *     this run) -- stays closed forever, nothing to do.
 *  2. `oldEntry` was NOT yet closed but `newEntry` now IS -- this run's fetch is the one-time
 *     crossing event: open a "final snapshot" PR even if `latestPeriod` itself didn't move,
 *     since this is the commit that needs to be reviewed and land on `main`.
 *  3. Neither is closed (or `rule` has no `closeAfter` at all, e.g. an annual dataset) -- fall
 *     back to the plain `latestPeriod`-advanced check.
 *
 * `rule` is generic: it applies to any max-age+closeAfter dataset, including a future one with no
 * code of its own here (e.g. `riksdag-2026-2030`, once `tools/lib/freshness-check.ts` gets a rule
 * for it) -- this function never special-cases a dataset id.
 */
export function computeWatermarkChange(
  oldEntry: { fetchedAt: string; latestPeriod?: string } | undefined,
  newEntry: { fetchedAt: string; latestPeriod?: string } | undefined,
  rule: Rule | undefined,
): WatermarkChange {
  const previousPeriod = oldEntry?.latestPeriod;
  const latestPeriod = newEntry?.latestPeriod;

  if (hasCloseAfter(rule)) {
    if (oldEntry && isClosed(rule, oldEntry)) {
      return {
        changed: false,
        reason:
          `dataset is permanently closed (final snapshot fetched ${oldEntry.fetchedAt}, ` +
          `on/after closeAfter ${rule.closeAfter}): nothing to do.`,
      };
    }
    if (newEntry && isClosed(rule, newEntry)) {
      return {
        changed: true,
        reason:
          `dataset crosses its closeAfter date this run (fetched ${newEntry.fetchedAt}, ` +
          `on/after closeAfter ${rule.closeAfter}): final snapshot -- opening a PR to close it out.`,
      };
    }
  }

  const changed = previousPeriod !== latestPeriod && latestPeriod !== undefined;
  return {
    changed,
    reason: changed
      ? `latestPeriod advanced ${previousPeriod ?? '(none)'} -> ${latestPeriod}.`
      : `latestPeriod unchanged (${latestPeriod ?? previousPeriod ?? '(none)'}): nothing new upstream, skipping the PR.`,
  };
}

/** New entries in `newYears` not present in `oldYears`. */
export function newYears(
  oldYears: number[] | undefined,
  newYears_: number[] | undefined,
): number[] {
  const old = new Set(oldYears ?? []);
  return (newYears_ ?? []).filter((y) => !old.has(y)).sort((a, b) => a - b);
}

export interface DiffSummary {
  /** Markdown body for the "diff summary" section of the PR. */
  markdown: string;
  /** True when at least one line looked suspicious enough to call out (schema/shape change, or a
   * removed row/key) -- never blocks the PR, just makes it stand out in review. */
  suspicious: boolean;
}

function bulletsOrNone(lines: string[]): string {
  return lines.length > 0 ? lines.map((l) => `- ${l}`).join('\n') : '- (none)';
}

/** Budget-specific summary: `meta.json` (years), `expenditure.json` (anslag), `revenue.json` (titlar). */
export function summarizeBudget(root: string, baseRef: string): DiffSummary {
  const oldMeta = readJsonAtRef(root, baseRef, 'src/data/budget/meta.json') as
    | { years: number[] }
    | undefined;
  const newMeta = readJsonFile(resolve(root, 'src/data/budget/meta.json')) as
    | { years: number[] }
    | undefined;
  const oldExp = readJsonAtRef(root, baseRef, 'src/data/budget/expenditure.json') as
    | { anslag: Record<string, unknown>[] }
    | undefined;
  const newExp = readJsonFile(resolve(root, 'src/data/budget/expenditure.json')) as
    | { anslag: Record<string, unknown>[] }
    | undefined;
  const oldRev = readJsonAtRef(root, baseRef, 'src/data/budget/revenue.json') as
    | { titlar: Record<string, unknown>[] }
    | undefined;
  const newRev = readJsonFile(resolve(root, 'src/data/budget/revenue.json')) as
    | { titlar: Record<string, unknown>[] }
    | undefined;

  const years = newYears(oldMeta?.years, newMeta?.years);
  const anslag = diffKeyedArray(oldExp?.anslag, newExp?.anslag, 'kod');
  const titlar = diffKeyedArray(oldRev?.titlar, newRev?.titlar, 'kod');

  let suspicious = anslag.removed.length > 0 || titlar.removed.length > 0;
  suspicious ||= anslag.shapeChanged || titlar.shapeChanged;

  const lines = [
    `**New periods:** years ${bulletList(years)} added to \`meta.json\`.`,
    `**New anslag:** ${anslag.added.length} (${sample(anslag.added)}).`,
    `**Restated anslag:** ${anslag.changed.length} -- expected on a new release (anslag are restated across releases, see docs/budget-data.md).`,
    anslag.removed.length > 0
      ? `**Removed anslag (suspicious):** ${anslag.removed.length} (${sample(anslag.removed)}) -- confirm these are discontinued (year-suffixed code) and not a dropped row.`
      : '**Removed anslag:** none.',
    anslag.shapeChanged
      ? '**Anslag row shape changed (suspicious):** new/removed field on anslag entries.'
      : '',
    `**New revenue titlar:** ${titlar.added.length} (${sample(titlar.added)}).`,
    `**Restated titlar:** ${titlar.changed.length} -- expected on a new release.`,
    titlar.removed.length > 0
      ? `**Removed titlar (suspicious):** ${titlar.removed.length} (${sample(titlar.removed)}).`
      : '**Removed titlar:** none.',
    titlar.shapeChanged
      ? '**Revenue titel row shape changed (suspicious):** new/removed field on titel entries.'
      : '',
  ].filter(Boolean);

  return { markdown: bulletsOrNone(lines), suspicious };
}

/** Macro-specific summary: `macro.json` (kpi.values / bnp.values by year). */
export function summarizeMacro(root: string, baseRef: string): DiffSummary {
  type MacroShape = {
    years: number[];
    kpi: { values: Record<string, number> };
    bnp: { values: Record<string, number | null> };
  };
  const old = readJsonAtRef(root, baseRef, 'src/data/budget/macro.json') as MacroShape | undefined;
  const now = readJsonFile(resolve(root, 'src/data/budget/macro.json')) as MacroShape | undefined;

  const years = newYears(old?.years, now?.years);
  const kpi = diffRecord(old?.kpi.values, now?.kpi.values);
  const bnp = diffRecord(old?.bnp.values, now?.bnp.values);

  const lines = [
    `**New periods:** years ${bulletList(years)} added.`,
    `**KPI restated:** ${kpi.changed.length} year(s) changed (${sample(kpi.changed)}) -- small revisions to recent years are normal.`,
    kpi.removed.length > 0 ? `**KPI years removed (suspicious):** ${sample(kpi.removed)}.` : '',
    `**BNP restated:** ${bnp.changed.length} year(s) changed (${sample(bnp.changed)}) -- preliminary GDP is revised later, so small changes to the latest years are expected; large changes to old years are not.`,
    bnp.removed.length > 0 ? `**BNP years removed (suspicious):** ${sample(bnp.removed)}.` : '',
  ].filter(Boolean);

  const suspicious = kpi.removed.length > 0 || bnp.removed.length > 0;
  return { markdown: bulletsOrNone(lines), suspicious };
}

/** Riksdag has no committed data diff (the store is gitignored): report the tool's own counters
 * (parsed from its stdout) plus the freshness watermark move. */
export function summarizeRiksdag(
  previousPeriod: string | undefined,
  latestPeriod: string | undefined,
  toolLog: string,
): DiffSummary {
  const doneLine = toolLog.split('\n').find((l) => l.startsWith('Done. '));
  const lines = [
    `**Watermark:** ${previousPeriod ?? '(none)'} -> ${latestPeriod ?? '(unchanged)'}.`,
    doneLine
      ? `**Tool report:** ${doneLine.replace(/^Done\.\s*/, '')}`
      : '**Tool report:** (not captured)',
    '**Schema/shape changes:** not applicable -- the document store is gitignored and never committed; only `src/data/freshness.json` is tracked.',
  ];
  return { markdown: bulletsOrNone(lines), suspicious: false };
}

function bulletList(xs: (string | number)[]): string {
  return xs.length > 0 ? xs.join(', ') : '(none)';
}

function sample(xs: string[], n = 8): string {
  if (xs.length === 0) return 'none';
  const shown = xs.slice(0, n).join(', ');
  return xs.length > n ? `${shown}, ... (${xs.length - n} more)` : shown;
}
