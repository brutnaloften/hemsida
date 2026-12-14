import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import {
  countPdfPages,
  extractChunk,
  inChunkRange,
  makeChunks,
  mergeChunk,
  slugify,
  type RawCandidate,
} from './samarbetsregeringen-2026-extract.ts';

const raw = (over: Partial<RawCandidate> = {}): RawCandidate => ({
  slug: 'Elektrifieringsmal',
  title: 'Elektrifieringsmål för nyförsäljning',
  description: 'Ett elektrifieringsmål för nyförsäljning av fordon införs.',
  page: 3,
  quote: 'Ett elektrifieringsmål för nyförsäljning av fordon införs',
  type: 'legislative',
  area: 'Klimat och miljö',
  ministry: 'Klimat- och näringslivsdepartementet',
  committee: 'TU',
  keywords: ['elektrifiering', ' elbil '],
  ...over,
});

function mockClient(candidates: RawCandidate[], stop_reason = 'end_turn') {
  const calls: unknown[] = [];
  const client = {
    messages: {
      stream: (params: unknown) => {
        calls.push(params);
        return { finalMessage: async () => ({ stop_reason, parsed_output: { candidates } }) };
      },
    },
  } as unknown as Anthropic;
  return { client, calls };
}

describe('helpers', () => {
  it('chunks pages', () => {
    expect(makeChunks(12, 8).map((c) => c.key)).toEqual(['p1-8', 'p9-12']);
  });
  it('slugifies Swedish', () => {
    expect(slugify('Skärpta straff för åklagare!')).toBe('skarpta-straff-for-aklagare');
  });
  it('counts pages heuristically', () => {
    const pdf = Buffer.from('/Type /Pages /Type /Page /Type/Page /Type /Page');
    expect(countPdfPages(pdf)).toBe(3);
    expect(countPdfPages(Buffer.from('nothing'))).toBeNull();
  });
});

describe('extractChunk', () => {
  const chunk = makeChunks(8, 8)[0];

  it('produces schema-valid drafts for all four government parties, dedupes ids, drops out-of-range pages', async () => {
    const { client, calls } = mockClient([raw(), raw(), raw({ title: 'Utanför', page: 99 })]);
    const entries = await extractChunk(client, 'AAAA', chunk, new Set(), '2026-11-27');
    expect(entries.map((e) => e.promise.id)).toEqual([
      'sr2026-elektrifieringsmal',
      'sr2026-elektrifieringsmal-2',
    ]);
    expect(entries[0].promise.verdict.value).toBe('unassessed');
    expect(entries[0].promise.verdict.date).toBe('2026-11-27');
    expect(entries[0].promise.keywords).toEqual(['elektrifiering', 'elbil']);
    expect(entries[0].promise.parties).toEqual(['M', 'C', 'KD', 'L']);
    expect(entries[0].promise.roles).toEqual({
      M: 'government',
      C: 'government',
      KD: 'government',
      L: 'government',
    });
    expect(entries[0].ministry).toBe('Klimat- och näringslivsdepartementet');
    expect(JSON.stringify(calls[0])).toContain('pages 1 to 8');
  });

  it('tolerates off-list type and committee per item', async () => {
    const { client } = mockClient([
      raw({ type: 'bogus' }),
      raw({ title: 'Ok', slug: 'ok', committee: 'XxU' }),
    ]);
    const entries = await extractChunk(client, 'A', chunk, new Set(), '2026-11-27');
    expect(entries).toHaveLength(1);
    expect(entries[0].promise.committee).toBeUndefined();
  });

  it('explains unparseable (truncated) responses', async () => {
    const client = {
      messages: {
        stream: () => ({
          finalMessage: async () => {
            throw new SyntaxError('Unexpected end of JSON input');
          },
        }),
      },
    } as unknown as Anthropic;
    await expect(extractChunk(client, 'AAAA', chunk, new Set(), '2026-11-27')).rejects.toThrow(
      /max_tokens.*smaller --pages-per-chunk/,
    );
  });
});

describe('mergeChunk', () => {
  it('replaces a chunk idempotently', async () => {
    const chunk = makeChunks(8, 8)[0];
    const { client } = mockClient([raw()]);
    const first = await extractChunk(client, 'A', chunk, new Set(), '2026-11-27');
    const once = mergeChunk([], chunk, first);
    const again = mergeChunk(
      once,
      chunk,
      await extractChunk(client, 'A', chunk, new Set(), '2026-11-27'),
    );
    expect(again).toEqual(once);
  });

  it('replaces by page range when the chunking changed (no duplicates)', async () => {
    const { client } = mockClient([raw({ page: 3 }), raw({ title: 'Sju', slug: 'sju', page: 7 })]);
    const [big] = makeChunks(8, 8);
    const old = mergeChunk([], big, await extractChunk(client, 'A', big, new Set(), '2026-11-27'));
    expect(old).toHaveLength(2);
    let merged = old;
    for (const c of makeChunks(8, 4)) {
      const taken = new Set(merged.filter((e) => !inChunkRange(e, c)).map((e) => e.promise.id));
      const fresh = await extractChunk(
        mockClient([raw({ page: c.firstPage })]).client,
        'A',
        c,
        taken,
        '2026-11-27',
      );
      merged = mergeChunk(merged, c, fresh);
    }
    expect(merged.map((e) => e.promise.id)).toEqual([
      'sr2026-elektrifieringsmal',
      'sr2026-elektrifieringsmal-2',
    ]);
    expect(merged.map((e) => e.chunk)).toEqual(['p1-4', 'p5-8']);
  });
});
