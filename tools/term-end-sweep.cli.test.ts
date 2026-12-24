import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// hemsida-vju3: the sweep must not expire a legislative promise while a law outside its linked
// propositions keyword-matches it and no sfs-judge run has judged the pair.
const cli = join(dirname(fileURLToPath(import.meta.url)), 'term-end-sweep.ts');
const TERM = '2022-2026';
let root: string;

const write = (path: string, data: unknown) => {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};
const promisePath = `src/data/${TERM}/promises/p1.json`;
const verdictOf = () => JSON.parse(readFileSync(join(root, promisePath), 'utf8')).verdict.value;

const git = (...args: string[]) =>
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: root,
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sweep-'));
  write(promisePath, {
    id: 'p1',
    term: TERM,
    title: 't',
    description: 'd',
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Ekonomi och skatter',
    keywords: ['värnskatt'],
    verdict: {
      value: 'unassessed',
      assessedBy: 'ai',
      reasoning: 'Löftet har ännu inte prövats mot dokument.',
      date: '2026-01-01',
      history: [],
    },
    evidence: [],
  });
  write(`out/sfs-store/${TERM}.json`, {
    version: 1,
    term: TERM,
    fetchedAt: '2026-01-01T00:00:00Z',
    laws: {
      'sfs-2024-1': {
        sfs: '2024:1',
        base_sfs: '2024:1',
        title: 'Lag om slopad värnskatt',
        omfattning: null,
        props: ['HB031'],
        bets: [],
        rskr: [],
        ikraft: '2024-01-01',
        url: 'https://example.invalid/2024:1',
      },
    },
    byProp: {},
  });
  write(`out/riksdag-store/${TERM}.json`, {
    version: 1,
    term: TERM,
    cursors: {},
    next_seq: 2,
    documents: {
      HB031: {
        seq: 1,
        dok_id: 'HB031',
        doktyp: 'prop',
        rm: '2023/24',
        beteckning: '1',
        titel: 'Budgetpropositionen för 2024',
        datum: '2023-09-20',
        organ: 'Fi',
        url: 'https://example.invalid/HB031',
        text: '',
      },
    },
  });
  write('out/sfs-text/sfs-2024-1.txt', 'Lag om slopad värnskatt.');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (...args: string[]) =>
  spawnSync(
    process.execPath,
    ['--experimental-strip-types', cli, '--root', root, '--out-dir', join(root, 'out'), ...args],
    { encoding: 'utf8' },
  );
const judgedBy = (name: string, judge_kind: string) => {
  write(`out/sfs-judge-runs/${name}/manifest.json`, { judge_kind });
  write(`out/sfs-judge-runs/${name}/results.json`, { results: [{ id: 'p1::sfs-2024-1' }] });
};

describe('term-end-sweep.ts outside-law check', () => {
  it('lists an unjudged candidate in the dry run', () => {
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('p1: sfs-2024-1');
    const report = readFileSync(join(root, `out/term-end-sweep-${TERM}.md`), 'utf8');
    expect(report).toContain('p1: sfs-2024-1');
  });

  it('refuses --apply and writes nothing', () => {
    const r = run('--apply');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('p1: sfs-2024-1');
    expect(verdictOf()).toBe('unassessed');
  });

  it('does not count a fake-judge run', () => {
    judgedBy('smoke', 'fake');
    expect(run('--apply').status).toBe(1);
  });

  it('applies once a run has judged the pair', () => {
    judgedBy('real', 'claude');
    git('init', '-q');
    git('add', 'src');
    git('commit', '-qm', 'base');
    const r = run('--apply', '--base', 'HEAD');
    expect(r.status, r.stderr).toBe(0);
    expect(verdictOf()).toBe('expired');
  });

  it.each([
    ['a law in scope has no text', 'out/sfs-text'],
    ['the SFS store is missing', 'out/sfs-store'],
  ])('refuses --apply when %s', (_, gone) => {
    rmSync(join(root, gone), { recursive: true });
    const r = run('--apply');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('refusing to apply');
    expect(verdictOf()).toBe('unassessed');
  });

  it('applies anyway with --allow-unjudged-laws', () => {
    git('init', '-q');
    git('add', 'src');
    git('commit', '-qm', 'base');
    const r = run('--apply', '--base', 'HEAD', '--allow-unjudged-laws');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('--allow-unjudged-laws');
    expect(verdictOf()).toBe('expired');
  });
});
