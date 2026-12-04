import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StepSummary } from './lib/run-budget.ts';

// End to end CLI tests for --summary-out and the --ci-api-billing/--max-cost gate (hemsida-4np.21.7).
// write-reasoning.ts has no `fake` judge kind, so these tests never let the default `claude` judge
// actually reach a job: either zero jobs match the filter (the judge is constructed but never called,
// exercising a real "complete" run with no API traffic), or the budget guard trips on its pre-send
// estimate before any job is attempted (exercising "budget_exceeded" with no API traffic either). The
// "failed" case uses --judge api without --ci-api-billing, which throws during judge construction,
// before any request could be sent. --run needs a results.json under the real repo's
// tools/out/link-runs (not overridable), so each test creates and removes its own uniquely-named one.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// A real promise: type legislative, ai-assessed in_progress, with sfs evidence (REASONED_VERDICTS + the
// dir/sfs requirement both hold), so --only this id without --id-prefix builds exactly one job.
const PROMISE_ID = 'tido-aktivitetskrav-forsorjningsstod';
const PROMISE_FILE = resolve(root, 'src/data/2022-2026/promises', `${PROMISE_ID}.json`);
const REASONING_CACHE_DIR = resolve(root, 'tools/out/reasoning-cache');

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

// Safety net, not a precondition of any scenario below: none of these tests is designed to let a job
// actually complete, but if one ever did (e.g. a stray cache entry from a real local/CI run already
// matching this promise's content-addressed key), it must never leave the real tracked promise file or
// the real reasoning-cache changed. Snapshot both before each test and restore/prune after.
let promiseFileBefore: string | undefined;
let cacheEntriesBefore: Set<string>;
beforeEach(() => {
  promiseFileBefore = existsSync(PROMISE_FILE) ? readFileSync(PROMISE_FILE, 'utf8') : undefined;
  cacheEntriesBefore = existsSync(REASONING_CACHE_DIR)
    ? new Set(readdirSync(REASONING_CACHE_DIR))
    : new Set();
});
afterEach(() => {
  if (promiseFileBefore !== undefined) writeFileSync(PROMISE_FILE, promiseFileBefore);
  if (existsSync(REASONING_CACHE_DIR)) {
    for (const entry of readdirSync(REASONING_CACHE_DIR)) {
      if (!cacheEntriesBefore.has(entry)) rmSync(join(REASONING_CACHE_DIR, entry), { force: true });
    }
  }
});

function setupLinkRun(): string {
  const name = `cli-test-${randomUUID()}`;
  const dir = join(root, 'tools/out/link-runs', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'results.json'), '[]');
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return name;
}

function tmpSummaryPath(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'write-reasoning-cli-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, 'summary.json') };
}

function run(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(
      'node',
      ['--experimental-strip-types', join(root, 'tools/write-reasoning.ts'), ...args],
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

describe('write-reasoning.ts CLI --summary-out / --ci-api-billing gate', () => {
  it('rejects --ci-api-billing without --max-cost, before any request is sent', () => {
    const runName = setupLinkRun();
    const result = run(['--run', runName, '--ci-api-billing']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--ci-api-billing requires an explicit --max-cost/);
  });

  // hemsida-hmf2: justifies riksdag-incremental.ts's own `budget.remaining() <= 0` guard before ever
  // calling this script — a non-positive --max-cost throws here BEFORE the try/finally that writes
  // --summary-out, so a caller that invoked this with the shared ledger's exhausted remaining() would
  // get an uncaught crash (no summary file at all) rather than a clean `budget_exceeded` outcome.
  it('rejects a non-positive --max-cost, before any summary is written', () => {
    const runName = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    const result = run(['--run', runName, '--max-cost', '0', '--summary-out', summaryOut]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--max-cost must be positive/);
    expect(existsSync(summaryOut)).toBe(false);
  });

  it('writes a complete --summary-out when no job matches the filter (no judge call made)', () => {
    const runName = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    // An id-prefix that matches no real promise: the default `claude` judge is still constructed
    // (no credentials needed for that), but runReasoningJobs gets zero jobs and never calls it.
    const result = run([
      '--run',
      runName,
      '--id-prefix',
      '__no-such-promise-prefix__',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('complete');
    expect(summary.sent).toBe(0);
    expect(summary.skipped).toBe(0);
    expect(summary.cost_usd).toBe(0);
  });

  it('writes a budget_exceeded --summary-out when the pre-send estimate exceeds --max-cost', () => {
    const runName = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    const result = run([
      '--run',
      runName,
      '--only',
      PROMISE_ID,
      '--max-cost',
      '0.0000001',
      '--summary-out',
      summaryOut,
    ]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.sent).toBe(0);
  });

  it('writes a failed --summary-out when the judge construction throws (api kind without the gate)', () => {
    const runName = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    const result = run([
      '--run',
      runName,
      '--only',
      PROMISE_ID,
      '--judge',
      'api',
      '--model',
      'claude-sonnet-5-5',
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

  it('writes a failed --summary-out on an early throw, before any input is even loaded (missing --run results file)', () => {
    // Reproduces the pre-fix bug where the try only started right before job-building was already
    // done: a --run name whose results.json does not exist throws while loading it, well before any
    // job is built or a judge constructed.
    const { path: summaryOut } = tmpSummaryPath();
    const result = run(['--run', `does-not-exist-${randomUUID()}`, '--summary-out', summaryOut]);
    expect(result.status).not.toBe(0);
    const summary = readSummary(summaryOut);
    expect(summary.status).toBe('failed');
    expect(summary.sent).toBe(0);
  });

  it('writes a complete --summary-out on --dry-run, with no judge constructed', () => {
    const runName = setupLinkRun();
    const { path: summaryOut } = tmpSummaryPath();
    const result = run([
      '--run',
      runName,
      '--only',
      PROMISE_ID,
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
