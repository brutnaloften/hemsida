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

const run = (...args: string[]) =>
  execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      resolve(import.meta.dirname, 'write-decision-texts.ts'),
      '--root',
      root,
      '--judge',
      'fake',
      ...args,
    ],
    { encoding: 'utf8', env: { PATH: process.env['PATH'] } },
  );

beforeEach(() => {
  root = mkdtempSync(resolve(tmpdir(), 'decision-texts-'));
  mkdirSync(resolve(root, 'src/data/2022-2026/decisions'), { recursive: true });
  mkdirSync(resolve(root, 'src/data/2022-2026/promises'), { recursive: true });
  write(DECISION, JSON.parse(readFileSync(resolve(repo, DECISION), 'utf8')));
  write('src/data/2022-2026/promises/p.json', {
    id: 'p',
    evidence: [{ kind: 'bet', dok_id: 'HB01MJU5', relevance: 'full' }],
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('write-decision-texts with the fake judge', () => {
  it('writes a headline once, and again when the summary changes', () => {
    expect(run('--dry-run')).toContain('1 to write');
    expect(existsSync(resolve(root, TEXT))).toBe(false);

    expect(run('--summary-out', resolve(root, 'summary.json'))).toContain('1 written');
    const first = read(TEXT).headline;
    expect(first.present).toMatch(/^Riksdagen beslutar om Sänkning/);
    expect(first.past).toMatch(/^Riksdagen beslutade om Sänkning/);
    expect(read('summary.json')).toMatchObject({ status: 'complete', sent: 2, remaining: 0 });
    expect(run()).toContain('0 to write');

    write('feedback.json', { '2023-24-mju5': 'Say less.' });
    expect(run('--feedback', resolve(root, 'feedback.json'))).toContain('1 written');

    const decision = read(DECISION);
    write(DECISION, { ...decision, summary: [...decision.summary, 'Mer.'] });
    expect(run()).toContain('1 written');
    expect(read(TEXT).headline.basis).not.toBe(first.basis);
  });

  it('leaves a decision without a headline after one retry', () => {
    // The stand-in drops a title's full stops, so the figure 7.8 becomes one the source lacks.
    write(DECISION, { ...read(DECISION), title: 'Nivån 7.8' });
    const out = run();
    expect(out).toContain('1 retried, 1 left without a headline');
    expect(out).toContain('figure 78');
    expect(existsSync(resolve(root, TEXT))).toBe(false);
  });

  it('skips a decision that no promise touches', () => {
    write('src/data/2022-2026/promises/p.json', { id: 'p', evidence: [] });
    expect(run()).toContain('0 linked to a promise');
  });
});
