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
  finalizeJudgement,
  judgeFindingSchema,
  reviewConfidenceSchema,
  type FileJudgeResult,
} from './judge.ts';

/**
 * `FileJudgeResult` minus `cost_usd` (a one-off billing fact, not worth caching — a cache hit
 * reports no new spend regardless) AND minus `decision`: `decision` is recomputed on every read
 * (`fromCacheEntry` below) rather than stored, so a cached entry can never go stale against the
 * `decisionFor` rule itself. Storing a frozen `decision` would otherwise require bumping
 * `REVIEW_TEMPLATE_VERSION` for every change to that rule, even one that touches no prompt text
 * (code review round 2 on this bead). `findings` uses the model's own narrower hard/minor-only
 * shape (`judgeFindingSchema`), the same one `FileJudgeResult` carries.
 */
export const reviewCacheEntrySchema = z.strictObject({
  findings: z.array(judgeFindingSchema),
  confidence: reviewConfidenceSchema,
  summary_en: z.string().min(1),
  tokens: z.number(),
});
export type ReviewCacheEntry = z.infer<typeof reviewCacheEntrySchema>;

/** The subset of a `FileJudgeResult` worth caching (drops `cost_usd` and `decision`, see above). */
export function toCacheEntry(result: FileJudgeResult): ReviewCacheEntry {
  return {
    findings: result.findings,
    confidence: result.confidence,
    summary_en: result.summary_en,
    tokens: result.tokens,
  };
}

/** Rebuilds a `FileJudgeResult` from a cache hit: `decision` is recomputed fresh via
 * `finalizeJudgement` (never stored, see `reviewCacheEntrySchema`'s comment); a cache hit carries
 * no `cost_usd` (no new spend was made). */
export function fromCacheEntry(entry: ReviewCacheEntry): FileJudgeResult {
  return { ...finalizeJudgement(entry), tokens: entry.tokens };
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
    // An old-shape, malformed or otherwise corrupt entry (an unparseable JSON.parse — e.g. a
    // truncated write — or a leftover `decision` field from a cache written before
    // `reviewCacheEntrySchema` dropped it) is treated as a cache MISS, not an error: the cache is
    // a pure optimisation, so a schema change or a corrupt file should cost one re-paid call per
    // stale entry, not crash the run (code review rounds 3 and 4: round 3 only guarded the schema
    // mismatch; `JSON.parse` itself can still throw on invalid JSON, which the comment already
    // promised was a miss).
    get: (key) => {
      if (!existsSync(path(key))) return undefined;
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(path(key), 'utf8'));
      } catch {
        return undefined;
      }
      const parsed = reviewCacheEntrySchema.safeParse(raw);
      return parsed.success ? parsed.data : undefined;
    },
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
