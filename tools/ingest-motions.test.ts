/**
 * The fetch, cache, keep and refetch flow of `ingest-motions.ts`, running the real script on a
 * scratch root. `fetch` is replaced by a preload that answers from fixtures and logs each request.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const STUB = `
import { appendFileSync, readFileSync } from 'node:fs';
globalThis.fetch = async (url) => {
  const { log, status } = JSON.parse(process.env.STUB);
  appendFileSync(log, url + '\\n');
  const id = /dokumentstatus\\/(\\w+)\\.json/.exec(String(url))?.[1];
  const body = id
    ? JSON.parse(readFileSync(status, 'utf8'))[id]
    : {
        dokumentlista: {
          '@traffar': '2',
          '@sida': '1',
          '@sidor': '1',
          dokument: ['M1', 'M2'].map((dok_id) => ({ dok_id, subtyp: 'Partimotion' })),
        },
      };
  return new Response(JSON.stringify(body ?? {}), { status: 200 });
};
`;

const status = (dokId: string, number: string, chamber: string, yrkanden = 1) => ({
  dokumentstatus: {
    dokument: {
      dok_id: dokId,
      rm: '2023/24',
      beteckning: number,
      subtyp: 'Partimotion',
      titel: 'En motion',
      subtitel: 'av A (S)',
      organ: 'MJU',
      datum: new Date().toISOString().slice(0, 10),
    },
    dokforslag: {
      forslag: Array.from({ length: yrkanden }, (_, i) => ({
        nummer: String(i + 1),
        lydelse: 'Riksdagen beslutar.',
        utskottet: chamber,
        kammaren: chamber,
        behandlas_i: '',
      })),
    },
  },
});

/** A root whose one promise cites the two motions M1 (2023/24:1) and M2 (2023/24:2). */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ingest-motions-'));
  tmpDirs.push(root);
  const write = (rel: string, content: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  };
  write('stub.mjs', STUB);
  write(
    'src/data/2022-2026/promises/p.json',
    JSON.stringify({
      id: 'p',
      term: '2022-2026',
      title: 'Löfte',
      description: 'Ett löfte.',
      source: { id: 'tidoavtalet' },
      parties: ['S'],
      roles: { S: 'government' },
      type: 'legislative',
      area: 'Arbetsmarknad',
      verdict: { value: 'unassessed', reasoning: '', date: '2022-10-14' },
      evidence: ['1', '2'].map((n) => ({
        kind: 'mot',
        dok_id: `M${n}`,
        designation: `2023/24:${n}`,
        title: 'En motion',
        date: '2023-11-01',
        url: `https://data.riksdagen.se/dokument/M${n}.html`,
        relevance: 'partial',
        note: null,
      })),
    }),
  );
  const run = (answers: Record<string, unknown>, ...args: string[]) => {
    write('status.json', JSON.stringify(answers));
    write('requests.log', '');
    const result = spawnSync(
      'node',
      [
        '--experimental-strip-types',
        '--import',
        join(root, 'stub.mjs'),
        join(import.meta.dirname, 'ingest-motions.ts'),
        '--root',
        root,
        '--term',
        '2022-2026',
        ...args,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: '',
          STUB: JSON.stringify({
            log: join(root, 'requests.log'),
            status: join(root, 'status.json'),
          }),
        },
      },
    );
    return {
      status: result.status,
      output: `${result.stdout}\n${result.stderr}`,
      requests: readFileSync(join(root, 'requests.log'), 'utf8').split('\n').filter(Boolean),
    };
  };
  const file = (n: string) => join(root, `src/data/2022-2026/motions/2023-24-${n}.json`);
  return { root, run, file };
}

describe('ingest-motions.ts', () => {
  const open = { M1: status('M1', '1', ''), M2: status('M2', '2', '') };

  it('bounds the requests, leaving the rest for the next run', () => {
    const { run, file } = setup();
    const first = run(open, '--max-requests', '2');
    expect(first.status).toBe(0);
    expect(first.requests).toHaveLength(2);
    expect(first.output).toContain('1 motions left for a later run');
    expect([file('1'), file('2')].filter((f) => existsSync(f))).toHaveLength(1);

    const second = run(open, '--max-requests', '1');
    expect(second.status).toBe(0);
    expect(second.requests).toHaveLength(1);
    expect(existsSync(file('1')) && existsSync(file('2'))).toBe(true);
  }, 60_000);

  it('refetches a motion that awaits an answer, and keeps a file a response would shrink', () => {
    const { run, file } = setup();
    run(open);
    const answered = { M1: status('M1', '1', 'Avslag', 2), M2: status('M2', '2', '') };
    const second = run(answered);
    expect(second.requests).toHaveLength(2);
    expect(readFileSync(file('1'), 'utf8')).toContain('Avslag');

    // M1 is final now; M2 still awaits its answer, and the response has lost its yrkanden.
    const before = readFileSync(file('2'), 'utf8');
    const third = run({ M2: status('M2', '2', '', 0) });
    expect(third.status).toBe(0);
    expect(third.requests).toEqual([expect.stringContaining('/M2.json')]);
    expect(third.output).toContain('kept, the response has less: 2022-2026/2023-24-2');
    expect(readFileSync(file('2'), 'utf8')).toBe(before);
  }, 60_000);

  it('does not cache a response that says less than the file', () => {
    const { run, file } = setup();
    run({ M1: status('M1', '1', 'Avslag'), M2: status('M2', '2', '', 2) });
    const lesser = run({ M2: status('M2', '2', 'Avslag', 1) });
    expect(lesser.output).toContain('kept, the response has less: 2022-2026/2023-24-2');

    const full = run({ M2: status('M2', '2', 'Avslag', 2) });
    expect(full.requests).toHaveLength(1);
    expect(readFileSync(file('2'), 'utf8')).toContain('Avslag');
  }, 60_000);

  it('does not cache a response that is no motion with a page', () => {
    const { run, file } = setup();
    const unusable = { dokumentstatus: { dokument: { dok_id: 'M2', subtyp: '' } } };
    expect(run({ M1: status('M1', '1', 'Avslag'), M2: unusable }).status).toBe(1);

    const good = run({ M2: status('M2', '2', 'Avslag') });
    expect(good.status, good.output).toBe(0);
    expect(good.requests).toHaveLength(1);
    expect(existsSync(file('2'))).toBe(true);
  }, 60_000);

  it('fails on an unreadable response without writing or caching it, and writes the rest', () => {
    const { root, run, file } = setup();
    const result = run({ M1: status('M1', '1', 'Avslag') });
    expect(result.status).toBe(1);
    expect(existsSync(file('1'))).toBe(true);
    expect(existsSync(file('2'))).toBe(false);
    expect(existsSync(join(root, 'tools/out/motions/M2.json'))).toBe(false);
  }, 60_000);

  it('makes no request with --offline', () => {
    const { run, file } = setup();
    const result = run(open, '--offline');
    expect(result.status, result.output).toBe(0);
    expect(result.requests).toEqual([]);
    expect(existsSync(file('1'))).toBe(false);
  }, 60_000);
});
