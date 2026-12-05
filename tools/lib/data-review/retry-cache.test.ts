import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createRelabelFileCache,
  createRelabelMemoryCache,
  defaultRelabelCacheDir,
  fromRelabelCacheEntry,
  toRelabelCacheEntry,
  type RelabelCacheEntry,
} from './retry-cache.ts';
import type { RawRelabelResult } from './retry-judge.ts';

const entry: RelabelCacheEntry = {
  documents: [
    {
      dok_id: 'abc123',
      label: 'match',
      stage: 'definitive',
      confidence: 'high',
      reason_en: 'ok',
      quote: 'a long enough quote copied verbatim from the document text for testing purposes',
    },
  ],
  tokens: 1234,
};
const key = 'a'.repeat(64);

describe('toRelabelCacheEntry / fromRelabelCacheEntry', () => {
  it('drops cost_usd when caching (a one-off billing fact, not worth caching)', () => {
    const result: RawRelabelResult = { ...entry, cost_usd: 0.03 };
    const cached = toRelabelCacheEntry(result);
    expect(cached).toEqual(entry);
    expect('cost_usd' in cached).toBe(false);
  });

  it('round-trips with no new cost on a cache hit', () => {
    const result = fromRelabelCacheEntry(entry);
    expect(result).toEqual(entry);
    expect(result.cost_usd).toBeUndefined();
  });
});

describe('defaultRelabelCacheDir', () => {
  it('is under tools/out/data-review-cache/retry', () => {
    expect(defaultRelabelCacheDir('/repo')).toBe('/repo/tools/out/data-review-cache/retry');
  });
});

describe('createRelabelMemoryCache', () => {
  it('stores and retrieves entries by key', () => {
    const cache = createRelabelMemoryCache();
    expect(cache.has(key)).toBe(false);
    cache.put(key, entry);
    expect(cache.has(key)).toBe(true);
    expect(cache.get(key)).toEqual(entry);
    expect(cache.size()).toBe(1);
  });
});

describe('createRelabelFileCache', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'retry-cache-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes and reads back an entry, validated against the schema', () => {
    const cache = createRelabelFileCache(dir);
    expect(cache.has(key)).toBe(false);
    cache.put(key, entry);
    expect(cache.has(key)).toBe(true);
    expect(cache.get(key)).toEqual(entry);
  });

  it('rejects a non-hex key', () => {
    const cache = createRelabelFileCache(dir);
    expect(() => cache.put('not-a-hash', entry)).toThrow(/bad cache key/);
  });

  it('a fresh directory has no entries', () => {
    const cache = createRelabelFileCache(dir);
    expect(cache.get(key)).toBeUndefined();
  });

  it('treats a malformed (unparseable) JSON file as a cache miss, not a throw', () => {
    const cache = createRelabelFileCache(dir);
    writeFileSync(resolve(dir, `${key}.json`), '{ this is not valid json');
    expect(cache.has(key)).toBe(true);
    expect(() => cache.get(key)).not.toThrow();
    expect(cache.get(key)).toBeUndefined();
  });

  it('treats an entry that no longer matches the schema as a cache miss', () => {
    const cache = createRelabelFileCache(dir);
    writeFileSync(resolve(dir, `${key}.json`), JSON.stringify({ documents: 'nope' }));
    expect(cache.get(key)).toBeUndefined();
  });
});
