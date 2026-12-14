/**
 * Dedicated "reasoning completeness" marker (hemsida-5n3, code review round 1 rework).
 *
 * `src/data/freshness.json`'s `riksdag-<term>` watermark is NOT a completeness proof by itself:
 * `tools/ingest-riksdag.ts` advances it the moment ingestion alone finishes, with no guarantee that
 * `link-pairs`/`judge-sfs` ever judged anything through that date — a bare ingest-only bootstrap run
 * (e.g. commit 3802d60c, PR #319, for `riksdag-2026-2030`) sets it from ingestion alone, "rather than
 * running any scoring/judging against it". `tools/riksdag-incremental.ts`'s own hold-back/revert
 * logic (`shouldHoldBackWatermark`) only ever reverts `freshness.json` back down at the END of a run
 * — by the time it runs, `write-reasoning.ts` (step 9) may already have read the just-advanced,
 * not-yet-validated value, if it read `freshness.json` directly.
 *
 * This file is the fix: a SEPARATE, per-term marker (`src/data/<term>/reasoning-completeness.json`)
 * written ONLY by `tools/riksdag-incremental.ts`'s own orchestration, and only once a run's own
 * link-pairs/judge-sfs steps survived AND the hold-back/revert check did NOT roll the freshness
 * watermark back for this run. `tools/write-reasoning.ts` reads (or is handed, via `--complete-
 * through`) this marker — never `freshness.json` — for the "no decision has been found in riksdagens
 * register" exception (`docs/data-model.md`).
 *
 * It only ever advances in lockstep with the freshness watermark, one run at a time
 * (`canAdvanceCompleteness`): a term that has never had this marker explicitly seeded, or whose
 * marker has fallen behind the freshness watermark for any reason (an ingest-only bootstrap, a
 * previously held-back run, anything else), simply never advances automatically — a gap is never
 * silently bridged. Seeding the first value for a term (confirming the WHOLE register has actually
 * been linked through some date, by whatever means — e.g. after a backfill like hemsida-msh) is a
 * deliberate one-time action, not something any automated run performs on its own.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod/v4';
import { formatIssues, writeJsonAtomic } from './json.ts';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const reasoningCompletenessSchema = z.strictObject({
  /** The register is confirmed searched AND linked through this date (inclusive), for this term. */
  completeThrough: isoDate,
});
export type ReasoningCompleteness = z.infer<typeof reasoningCompletenessSchema>;

export function defaultCompletenessPath(root: string, term: string): string {
  return resolve(root, 'src/data', term, 'reasoning-completeness.json');
}

/** Missing file: no completeness has ever been established for this term. An invalid file throws. */
export function loadCompleteThrough(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  const parsed = reasoningCompletenessSchema.safeParse(JSON.parse(readFileSync(path, 'utf-8')));
  if (!parsed.success) {
    throw new Error(`Invalid reasoning-completeness marker ${path}: ${formatIssues(parsed.error)}`);
  }
  return parsed.data.completeThrough;
}

/**
 * Minor finding, code review round 2: the caller always passes a riksdag ingest watermark
 * (`freshness.ts`'s `latestPeriod`), whose schema allows `YYYY` or `YYYY-MM` as well as a full date —
 * `reasoningCompletenessSchema.parse` below would throw mid-pipeline (after the hold-back revert) if
 * that ever happened here. Riksdag ingest always writes a full `YYYY-MM-DD` in practice (reviewer
 * judged the looser forms theoretical for this caller), so this is left as the schema's own Zod error
 * rather than a bespoke guard; if a future ingest source legitimately writes a coarser period, add a
 * guard here with a clearer message pointing at that mismatch instead of widening this file's own
 * `isoDate`.
 */
export function writeCompleteThrough(path: string, completeThrough: string): void {
  writeJsonAtomic(path, reasoningCompletenessSchema.parse({ completeThrough }));
}

/**
 * Whether a run may advance the completeness marker to this run's own newly-validated watermark:
 * true only when a marker already existed AND exactly matched `previousWatermark` — the freshness
 * watermark this run itself started its window from. Requiring that exact match (rather than merely
 * "a marker exists") is what stops a gap from ever being silently bridged: a marker that is stale
 * (behind the watermark, e.g. because an earlier run advanced the watermark without this marker
 * existing yet, or a previous run was held back while something else nonetheless moved the
 * watermark) blocks any further automatic advance until a human reconciles it, rather than the
 * pipeline assuming the gap never mattered.
 */
export function canAdvanceCompleteness(
  previousCompleteThrough: string | undefined,
  previousWatermark: string,
): boolean {
  return previousCompleteThrough !== undefined && previousCompleteThrough === previousWatermark;
}

/**
 * The full gate `tools/riksdag-incremental.ts` applies before writing a new marker value, pulled out
 * as a pure function so it can be unit-tested directly (code review round 2, minor finding): the
 * `--fake` end-to-end CLI test for "a held-back run leaves the marker untouched" cannot distinguish a
 * correct implementation from a broken one, because under `--fake` the freshness watermark never
 * advances either way, so `watermarkAdvanced` is always false regardless of the hold-back check. This
 * function's own `watermarkAdvanced` parameter can be tested directly instead, at both values.
 */
export function shouldAdvanceCompleteness(
  watermarkAdvanced: boolean,
  previousCompleteThrough: string | undefined,
  previousWatermark: string,
): boolean {
  return watermarkAdvanced && canAdvanceCompleteness(previousCompleteThrough, previousWatermark);
}
