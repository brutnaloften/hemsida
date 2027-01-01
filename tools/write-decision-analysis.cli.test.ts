import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
const repo = resolve(import.meta.dirname, '..');
const read = (path: string) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const write = (path: string, value: unknown) =>
  writeFileSync(resolve(root, path), JSON.stringify(value));

const DECISION = 'src/data/2022-2026/decisions/2023-24-mju5.json';
const TEXT = 'src/data/2022-2026/decision-texts/2023-24-mju5.json';
const PROMISE = 'src/data/2022-2026/promises/p.json';
const promise = (relevance: string) => ({
  id: 'p',
  title: 'Sänkt pris på diesel',
  description: '',
  parties: ['M'],
  roles: { M: 'government' },
  keywords: ['diesel'],
  evidence: [{ kind: 'bet', dok_id: 'HB01MJU5', relevance }],
});
const text = (words: string) =>
  `<dokumentstatus><dokument><html>&lt;p&gt;${words.repeat(20)}&lt;/p&gt;</html></dokument></dokumentstatus>`;

const run = (...args: string[]) =>
  execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      resolve(import.meta.dirname, 'write-decision-analysis.ts'),
      '--root',
      root,
      '--judge',
      'fake',
      '--offline',
      ...args,
    ],
    { encoding: 'utf8', env: { PATH: process.env['PATH'] } },
  );

beforeEach(() => {
  root = mkdtempSync(resolve(tmpdir(), 'decision-analysis-'));
  for (const dir of ['src/data/2022-2026/decisions', 'src/data/2022-2026/promises']) {
    mkdirSync(resolve(root, dir), { recursive: true });
  }
  mkdirSync(resolve(root, 'tools/out/riksdag-text'), { recursive: true });
  write(DECISION, JSON.parse(readFileSync(resolve(repo, DECISION), 'utf8')));
  write(PROMISE, promise('full'));
  for (const id of ['HB01MJU5', 'HB0328']) {
    writeFileSync(
      resolve(root, `tools/out/riksdag-text/${id}.xml`),
      text('Utskottet föreslår att reduktionsplikten sänks. '),
    );
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('write-decision-analysis with the fake judge', () => {
  it('writes once, and again under --stale when the promise link changes', () => {
    expect(run('--dry-run')).toContain('1 to write');
    expect(existsSync(resolve(root, TEXT))).toBe(false);
    expect(run('--summary-out', resolve(root, 'summary.json'))).toContain('1 written');
    const first = read(TEXT).analysis;
    expect(first.meaning.cites).toEqual(['HB01MJU5']);
    expect(read('summary.json')).toMatchObject({ status: 'complete', sent: 2, remaining: 0 });
    expect(run()).toContain('0 to write');

    write(PROMISE, promise('partial'));
    // An empty list with --stale takes only the stored, outdated ones.
    write('ids.json', []);
    expect(run('--ids-file', resolve(root, 'ids.json'), '--stale')).toContain('1 written');
    expect(read(TEXT).analysis.basis).not.toBe(first.basis);
    expect(run('--stale')).toContain('0 to write');
  });

  it('keeps the headline of the file', () => {
    mkdirSync(resolve(root, 'src/data/2022-2026/decision-texts'), { recursive: true });
    const headline = {
      present: 'Riksdagen sänker',
      past: 'Riksdagen sänkte',
      basis: '0000000000000000',
      model: 'sonnet',
    };
    write(TEXT, { id: '2023-24-mju5', headline });
    run();
    expect(read(TEXT).headline).toEqual(headline);
  });

  it('writes nothing for a decision without its documents', () => {
    rmSync(resolve(root, 'tools/out/riksdag-text/HB0328.xml'));
    expect(run()).toContain('no text for HB0328');
    expect(existsSync(resolve(root, TEXT))).toBe(false);
  });
});
