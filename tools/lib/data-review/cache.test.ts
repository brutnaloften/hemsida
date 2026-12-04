import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createReviewFileCache,
  createReviewMemoryCache,
  fromCacheEntry,
  toCacheEntry,
  type ReviewCacheEntry,
} from './cache.ts';
import type { FileJudgeResult } from './judge.ts';

const entry: ReviewCacheEntry = {
  findings: [],
  confidence: 'high',
  summary_en: 'looks fine',
  tokens: 1234,
};
const key = 'a'.repeat(64);

describe('toCacheEntry / fromCacheEntry', () => {
  it('drops cost_usd and decision when caching (not worth caching / recomputed on read)', () => {
    const result: FileJudgeResult = { ...entry, decision: 'defensible', cost_usd: 0.01 };
    const cached = toCacheEntry(result);
    expect(cached).toEqual(entry);
    expect('cost_usd' in cached).toBe(false);
    expect('decision' in cached).toBe(false);
  });

  it('recomputes decision fresh on read rather than trusting a stored value', () => {
    const hard = {
      ...entry,
      findings: [
        { category: 'planned_not_decided' as const, severity: 'hard' as const, detail: 'x' },
      ],
    };
    expect(fromCacheEntry(hard).decision).toBe('indefensible');
    expect(fromCacheEntry(entry).decision).toBe('defensible');
    // A cache hit carries no new cost.
    expect(fromCacheEntry(entry).cost_usd).toBeUndefined();
  });

  it('downgrades a low-confidence defensible entry to indefensible on read, same as a fresh call', () => {
    const lowConfidence = { ...entry, confidence: 'low' as const };
    expect(fromCacheEntry(lowConfidence).decision).toBe('indefensible');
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

  it('treats an old-shape entry (a leftover `decision` field) as a cache miss, not an error', () => {
    const cache = createReviewFileCache(dir);
    const oldShape = { ...entry, decision: 'defensible' };
    writeFileSync(resolve(dir, `${key}.json`), JSON.stringify(oldShape));
    expect(cache.has(key)).toBe(true); // the file exists...
    expect(cache.get(key)).toBeUndefined(); // ...but does not parse, so it is a miss, not a throw.
  });

  it('treats a malformed (unparseable) JSON file as a cache miss, not a throw', () => {
    const cache = createReviewFileCache(dir);
    writeFileSync(resolve(dir, `${key}.json`), '{ this is not valid json');
    expect(cache.has(key)).toBe(true);
    expect(() => cache.get(key)).not.toThrow();
    expect(cache.get(key)).toBeUndefined();
  });
});
