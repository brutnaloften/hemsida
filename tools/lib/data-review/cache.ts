/**
 * Content-addressed cache for the billed review judge (epic hemsida-bss6, design D-5/D-8): one
 * JSON file per `reviewCacheKey` (`./judge.ts`), written atomically. Same pattern as
 * `tools/lib/link/cache.ts`, but a separate module rather than a reuse of it: the link cache's
 * entry shape is tied to the link judgement schema (`label`/`stage`/`confidence`/`reason`), which
 * has nothing to do with a `FileJudgeResult`'s `findings`/`decision`/`summary_en`.
 *
 * Why this matters beyond "nice to have": design D-8's re-loop re-reviews the new head after every
 * revert round. Reverts restore whole files byte-for-byte to `base`, so a survivor file's review
 * context is byte-identical between rounds and its `reviewCacheKey` is unchanged — without a
 * cache, round 2+ would re-pay the full per-file cost for every survivor just to get the same
 * answer again. hemsida-bss6.3/.5 (the CLI and the revert-and-reloop) are expected to wire this in
 * directly; it is defined here, next to the key function, so neither bead has to re-derive the
 * entry shape from `FileJudgeResult`.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { writeJsonAtomic } from '../json.ts';
import {
  judgeFindingSchema,
  reviewConfidenceSchema,
  reviewDecisionSchema,
  type FileJudgeResult,
} from './judge.ts';

/** Same shape as `FileJudgeResult` minus `cost_usd` (a one-off billing fact, not worth caching —
 * a cache hit reports no new spend regardless). `findings` uses the model's own narrower
 * hard/minor-only shape (`judgeFindingSchema`), the same one `FileJudgeResult` carries. */
export const reviewCacheEntrySchema = z.strictObject({
  decision: reviewDecisionSchema,
  findings: z.array(judgeFindingSchema),
  confidence: reviewConfidenceSchema,
  summary_en: z.string().min(1),
  tokens: z.number(),
});
export type ReviewCacheEntry = z.infer<typeof reviewCacheEntrySchema>;

/** The subset of a `FileJudgeResult` worth caching (drops `cost_usd`, see above). */
export function toCacheEntry(result: FileJudgeResult): ReviewCacheEntry {
  const { cost_usd: _cost_usd, ...entry } = result;
  return entry;
}

export interface ReviewCache {
  has(key: string): boolean;
  get(key: string): ReviewCacheEntry | undefined;
  put(key: string, entry: ReviewCacheEntry): void;
}

export function createReviewFileCache(dir: string): ReviewCache {
  mkdirSync(dir, { recursive: true });
  const path = (key: string) => {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error(`bad cache key: ${key}`);
    return resolve(dir, `${key}.json`);
  };
  return {
    has: (key) => existsSync(path(key)),
    get: (key) =>
      existsSync(path(key))
        ? reviewCacheEntrySchema.parse(JSON.parse(readFileSync(path(key), 'utf8')))
        : undefined,
    put: (key, entry) => writeJsonAtomic(path(key), entry),
  };
}

export function createReviewMemoryCache(): ReviewCache & { size(): number } {
  const m = new Map<string, ReviewCacheEntry>();
  return {
    has: (k) => m.has(k),
    get: (k) => m.get(k),
    put: (k, e) => void m.set(k, e),
    size: () => m.size,
  };
}
