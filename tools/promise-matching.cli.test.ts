import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
const read = (path: string) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const add = (year: number, id: string, title: string) => {
  const dir = resolve(root, `src/data/${year}-${year + 4}/promises`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, `${id}.json`),
    JSON.stringify({
      id,
      source: { id: `valmanifest-${year}-m`, quote: title },
      parties: ['M'],
      area: 'Energi',
      type: 'legislative',
      title,
      description: title,
      verdict: { value: 'unassessed' },
    }),
  );
};
const tool = (name: string) =>
  execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      resolve(import.meta.dirname, name),
      '--root',
      root,
      '--judge',
      'fake',
    ],
    { encoding: 'utf8', env: { PATH: process.env['PATH'] } },
  );
const run = () => `${tool('match-promises.ts')}${tool('check-recurrences.ts')}`;

beforeEach(() => {
  root = mkdtempSync(resolve(tmpdir(), 'matching-'));
  mkdirSync(resolve(root, 'tools'), { recursive: true });
  add(2018, 'a18', 'Bygg nya kärnkraftsreaktorer');
  add(2022, 'a22', 'Bygg nya kärnkraftsreaktorer');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('matching and second check with the fake judge', () => {
  it('matches, then asks only about promises added since', () => {
    run();
    expect(read('src/data/promised-before.json')).toEqual({ a22: ['a18'] });
    expect(Object.keys(read('tools/promise-match-record.json'))).toEqual(['a18', 'a22']);

    expect(run()).toContain('nothing to match');

    add(2026, 'a26', 'Bygg nya kärnkraftsreaktorer');
    // The caches are gone in CI; the committed files must be enough.
    rmSync(resolve(root, 'tools/out'), { recursive: true, force: true });
    const log = run();
    expect(log).toContain('3 manifesto promises, 1 new or changed');
    expect(log).toContain('3 pairs, 2 without a committed answer');
    expect(read('src/data/promised-before.json')).toEqual({
      a22: ['a18'],
      a26: ['a18', 'a22'],
    });
    expect(existsSync(resolve(root, 'tools/out/match-report.md'))).toBe(true);
  }, 60_000);
});
