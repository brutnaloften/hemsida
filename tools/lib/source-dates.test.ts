import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadSourceDates, promiseMadeOn } from './source-dates.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('source dates (hemsida-k75u)', () => {
  it('reads each source date and leaves out a source without one', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'source-dates-'));
    dirs.push(root);
    mkdirSync(resolve(root, 'src/data/sources'), { recursive: true });
    writeFileSync(
      resolve(root, 'src/data/sources/a.json'),
      JSON.stringify({ id: 'a', title: 'A', date: '2026-07-03' }),
    );
    writeFileSync(resolve(root, 'src/data/sources/b.json'), JSON.stringify({ id: 'b' }));
    const dates = loadSourceDates(root);
    expect([...dates]).toEqual([['a', '2026-07-03']]);
    expect(promiseMadeOn({ source: { id: 'a' } }, dates)).toBe('2026-07-03');
    expect(promiseMadeOn({ source: { id: 'b' } }, dates)).toBeUndefined();
    expect(promiseMadeOn({}, dates)).toBeUndefined();
  });

  it('gives an empty map for a root without sources', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'source-dates-'));
    dirs.push(root);
    expect(loadSourceDates(root).size).toBe(0);
  });

  it('knows the real sources, e.g. the C manifesto of 2026', () => {
    const dates = loadSourceDates(resolve(import.meta.dirname, '../..'));
    expect(dates.get('valmanifest-2026-c')).toBe('2026-07-03');
  });
});
