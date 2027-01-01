import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { publishedDefaultTerm } from './sitemap-filter.mjs';
import { collectionPatterns, splitTerms, visibleRedirects } from './unpublished-terms.mjs';

const dir = mkdtempSync(join(tmpdir(), 'terms-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(path: string, data: unknown) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), JSON.stringify(data));
}
const source = (id: string, kind: string, date: string) =>
  write(`sources/${id}.json`, { id, kind, date });

write('2018-2022/term.json', { published: false, agreements: ['old-deal'] });
write('2018-2022/promises/old-promise.json', {});
write('2022-2026/term.json', { published: true, agreements: ['deal'] });
write('2022-2026/promises/new-promise.json', {});
// Neither a flag nor a record: hidden too.
write('2026-2030/term.json', {});
write('2030-2034/promises/early.json', {});
source('old-deal', 'government_agreement', '2019-01-11');
source('old-manifesto', 'manifesto', '2018-08-01');
source('deal', 'government_agreement', '2022-10-14');
source('manifesto', 'manifesto', '2022-08-01');
source('speech', 'speech', '2024-06-01');

describe('unpublished terms', () => {
  it('hides every term not explicitly published', () => {
    const { published, hidden } = splitTerms(dir);
    expect(published.map((t) => t.id)).toEqual(['2022-2026']);
    expect(hidden.map((t) => t.id)).toEqual(['2018-2022', '2026-2030', '2030-2034']);
    expect(publishedDefaultTerm(dir)).toBe('2022-2026');
  });

  it('excludes hidden terms and their sources from the content collections', () => {
    const skip = ['!2018-2022/**', '!2026-2030/**', '!2030-2034/**'];
    const patterns = collectionPatterns(dir);
    expect(patterns.promises).toEqual(['*/promises/*.json', ...skip]);
    expect(patterns.terms).toEqual(['*/term.json', ...skip]);
    expect(patterns.statistics).toEqual(['*/statistics/*.json', ...skip]);
    expect(patterns.decisions).toEqual(['*/decisions/*.json', ...skip]);
    expect(patterns.motions).toEqual(['*/motions/*.json', ...skip]);
    expect(patterns.decisionTexts).toEqual(['*/decision-texts/*.json', ...skip]);
    expect(patterns.localMeetings).toEqual(['*/local/*/*/meetings/*.json', ...skip]);
    expect(patterns.localMotions).toEqual(['*/local/*/*/motions.json', ...skip]);
    expect([...patterns.sources].sort()).toEqual(
      ['*.json', '!old-deal.json', '!old-manifesto.json'].sort(),
    );
  });

  it('drops redirects from or to a hidden promise page', () => {
    expect(
      visibleRedirects(
        {
          '/lofte/a': '/lofte/new-promise/',
          '/lofte/b': '/lofte/old-promise/',
          '/lofte/old-promise': '/lofte/new-promise/',
        },
        dir,
      ),
    ).toEqual({ '/lofte/a': '/lofte/new-promise/' });
  });
});

describe('local data of a hidden term', () => {
  it('is matched by no local pattern', () => {
    const files = ['2022-2026', '2026-2030'].flatMap((term) => [
      `${term}/local/kommun/malmo/meetings/2026-12-14.json`,
      `${term}/local/kommun/malmo/motions.json`,
    ]);
    for (const file of files) write(file, {});
    const { localMeetings, localMotions } = collectionPatterns(dir);
    const loaded = [localMeetings, localMotions].flatMap(([include, ...exclude]) =>
      globSync(include!, { cwd: dir, exclude: exclude.map((p) => p.slice(1)) }),
    );
    expect(loaded.sort()).toEqual(files.filter((f) => f.startsWith('2022-2026/')).sort());
  });
});

describe('content collections', () => {
  it('all load through the shared patterns', async () => {
    const seen: unknown[] = [];
    vi.doMock('astro:content', () => ({ defineCollection: (c: unknown) => c }));
    vi.doMock('astro/loaders', () => ({
      glob: (options: { pattern: unknown }) => seen.push(options.pattern),
    }));
    const { collections } = await import('../content.config');
    const expected = collectionPatterns(resolve('src/data'));
    expect(seen).toHaveLength(Object.keys(collections).length);
    // Place records belong to no term, so they are the one collection without a shared pattern.
    expect(seen).toEqual(expect.arrayContaining([...Object.values(expected), '*.json']));
  });
});
