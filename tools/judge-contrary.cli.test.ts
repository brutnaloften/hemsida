import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  KU9_POINTS,
  KU9_TEXT,
  M_ABORTION,
  PROTECT,
  SFS1894_TEXT,
  TEAR_UP,
} from './lib/contrary/contrary.fixtures.ts';
import { promiseSchema } from './lib/schema.ts';

// End to end, offline (--judge fake, --votes-file): the contrary-decision check flags C's promise to
// tear up the abortion opening from Bet. 2026/27:KU9, linked to C's protect promise (hemsida-fu6g).
const script = resolve(import.meta.dirname, 'judge-contrary.ts');
const TERM = '2026-2030';
const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'judge-contrary-cli-'));
  tmpDirs.push(root);
  const dir = join(root, 'src/data', TERM, 'promises');
  mkdirSync(dir, { recursive: true });
  for (const p of [PROTECT, TEAR_UP, M_ABORTION]) {
    writeFileSync(join(dir, `${p.id}.json`), `${JSON.stringify(p, null, 2)}\n`);
  }
  mkdirSync(join(root, 'src/data/sources'), { recursive: true });
  writeFileSync(
    join(root, 'src/data/sources/valmanifest-2026-c.json'),
    JSON.stringify({ id: 'valmanifest-2026-c', date: '2026-06-01' }),
  );
  const out = join(root, 'tools/out');
  mkdirSync(join(out, 'riksdag-text'), { recursive: true });
  mkdirSync(join(out, 'sfs-text'), { recursive: true });
  writeFileSync(join(out, 'riksdag-text', 'HE01KU9.xml'), KU9_TEXT);
  writeFileSync(join(out, 'sfs-text', 'sfs-2026-1894.txt'), SFS1894_TEXT);
  writeFileSync(join(root, 'votes.json'), JSON.stringify({ HE01KU9: KU9_POINTS }));
  writeFileSync(join(root, 'ids.json'), JSON.stringify([PROTECT.id]));
  return { root, dir, out };
}

const run = (root: string, args: string[]) =>
  spawnSync(
    'node',
    [
      '--experimental-strip-types',
      script,
      '--root',
      root,
      '--term',
      TERM,
      '--judge',
      'fake',
      '--today',
      '2026-12-26',
      '--votes-file',
      join(root, 'votes.json'),
      ...args,
    ],
    { encoding: 'utf8' },
  );

describe('judge-contrary.ts --judge fake', () => {
  it('sets broken on the tear-up promise from KU9, with its vote, and nothing else', () => {
    const { root, dir } = setup();
    const r = run(root, [
      '--all',
      '--ids-file',
      join(root, 'ids.json'),
      '--touched-out',
      join(root, 'touched.json'),
      '--summary-out',
      join(root, 'summary.json'),
      '--report-out',
      join(root, 'report.json'),
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'touched.json'), 'utf8'))).toEqual([TEAR_UP.id]);
    const p = promiseSchema.parse(
      JSON.parse(readFileSync(join(dir, `${TEAR_UP.id}.json`), 'utf8')),
    );
    expect(p.verdict.value).toBe('broken');
    expect(p.verdict.reasoning).toMatch(/SFS 2026:1894|Bet. 2026\/27:KU9/);
    expect(p.evidence.find((e) => 'dok_id' in e && e.dok_id === 'HE01KU9')).toMatchObject({
      relevance: 'contradicts',
      votes: { C: 'yes' },
      vote_point: { punkt: '1' },
    });
    // The sibling it came from and the other party's promise are left alone.
    for (const other of [PROTECT, M_ABORTION]) {
      expect(JSON.parse(readFileSync(join(dir, `${other.id}.json`), 'utf8'))).toEqual(
        JSON.parse(JSON.stringify(other)),
      );
    }
    expect(JSON.parse(readFileSync(join(root, 'summary.json'), 'utf8'))).toMatchObject({
      status: 'complete',
      sent: 1,
      cost_usd: 0,
    });
    // A rerun finds the promise closed: no candidate, nothing written.
    const again = run(root, ['--all', '--touched-out', join(root, 'touched2.json')]);
    expect(again.status, again.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'touched2.json'), 'utf8'))).toEqual([]);
  });

  it('skips a target whose material fails to load and ends incomplete, not failed', () => {
    const { root, dir, out } = setup();
    // A law text that cannot be read (a directory): the error stays with its target.
    rmSync(join(out, 'sfs-text', 'sfs-2026-1894.txt'));
    mkdirSync(join(out, 'sfs-text', 'sfs-2026-1894.txt'));
    const r = run(root, [
      '--all',
      '--touched-out',
      join(root, 'touched.json'),
      '--summary-out',
      join(root, 'summary.json'),
      '--report-out',
      join(root, 'report.json'),
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'summary.json'), 'utf8'))).toMatchObject({
      status: 'incomplete',
      skipped: 1,
    });
    expect(JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'))[0]).toMatchObject({
      id: TEAR_UP.id,
      outcome: 'skipped: error',
    });
    expect(JSON.parse(readFileSync(join(root, 'touched.json'), 'utf8'))).toEqual([]);
    expect(
      promiseSchema.parse(JSON.parse(readFileSync(join(dir, `${TEAR_UP.id}.json`), 'utf8'))).verdict
        .value,
    ).toBe('unassessed');
  });

  it('reports a run capped by --max-targets as incomplete', () => {
    const { root } = setup();
    const r = run(root, [
      '--all',
      '--max-targets',
      '0',
      '--summary-out',
      join(root, 'summary.json'),
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'summary.json'), 'utf8'))).toMatchObject({
      status: 'incomplete',
      sent: 0,
      skipped: 1,
      total: 1,
    });
  });

  it('only tests decisions that are new against the base ref', () => {
    const { root, dir } = setup();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    git('init', '-q');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
    const r = run(root, ['--base-ref', 'HEAD', '--touched-out', join(root, 'touched.json')]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('0 decision(s)');
    expect(JSON.parse(readFileSync(join(root, 'touched.json'), 'utf8'))).toEqual([]);
    expect(
      promiseSchema.parse(JSON.parse(readFileSync(join(dir, `${TEAR_UP.id}.json`), 'utf8'))).verdict
        .value,
    ).toBe('unassessed');
  });

  it('--dry-run lists the candidates and writes nothing', () => {
    const { root, dir } = setup();
    const before = readFileSync(join(dir, `${TEAR_UP.id}.json`), 'utf8');
    const r = run(root, ['--all', '--dry-run', '--touched-out', join(root, 'touched.json')]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain(`${TEAR_UP.id}: SFS 2026:1894`);
    expect(readFileSync(join(dir, `${TEAR_UP.id}.json`), 'utf8')).toBe(before);
    expect(existsSync(join(root, 'touched.json'))).toBe(false);
  });

  it('refuses a billed judge without --max-cost', () => {
    const { root } = setup();
    const r = spawnSync(
      'node',
      [
        '--experimental-strip-types',
        script,
        '--root',
        root,
        '--term',
        TERM,
        '--all',
        '--judge',
        'api',
      ],
      { encoding: 'utf8' },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('--max-cost is required');
  });
});
