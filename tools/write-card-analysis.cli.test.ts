import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
const read = (path: string) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const write = (path: string, value: unknown) =>
  writeFileSync(resolve(root, path), JSON.stringify(value));
const promise = (year: number, id: string, verdict: string) =>
  write(`src/data/${year}-${year + 4}/promises/${id}.json`, {
    id,
    term: `${year}-${year + 4}`,
    title: 'Bygg reaktorer',
    description: 'Bygg reaktorer.',
    source: { id: `valmanifest-${year}-m`, quote: 'bygg reaktorer' },
    parties: ['M'],
    roles: { M: 'opposition' },
    area: 'Energi',
    keywords: ['reaktorer'],
    verdict: { value: verdict, reasoning: '' },
    evidence: [],
  });
const run = (...args: string[]) =>
  execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      resolve(import.meta.dirname, 'write-card-analysis.ts'),
      '--root',
      root,
      '--judge',
      'fake',
      ...args,
    ],
    { encoding: 'utf8', env: { PATH: process.env['PATH'] } },
  );

beforeEach(() => {
  root = mkdtempSync(resolve(tmpdir(), 'card-analysis-'));
  mkdirSync(resolve(root, 'tools'), { recursive: true });
  for (const year of [2018, 2022]) {
    mkdirSync(resolve(root, `src/data/${year}-${year + 4}/promises`), { recursive: true });
    write(`src/data/${year}-${year + 4}/term.json`, {
      id: `${year}-${year + 4}`,
      roles: { M: 'opposition' },
    });
  }
  mkdirSync(resolve(root, 'src/data/sources'));
  promise(2018, 'a18', 'expired');
  promise(2022, 'a22', 'unassessed');
  write('src/data/promised-before.json', { a22: ['a18'] });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('write-card-analysis with the fake judge', () => {
  const texts = () => read('src/data/promised-before-analysis.json');

  it('writes a card once, and again when its data changes', () => {
    // --stale-only writes no card that has not been tried.
    expect(run('--stale-only')).toContain('0 to write');
    expect(texts()).toEqual({});

    expect(run()).toContain('1 written');
    expect(texts().a22.headline).toBe('Moderaterna driver Bygg reaktorer igen');
    // --recheck reads the committed text again; a hand-made one without the party fails it.
    expect(run('--recheck')).toContain('1 written');
    write('src/data/promised-before-analysis.json', { a22: { headline: 'Kravet', text: 'Nej.' } });
    expect(run('--recheck')).toContain('failed the re-check: a22');
    expect(texts().a22.headline).toBe('Moderaterna driver Bygg reaktorer igen');
    expect(run()).toContain('0 to write');

    promise(2018, 'a18', 'fulfilled');
    expect(run('--stale-only')).toContain('1 written');

    // A hand-entered text is checked and kept when its card changes, in an ordinary run too.
    const record = read('tools/promised-before-analysis-record.json');
    write('tools/promised-before-analysis-record.json', {
      a22: { ...record.a22, note: 'by hand' },
    });
    write('src/data/promised-before-analysis.json', { a22: { headline: 'Kravet', text: 'Nej.' } });
    promise(2018, 'a18', 'expired');
    expect(run()).toContain('failed the re-check: a22 (hand-entered, kept)');
    expect(texts().a22.headline).toBe('Kravet');
    expect(read('tools/promised-before-analysis-record.json').a22.note).toBe('by hand');

    write('src/data/promised-before.json', {});
    expect(run()).toContain('1 gone');
    expect(texts()).toEqual({});
  }, 60_000);
});
