import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { StepSummary } from './lib/run-budget.ts';

// End to end CLI tests for --summary-out and the --ci-api-billing/--max-cost gate (hemsida-4np.21.7).
// A real promise file already in the repo (src/data/2022-2026/promises) is used, since judge-sfs.ts
// resolves promise files relative to the actual repo root, not an overridable test root. This one is
// `type: legislative` with a `full`-relevance `prop` evidence entry (dok_id HD03207), so a tmp
// riksdag-store + sfs-store pointing byProp["HD03207"] at a fake law produces exactly one pair.
const PROMISE_ID = 'tido-aktivitetskrav-forsorjningsstod';
const PROP_DOK_ID = 'HD03207';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const outDir = mkdtempSync(join(tmpdir(), 'judge-sfs-cli-'));
  tmpDirs.push(outDir);
  mkdirSync(join(outDir, 'riksdag-store'), { recursive: true });
  mkdirSync(join(outDir, 'sfs-store'), { recursive: true });
  writeFileSync(
    join(outDir, 'riksdag-store', '2022-2026.json'),
    JSON.stringify({
      version: 1,
      term: '2022-2026',
      cursors: {},
      next_seq: 2,
      documents: {
        [PROP_DOK_ID]: {
          seq: 1,
          dok_id: PROP_DOK_ID,
          doktyp: 'prop',
          rm: '2022/23',
          beteckning: '1',
          titel: 'En proposition',
          datum: '2023-01-01',
          organ: '',
          url: `https://data.riksdagen.se/dokument/${PROP_DOK_ID}.html`,
          text: '',
        },
      },
    }),
  );
  writeFileSync(
    join(outDir, 'sfs-store', '2022-2026.json'),
    JSON.stringify({
      version: 1,
      term: '2022-2026',
      fetchedAt: '2023-01-01T00:00:00Z',
      laws: {
        'sfs-2023-100': {
          sfs: '2023:100',
          title: 'Lag (2023:100) om test',
          base_sfs: '2023:100',
          omfattning: null,
          ikraft: '2023-07-01',
          props: [PROP_DOK_ID],
          bets: [],
          rskr: [],
          url: 'https://example.com/sfs-2023-100',
        },
      },
      byProp: { [PROP_DOK_ID]: ['sfs-2023-100'] },
    }),
  );
  return { outDir };
}

function run(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(
      'node',
      ['--experimental-strip-types', join(import.meta.dirname, 'judge-sfs.ts'), ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { status: e.status, stdout: e.stdout, stderr: e.stderr };
  }
}

function readSummary(path: string): StepSummary {
  return JSON.parse(readFileSync(path, 'utf8')) as StepSummary;
}

describe('judge-sfs.ts CLI --summary-out / --ci-api-billing gate', () => {
  it('rejects --ci-api-billing without --max-cost, before any request is sent', () => {
    const { outDir } = setup();
    const result = run(['--ci-api-billing', '--out-dir', outDir, '--only', PROMISE_ID]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--ci-api-billing requires an explicit --max-cost/);
  });

  // hemsida-hmf2: justifies riksdag-incremental.ts's own `budget.remaining() <= 0` guard before ever
  // calling this script — a non-positive --max-cost throws here BEFORE the try/finally that writes
  // --summary-out, so a caller that invoked this with the shared ledger's exhausted remaining() would
  // get an uncaught crash (no summary file at all) rather than a clean `budget_exceeded` outcome.
  it('rejects a non-positive --max-cost, before any summary is written', () => {
    const { outDir } = setup();
    const summaryOut = join(outDir, 'summary.json');
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--max-cost',
      '0',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--max-cost must be positive/);
    expect(existsSync(summaryOut)).toBe(false);
  });

  it('writes a complete --summary-out on a normal successful run', () => {
    const { outDir } = setup();
    const summaryOut = join(outDir, 'summary.json');
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--judge',
      'fake',
      '--name',
      'cli-test',
      '--max-cost',
      '1',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('complete');
    expect(summary.sent).toBe(1);
    expect(summary.cached).toBe(0);
    expect(summary.skipped).toBe(0);
  });

  it('writes a budget_exceeded --summary-out when this invocation stops on its own cost guard', () => {
    const { outDir } = setup();
    const summaryOut = join(outDir, 'summary.json');
    // A single request's flat estimate is always >= $0.023 (estimateCostUsd's worst-case output-token floor); a
    // tiny positive cap stays above the earlier "already exhausted" check but trips runRequests's guard.
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--judge',
      'fake',
      '--name',
      'cli-test-budget',
      '--max-cost',
      '0.001',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.sent).toBe(0);
  });

  it('writes a failed --summary-out when the judge construction throws (api kind without the gate)', () => {
    const { outDir } = setup();
    const summaryOut = join(outDir, 'summary.json');
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--judge',
      'api',
      '--model',
      'claude-sonnet-5-5',
      '--name',
      'cli-test-failed',
      '--max-cost',
      '1',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--ci-api-billing/);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('failed');
    expect(summary.sent).toBe(0);
  });

  it('writes a failed --summary-out on an early throw, before any input is even loaded (missing --out-dir content)', () => {
    // An empty out-dir: sfs-store/2022-2026.json does not exist, so loadJson throws well before the
    // judge is ever constructed. This reproduces the pre-fix bug where the try only started right
    // before judge construction, so an error this early left no summary file at all.
    const outDir = mkdtempSync(join(tmpdir(), 'judge-sfs-cli-empty-'));
    tmpDirs.push(outDir);
    const summaryOut = join(outDir, 'summary.json');
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--name',
      'cli-test-early-throw',
      '--max-cost',
      '1',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('failed');
    expect(summary.sent).toBe(0);
  });

  it('writes a budget_exceeded --summary-out when the run name has already spent its whole cap', () => {
    const { outDir } = setup();
    const name = 'cli-test-already-spent';
    // Simulate an earlier invocation of this run name that already spent the full cap.
    mkdirSync(join(outDir, 'sfs-judge-runs', name), { recursive: true });
    writeFileSync(
      join(outDir, 'sfs-judge-runs', name, 'manifest.json'),
      JSON.stringify({ cumulative_cost_usd: 1 }),
    );
    const summaryOut = join(outDir, 'summary.json');
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--judge',
      'fake',
      '--name',
      name,
      '--max-cost',
      '1',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.sent).toBe(0);
  });

  it('writes a complete --summary-out on --dry-run, with no judge constructed', () => {
    const { outDir } = setup();
    const summaryOut = join(outDir, 'summary.json');
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--name',
      'cli-test-dry-run',
      '--max-cost',
      '1',
      '--dry-run',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('complete');
    expect(summary.sent).toBe(0);
  });
});

// hemsida-nha5: --outside-laws plans pairs from the law side, for a budget-bill law no promise links.
describe('judge-sfs.ts CLI --outside-laws', () => {
  function addBudgetLaw(
    outDir: string,
    text: string,
    title = 'Lag (2023:200) om ändring i socialtjänstlagen',
  ) {
    const storePath = join(outDir, 'riksdag-store', '2022-2026.json');
    const store = JSON.parse(readFileSync(storePath, 'utf8'));
    store.documents.HX031 = {
      seq: 2,
      dok_id: 'HX031',
      doktyp: 'prop',
      // not the setup's 2022/23:1, or both documents would be one bill
      rm: '2023/24',
      beteckning: '1',
      titel: 'Budgetpropositionen för 2024',
      datum: '2022-11-08',
      organ: '',
      url: 'https://data.riksdagen.se/dokument/HX031.html',
      text: 'Rättelseblad',
    };
    writeFileSync(storePath, JSON.stringify(store));
    const sfsPath = join(outDir, 'sfs-store', '2022-2026.json');
    const sfs = JSON.parse(readFileSync(sfsPath, 'utf8'));
    sfs.laws['sfs-2023-200'] = {
      sfs: '2023:200',
      title,
      base_sfs: '2001:453',
      omfattning: 'ändr. 4 kap. 4 §',
      ikraft: '2023-07-01',
      props: ['HX031'],
      bets: [],
      rskr: [],
      url: 'https://example.com/sfs-2023-200',
    };
    sfs.byProp.HX031 = ['sfs-2023-200'];
    writeFileSync(sfsPath, JSON.stringify(sfs));
    mkdirSync(join(outDir, 'sfs-text'), { recursive: true });
    writeFileSync(join(outDir, 'sfs-text', 'sfs-2023-200.txt'), text);
  }

  it('judges a keyword-matched budget-bill law and marks the result outside', () => {
    const { outDir } = setup();
    addBudgetLaw(outDir, 'Ett aktivitetskrav ska gälla för den som får försörjningsstöd.');
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--outside-laws',
      'budget',
      '--judge',
      'fake',
      '--name',
      'outside',
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/--outside-laws budget: 1 laws with text, 1 promises, 1 keyword/);
    const out = JSON.parse(
      readFileSync(join(outDir, 'sfs-judge-runs', 'outside', 'results.json'), 'utf8'),
    );
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({
      id: `${PROMISE_ID}::sfs-2023-200`,
      outside: true,
      prop_ids: ['HX031'],
    });
  });

  it('proposes nothing when no rare keyword is in the law text', () => {
    const { outDir } = setup();
    addBudgetLaw(
      outDir,
      'Skattesatsen för energi höjs.',
      'Lag (2023:200) om ändring i lagen om skatt på energi',
    );
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      PROMISE_ID,
      '--outside-laws',
      'budget',
      '--judge',
      'fake',
      '--dry-run',
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/0 keyword candidates/);
  });
});

// hemsida-ok0b: a law the register gives no Förarbeten reaches its promises through the committed
// tools/sfs-supplements.json (SFS 2026:253 -> HD0395), even when the store was ingested without it.
describe('judge-sfs.ts CLI sfs-supplements', () => {
  it('plans pairs for a supplemented law that the store itself does not have', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'judge-sfs-cli-'));
    tmpDirs.push(outDir);
    mkdirSync(join(outDir, 'riksdag-store'), { recursive: true });
    mkdirSync(join(outDir, 'sfs-store'), { recursive: true });
    writeFileSync(
      join(outDir, 'riksdag-store', '2022-2026.json'),
      JSON.stringify({
        version: 1,
        term: '2022-2026',
        cursors: {},
        next_seq: 2,
        documents: {
          HD0395: {
            seq: 1,
            dok_id: 'HD0395',
            doktyp: 'prop',
            rm: '2025/26',
            beteckning: '95',
            titel: 'Säkerhetsförvaring – en ny tidsobestämd frihetsberövande påföljd',
            datum: '2026-01-22',
            organ: '',
            url: 'https://data.riksdagen.se/dokument/HD0395.html',
            text: '',
          },
        },
      }),
    );
    writeFileSync(
      join(outDir, 'sfs-store', '2022-2026.json'),
      JSON.stringify({
        version: 1,
        term: '2022-2026',
        fetchedAt: '2026-01-01T00:00:00Z',
        laws: {},
        byProp: {},
      }),
    );
    const result = run([
      '--out-dir',
      outDir,
      '--only',
      'val2022-m-forvaringsstraff',
      '--judge',
      'fake',
      '--dry-run',
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/1 promises, 1 pairs/);
  });
});
