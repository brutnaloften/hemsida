import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

  it('leaves out an Analys page that was built as noindex', () => {
    const dist = mkdtempSync(join(tmpdir(), 'sitemap-'));
    try {
      for (const [id, head] of [
        ['current', ''],
        ['stale', '<meta name="robots" content="noindex">'],
      ] as const) {
        mkdirSync(join(dist, 'lofte', id, 'analys'), { recursive: true });
        writeFileSync(join(dist, 'lofte', id, 'analys', 'index.html'), head);
      }
      const keep = (id: string) =>
        isSitemapPage(`https://example.se/lofte/${id}/analys/`, '2026-2030', dist);
      expect([keep('current'), keep('stale')]).toEqual([true, false]);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });

  it('leaves out a region or kommun page that was built as noindex', () => {
    const dist = mkdtempSync(join(tmpdir(), 'sitemap-'));
    try {
      for (const [path, head] of [
        ['region/skane', '<meta name="robots" content="noindex">'],
        ['kommun/malmo/2022-2026', '<meta name="robots" content="noindex">'],
        ['kommun/malmo', ''],
      ] as const) {
        mkdirSync(join(dist, path), { recursive: true });
        writeFileSync(join(dist, path, 'index.html'), head);
      }
      const keep = (path: string) =>
        isSitemapPage(`https://example.se/${path}/`, '2026-2030', dist);
      expect(['region/skane', 'kommun/malmo/2022-2026', 'kommun/malmo'].map(keep)).toEqual([
        false,
        false,
        true,
      ]);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });
});
