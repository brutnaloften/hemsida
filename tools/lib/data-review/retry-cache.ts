/**
 * Content-addressed cache for the RELABEL judge (epic hemsida-rbfg, design R-9): one JSON file per
 * `relabelCacheKey` (`./retry-judge.ts`), written atomically under `tools/out/data-review-cache/
 * retry/`. Same pattern as `./cache.ts` (the blind reviewer's own cache) and `tools/lib/link/
 * cache.ts`, kept as its own module for the same reason `./cache.ts` is not reused by the reviewer:
 * a `RawRelabelResult`'s `documents` has nothing to do with either of those entry shapes.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { writeJsonAtomic } from '../json.ts';
import { relabelDocumentSchema, type RawRelabelResult } from './retry-judge.ts';

/** `RawRelabelResult` minus `cost_usd` (a one-off billing fact, not worth caching — a cache hit
 * reports no new spend regardless), same reasoning as `./cache.ts`'s `ReviewCacheEntry`. */
export const relabelCacheEntrySchema = z.strictObject({
  documents: z.array(relabelDocumentSchema),
  tokens: z.number(),
});
export type RelabelCacheEntry = z.infer<typeof relabelCacheEntrySchema>;

export function toRelabelCacheEntry(result: RawRelabelResult): RelabelCacheEntry {
  return { documents: result.documents, tokens: result.tokens };
}

/** Rebuilds a `RawRelabelResult` from a cache hit; no `cost_usd` (no new spend was made). */
export function fromRelabelCacheEntry(entry: RelabelCacheEntry): RawRelabelResult {
  return { documents: entry.documents, tokens: entry.tokens };
}

export interface RelabelCache {
  has(key: string): boolean;
  get(key: string): RelabelCacheEntry | undefined;
  put(key: string, entry: RelabelCacheEntry): void;
}

/** `tools/out/data-review-cache/retry/`, relative to the repo root (design R-9). */
export function defaultRelabelCacheDir(root: string): string {
  return resolve(root, 'tools/out/data-review-cache/retry');
}

export function createRelabelFileCache(dir: string): RelabelCache {
  mkdirSync(dir, { recursive: true });
  const path = (key: string) => {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error(`bad cache key: ${key}`);
    return resolve(dir, `${key}.json`);
  };
  return {
    has: (key) => existsSync(path(key)),
    // Same "a corrupt or old-shape entry is a cache MISS, not an error" rule as `./cache.ts`: the
    // cache is a pure optimisation, so a schema change or a truncated write should cost one
    // re-paid call per stale entry, not crash the run.
    get: (key) => {
      if (!existsSync(path(key))) return undefined;
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(path(key), 'utf8'));
      } catch {
        return undefined;
      }
      const parsed = relabelCacheEntrySchema.safeParse(raw);
      return parsed.success ? parsed.data : undefined;
    },
    put: (key, entry) => writeJsonAtomic(path(key), entry),
  };
}

export function createRelabelMemoryCache(): RelabelCache & { size(): number } {
  const m = new Map<string, RelabelCacheEntry>();
  return {
    has: (k) => m.has(k),
    get: (k) => m.get(k),
    put: (k, e) => void m.set(k, e),
    size: () => m.size,
  };
}
