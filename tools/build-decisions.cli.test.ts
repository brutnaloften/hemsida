import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, 'build-decisions.ts');
let root: string;

const at = (path: string) => join(root, path);
const file = 'src/data/2022-2026/decisions/2023-24-mju5.json';
const textFile = 'tools/out/riksdag-text/HB01MJU5.xml';

const write = (path: string, data: unknown) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), JSON.stringify(data));
};
const sfsStore = (term: string, laws: Record<string, unknown> = {}) =>
  write(`tools/out/sfs-store/${term}.json`, {
    version: 1,
    term,
    fetchedAt: '2026-01-01T00:00:00Z',
    laws,
    byProp: {},
  });
const law = {
  sfs: '2023:738',
  title: 'Lag om ändring',
  base_sfs: '2017:1201',
  omfattning: null,
  ikraft: '2024-01-01',
  props: [],
  bets: ['2023/24:MJU5'],
  rskr: [],
  url: 'https://example.invalid',
};

// The job summary of the CI run that executes this test must not get the fixture's findings.
const runWith = (summary: string, ...args: string[]) =>
  spawnSync(process.execPath, ['--experimental-strip-types', cli, '--root', root, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
  });
const run = (...args: string[]) => runWith('', ...args);
const laws = () =>
  (JSON.parse(readFileSync(at(file), 'utf8')) as { laws: { sfs: string }[] }).laws.map(
    (l) => l.sfs,
  );

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'decisions-'));
  mkdirSync(dirname(at(textFile)), { recursive: true });
  copyFileSync(join(here, 'lib/fixtures/decisions/hb01mju5.xml'), at(textFile));
  const doc = (seq: number, dok_id: string, rm: string) => ({
    seq,
    dok_id,
    doktyp: 'bet',
    rm,
    beteckning: 'MJU5',
    titel: 't',
    datum: '2023-11-01',
    organ: 'MJU',
    url: 'https://example.invalid',
    text: 'https://example.invalid',
  });
  write('tools/out/riksdag-store/2022-2026.json', {
    version: 1,
    term: '2022-2026',
    cursors: {},
    next_seq: 4,
    documents: {
      HB01MJU5: doc(1, 'HB01MJU5', '2023/24'),
      HB01MJU99: doc(2, 'HB01MJU99', '2023/24'),
      H901MJU5: doc(3, 'H901MJU5', '2021/22'),
    },
  });
  sfsStore('2018-2022');
  sfsStore('2022-2026', { 'sfs-2023-738': law });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('build-decisions', () => {
  it('writes once, then nothing, and --check sees a changed file', () => {
    expect(run('--dry-run').stdout).toContain('1 files would be written');
    expect(existsSync(at(file))).toBe(false);
    const first = run();
    expect(first.status).toBe(0);
    expect(first.stdout).toContain('1 files written');
    expect(first.stdout).toContain('skipped, term 2018-2022: 1 (H901MJU5)');
    expect(first.stdout).toContain('no cached text: 1 (HB01MJU99)');
    expect(laws()).toEqual(['2023:738']);
    expect(run().stdout).toContain('0 files written');
    expect(run('--check').status).toBe(0);

    const changed = readFileSync(at(file), 'utf8').replace('"MJU"', '"XXX"');
    writeFileSync(at(file), changed);
    const check = run('--check');
    expect(check.status).toBe(1);
    expect(check.stdout).toContain('2022-2026/2023-24-mju5');
    expect(readFileSync(at(file), 'utf8')).toBe(changed);
  });

  it('keeps the laws and the file when a cache is missing', () => {
    run();
    rmSync(at('tools/out/sfs-store'), { recursive: true });
    const noStore = run();
    expect(noStore.status).toBe(0);
    expect(noStore.stdout).toContain('no SFS store for 2022-2026');
    expect(laws()).toEqual(['2023:738']);

    rmSync(at(textFile));
    const before = readFileSync(at(file), 'utf8');
    expect(run().stdout).toContain('no cached text: 2');
    expect(readFileSync(at(file), 'utf8')).toBe(before);
  });

  it('with --keep-published never loses a law, the summary or a vote', () => {
    run();
    const full = readFileSync(at(file), 'utf8');
    sfsStore('2022-2026');
    const xml = readFileSync(at(textFile), 'utf8')
      .replaceAll('<kod>notis</kod>', '<kod>x</kod>')
      .replace(/<votering_sammanfattning_html>[\s\S]*?<\/votering_sammanfattning_html>/g, '');
    writeFileSync(at(textFile), xml);
    expect(run('--keep-published').status).toBe(0);
    expect(readFileSync(at(file), 'utf8')).toBe(full);
    run();
    expect(readFileSync(at(file), 'utf8')).not.toBe(full);
  });

  it.each([
    ['points', /<utskottsforslag>[\s\S]*?<\/utskottsforslag>/g, ''],
    ['winner', /<vinnare>[^<]*<\/vinnare>/g, '<vinnare></vinnare>'],
    ['motions', /<referens>[\s\S]*?<\/referens>/g, ''],
  ])('with --keep-published keeps the file when the cache lacks its %s', (_, pattern, to) => {
    run();
    const full = readFileSync(at(file), 'utf8');
    const xml = readFileSync(at(textFile), 'utf8');
    const poorer = xml.replace(pattern, to);
    expect(poorer).not.toBe(xml);
    writeFileSync(at(textFile), poorer);
    const kept = run('--keep-published');
    expect(kept.status).toBe(0);
    expect(kept.stdout).toContain('kept, the cached document has less: 2022-2026/2023-24-mju5');
    expect(readFileSync(at(file), 'utf8')).toBe(full);
  });

  it('writes kept files and changed outcomes to the job summary', () => {
    run();
    const full = readFileSync(at(file), 'utf8');
    const summary = () => readFileSync(at('summary.md'), 'utf8');

    writeFileSync(at(file), full.replace('"outcome": "adopted"', '"outcome": "rejected"'));
    expect(runWith(at('summary.md'), '--term', '2022-2026', '--keep-published').status).toBe(0);
    expect(summary()).toBe(
      '### Decisions whose outcome changed\n\n- 2022-2026/2023-24-mju5: rejected -> adopted\n\n',
    );

    rmSync(at('summary.md'));
    const xml = readFileSync(at(textFile), 'utf8');
    writeFileSync(at(textFile), xml.replace(/<referens>[\s\S]*?<\/referens>/g, ''));
    expect(runWith(at('summary.md'), '--term', '2022-2026', '--keep-published').status).toBe(0);
    expect(summary()).toContain('### Decision files kept, the cached document has less');
    expect(summary()).toContain('- 2022-2026/2023-24-mju5: ');
  });

  it('reports a requested term that has no Riksdag store', () => {
    const out = runWith(at('summary.md'), '--term', '2022-2026,2026-2030');
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('no Riksdag store for 2026-2030');
    expect(out.stdout).not.toContain('no Riksdag store for 2022-2026');
    expect(readFileSync(at('summary.md'), 'utf8')).toContain('no Riksdag store\n\n- 2026-2030\n');
  });

  it('drops a law the present stores no longer cite', () => {
    run();
    sfsStore('2022-2026');
    run();
    expect(laws()).toEqual([]);
  });
});
