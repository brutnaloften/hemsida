import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSitemapPage, publishedDefaultTerm } from './sitemap-filter.mjs';

describe('sitemap filter', () => {
  it('finds the latest published term', () => {
    expect(publishedDefaultTerm(resolve('src/data'))).toMatch(/^\d{4}-\d{4}$/);
  });

  it('keeps canonical pages only', () => {
    const keep = (path: string) => isSitemapPage(`https://example.se${path}`, '2026-2030');
    expect(
      [
        '/',
        '/2022-2026/',
        '/2026-2030/facit/',
        '/budget/stat/',
        '/skicka-in/',
        '/integritet/',
      ].every(keep),
    ).toBe(true);
    expect(['/2026-2030/', '/search/', '/partier/m/', '/budget/', '/inskick/'].some(keep)).toBe(
      false,
    );
  });
});
