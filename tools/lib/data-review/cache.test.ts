import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createReviewFileCache,
  createReviewMemoryCache,
  toCacheEntry,
  type ReviewCacheEntry,
} from './cache.ts';
import type { FileJudgeResult } from './judge.ts';

const entry: ReviewCacheEntry = {
  decision: 'defensible',
  findings: [],
  confidence: 'high',
  summary_en: 'looks fine',
  tokens: 1234,
};
const key = 'a'.repeat(64);

describe('toCacheEntry', () => {
  it('drops cost_usd (a one-off billing fact, not worth caching)', () => {
    const result: FileJudgeResult = { ...entry, cost_usd: 0.01 };
    const cached = toCacheEntry(result);
    expect(cached).toEqual(entry);
    expect('cost_usd' in cached).toBe(false);
  });
});

describe('createReviewMemoryCache', () => {
  it('stores and retrieves entries by key', () => {
    const cache = createReviewMemoryCache();
    expect(cache.has(key)).toBe(false);
    cache.put(key, entry);
    expect(cache.has(key)).toBe(true);
    expect(cache.get(key)).toEqual(entry);
    expect(cache.size()).toBe(1);
  });
});

describe('createReviewFileCache', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'data-review-cache-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes and reads back an entry, validated against the schema', () => {
    const cache = createReviewFileCache(dir);
    expect(cache.has(key)).toBe(false);
    cache.put(key, entry);
    expect(cache.has(key)).toBe(true);
    expect(cache.get(key)).toEqual(entry);
  });

  it('rejects a non-hex key', () => {
    const cache = createReviewFileCache(dir);
    expect(() => cache.put('not-a-hash', entry)).toThrow(/bad cache key/);
  });

  it('a fresh directory has no entries', () => {
    const cache = createReviewFileCache(dir);
    expect(cache.get(key)).toBeUndefined();
  });
});
