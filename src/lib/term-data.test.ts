import { describe, expect, it, vi } from 'vitest';

type FakeEntry<T> = { filePath?: string; data: T };

const promiseEntries: FakeEntry<{ verdict: { value: string } }>[] = [
  { filePath: 'src/data/2022-2026/promises/a.json', data: { verdict: { value: 'fulfilled' } } },
  { filePath: 'src/data/2022-2026/promises/b.json', data: { verdict: { value: 'broken' } } },
  { filePath: 'src/data/2022-2026/promises/c.json', data: { verdict: { value: 'unassessed' } } },
  {
    filePath: 'src/data/2018-2022/promises/d.json',
    data: { verdict: { value: 'fulfilled' } },
  },
  // No term in the path: should be skipped, not grouped under some falsy key.
  { filePath: 'src/data/sources/e.json', data: { verdict: { value: 'fulfilled' } } },
];

const termEntries: FakeEntry<{ id: string; published?: boolean }>[] = [
  { data: { id: '2022-2026', published: true } },
  { data: { id: '2018-2022', published: true } },
];

vi.mock('astro:content', () => ({
  getCollection: vi.fn(async (name: string) => {
    if (name === 'promises') return promiseEntries;
    if (name === 'terms') return termEntries;
    throw new Error(`unexpected collection: ${name}`);
  }),
}));

const { getTerms } = await import('./term-data.ts');

describe('getTerms', () => {
  it('groups promises by term from their file path, oldest term first', async () => {
    const terms = await getTerms();
    expect(terms.map((t) => t.id)).toEqual(['2018-2022', '2022-2026']);
  });

  it('counts only promises whose path matches a term, ignoring unrelated files', async () => {
    const terms = await getTerms();
    const byId = new Map(terms.map((t) => [t.id, t]));
    expect(byId.get('2022-2026')?.promiseCount).toBe(3);
    expect(byId.get('2018-2022')?.promiseCount).toBe(1);
  });

  it('marks a term incomplete while any promise is unassessed', async () => {
    const terms = await getTerms();
    const byId = new Map(terms.map((t) => [t.id, t]));
    expect(byId.get('2022-2026')?.complete).toBe(false);
    expect(byId.get('2018-2022')?.complete).toBe(true);
  });
});
