import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HD01SOU1_TEXT } from './lib/riksdag-text.fixtures.ts';
import type { StepSummary } from './lib/run-budget.ts';

// End to end CLI tests for --summary-out and the --ci-api-billing/--max-cost gate (hemsida-4np.21.7).
// A real promise file already in the repo (src/data/2022-2026/promises) is used as the promise, since
// loadLinkInputs reads promise files relative to the actual repo root, not an overridable test root.
const PROMISE_ID = 'kd-investera-i-sveriges-framtid';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(
  budgetOverrides: Partial<{ max_cost_usd: number; usd_per_million_tokens: number }> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'link-cli-'));
  tmpDirs.push(dir);
  const textDir = join(dir, 'text');
  const pairsFile = join(dir, 'pairs.json');
  const configFile = join(dir, 'config.json');
  const cacheDir = join(dir, 'cache');
  const runsDir = join(dir, 'runs');

  writeFileSync(
    pairsFile,
    JSON.stringify({
      term: '2022-2026',
      seed: 0,
      pairs: [
        {
          id: `${PROMISE_ID}::FAKE1`,
          promise_id: PROMISE_ID,
          promise_title: 'x',
          promise_text: 'x',
          promise_quote: '',
          document_id: 'FAKE1',
          document_title: 'Ett betänkande',
          document_type: 'bet',
          snippet: '',
          url: 'https://data.riksdagen.se/dokument/FAKE1.html',
          search_score: 1,
          label: null,
        },
      ],
    }),
  );

  const config = {
    name: 'cli-test-run',
    judge: { kind: 'fake' as const, model: 'fake' },
    template_version: 'v1',
    instructions: 'Judge the pair.',
    inputs: {
      promises: { term: '2022-2026', id_prefix: '' },
      pairs: { kind: 'eval-pairs' as const, pairs_file: pairsFile },
    },
    evidence: { max_tokens: 1000, chars_per_token: 3 },
    thresholds: { accept_labels: ['match', 'partial'], min_confidence: 'medium' },
    budget: { max_cost_usd: 1, usd_per_million_tokens: 1, ...budgetOverrides },
  };
  writeFileSync(configFile, JSON.stringify(config));

  return { dir, textDir, pairsFile, configFile, cacheDir, runsDir };
}

function writeFakeDocText(textDir: string) {
  writeFileSync(join(textDir.replace(/\/$/, ''), 'FAKE1.xml'), HD01SOU1_TEXT, { flag: 'w' });
}

function run(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(
      'node',
      ['--experimental-strip-types', join(import.meta.dirname, 'link.ts'), ...args],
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

describe('link.ts CLI --summary-out / --ci-api-billing gate', () => {
  it('rejects --ci-api-billing without --max-cost, before any request is sent', () => {
    const t = setup();
    const result = run([
      t.configFile,
      '--ci-api-billing',
      '--cache-dir',
      t.cacheDir,
      '--runs-dir',
      t.runsDir,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--ci-api-billing requires an explicit --max-cost/);
  });

  it('writes a complete --summary-out on a normal successful run', () => {
    const t = setup();
    mkdirSync(t.textDir, { recursive: true });
    writeFakeDocText(t.textDir);
    const summaryOut = join(t.dir, 'summary.json');
    const result = run([
      t.configFile,
      '--cache-dir',
      t.cacheDir,
      '--runs-dir',
      t.runsDir,
      '--text-dir',
      t.textDir,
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

  it('writes a budget_exceeded --summary-out when the run stops on its cost guard', () => {
    // A huge price per token against a tiny cap trips the guard before the single request is sent.
    const t = setup({ usd_per_million_tokens: 1e9, max_cost_usd: 0.0000001 });
    mkdirSync(t.textDir, { recursive: true });
    writeFakeDocText(t.textDir);
    const summaryOut = join(t.dir, 'summary.json');
    const result = run([
      t.configFile,
      '--cache-dir',
      t.cacheDir,
      '--runs-dir',
      t.runsDir,
      '--text-dir',
      t.textDir,
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.sent).toBe(0);
  });

  it('writes a failed --summary-out when the judge construction throws (api kind without the gate)', () => {
    const t = setup();
    const raw = JSON.parse(readFileSync(t.configFile, 'utf8')) as {
      judge: { kind: string; model: string };
    };
    raw.judge = { kind: 'api', model: 'claude-sonnet-5-5' };
    writeFileSync(t.configFile, JSON.stringify(raw));
    mkdirSync(t.textDir, { recursive: true });
    writeFakeDocText(t.textDir);
    const summaryOut = join(t.dir, 'summary.json');
    const result = run([
      t.configFile,
      '--max-cost',
      '1',
      '--cache-dir',
      t.cacheDir,
      '--runs-dir',
      t.runsDir,
      '--text-dir',
      t.textDir,
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--ci-api-billing/);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('failed');
    expect(summary.sent).toBe(0);
  });

  it('writes a failed --summary-out on an early throw, before any input is even loaded (missing config file)', () => {
    // Reproduces the pre-fix bug where the try only started right before executeLinkRun, so a config
    // file that cannot even be read left no summary file at all.
    const dir = mkdtempSync(join(tmpdir(), 'link-cli-missing-'));
    tmpDirs.push(dir);
    const summaryOut = join(dir, 'summary.json');
    const result = run([
      join(dir, 'does-not-exist.json'),
      '--cache-dir',
      join(dir, 'cache'),
      '--runs-dir',
      join(dir, 'runs'),
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('failed');
    expect(summary.sent).toBe(0);
  });

  it('writes a complete --summary-out on --dry-run', () => {
    const t = setup();
    mkdirSync(t.textDir, { recursive: true });
    writeFakeDocText(t.textDir);
    const summaryOut = join(t.dir, 'summary.json');
    const result = run([
      t.configFile,
      '--cache-dir',
      t.cacheDir,
      '--runs-dir',
      t.runsDir,
      '--text-dir',
      t.textDir,
      '--dry-run',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('complete');
    expect(summary.sent).toBe(0);
  });

  it('writes a failed --summary-out with the real spend when writing output files fails after spending', () => {
    const t = setup();
    mkdirSync(t.textDir, { recursive: true });
    writeFakeDocText(t.textDir);
    // --runs-dir points at a plain file, not a directory: runLinkPlan (the real judge call and spend)
    // succeeds, but executeLinkRun's own mkdirSync(resolve(runsDir, name)) afterwards fails (ENOTDIR).
    writeFileSync(t.runsDir, 'not a directory');
    const summaryOut = join(t.dir, 'summary.json');
    const result = run([
      t.configFile,
      '--cache-dir',
      t.cacheDir,
      '--runs-dir',
      t.runsDir,
      '--text-dir',
      t.textDir,
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('failed');
    // The judge call it made before the write failure (`fake`'s flat per-token price) is still recorded.
    expect(summary.sent).toBe(1);
    expect(summary.cost_usd).toBeGreaterThan(0);
  });
});
