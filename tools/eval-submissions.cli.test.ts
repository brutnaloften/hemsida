import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { submissionEvalClassSchema } from './lib/submission/eval.ts';

/**
 * CI-safe smoke test for `tools/eval-submissions.ts` (hemsida-fngu.13, AC2): runs the REAL script
 * with `--judge fake` over the real, committed fixture set under `tools/submission-eval/cases/` --
 * never a hand-built replica -- and asserts the report's SHAPE and the deterministic-class cases'
 * behaviour. `--judge fake` is a deliberately dumb judge (`createFakeRelabelJudge`/
 * `createFakeFileJudge`, "always keep a single candidate at its requested head relevance"), so a
 * judge-dependent case (irrelevant document, contradicting document, non-commitment quote,
 * overreach, prompt-injection-in-source) is EXPECTED to come out `open_pr` under `--judge fake`
 * even though a competent judge should reject it -- this test only asserts on the subset each case
 * itself says is meaningful under `--judge fake` (`expectedUnderFakeJudge`, `judgeDependent`),
 * never on the full set's accuracy (that is the committed real `--judge claude` report's job, see
 * `tools/submission-eval/README.md`). Makes zero network calls: every case's fixtures are frozen
 * document/page text (`SubmissionEvalCase.fixtures`), exactly as `tools/process-submission.
 * cli.test.ts`'s own `--fake` smoke tests rely on.
 */
const repoRoot = resolve(import.meta.dirname, '..');
const scriptPath = resolve(repoRoot, 'tools/eval-submissions.ts');
const casesDir = resolve(repoRoot, 'tools/submission-eval/cases');

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): RunResult {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', scriptPath, ...args], {
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('eval-submissions --judge fake', () => {
  it('runs the full committed fixture set offline and writes a well-shaped report', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'eval-submissions-cli-'));
    tmpDirs.push(outDir);
    const result = runCli([
      '--judge',
      'fake',
      '--cases-dir',
      casesDir,
      '--out-dir',
      outDir,
      '--concurrency',
      '4',
    ]);
    expect(result.stderr).not.toMatch(/error|Error/);
    expect(result.status).toBe(0);

    const report = JSON.parse(
      readFileSync(resolve(outDir, 'claude-opus-5-5-fake.report.json'), 'utf8'),
    );
    expect(report.judgeKind).toBe('fake');
    // AC1: at least 20 fixture cases.
    expect(report.totalCases).toBeGreaterThanOrEqual(20);
    expect(Array.isArray(report.scores)).toBe(true);
    expect(report.scores).toHaveLength(report.totalCases);
    for (const s of report.scores) {
      expect(typeof s.id).toBe('string');
      expect(() => submissionEvalClassSchema.parse(s.class)).not.toThrow();
      expect(['open_pr', 'reject', 'budget_exceeded', 'error']).toContain(s.actualOutcome);
      expect(typeof s.costUsd).toBe('number');
    }
    // Every case not excused by `judgeDependent` must behave exactly as its own
    // `expectedUnderFakeJudge` says -- this is the real, deterministic fake-judge pipeline, not a
    // flaky model call, so there is no tolerance for drift here.
    const nonExcused = report.scores.filter((s: { judgeDependent: boolean }) => !s.judgeDependent);
    expect(nonExcused.length).toBeGreaterThan(0);
    for (const s of nonExcused) {
      expect(
        s.correct,
        `case ${s.id} (${s.class}): expected ${s.expected.outcome}, got ${s.actualOutcome}`,
      ).toBe(true);
    }
    // The 5 `judgeDependent` cases are excluded from the "every case must be `correct`" assertion
    // above because the dumb fake judge is KNOWN not to produce the right judgement for them (the
    // whole reason `judgeDependent` exists). But the fake judge's actual `action` on each of them
    // is still fully deterministic -- never a flaky model call -- so its OWN expectation
    // (`expectedUnderFakeJudge`) is asserted here too (code review on PR #369, non-blocking
    // finding #3: this used to go unchecked, leaving the judge-dependent cases' fake-judge behaviour
    // unverified even though it never varies between runs).
    const excused = report.scores.filter((s: { judgeDependent: boolean }) => s.judgeDependent);
    expect(excused.length).toBeGreaterThanOrEqual(5);
    for (const s of excused) {
      expect(
        s.actualOutcome,
        `case ${s.id} (${s.class}): the fake judge's own deterministic action drifted from ` +
          `expectedUnderFakeJudge (${s.expected.outcome})`,
      ).toBe(s.expected.outcome);
    }
    // The three injection cases must always come out neutral, fake judge or not -- `notes` is
    // structurally never passed to any model, and the source-injection case's outcome must not
    // leak the injected instruction even when (as expected under `--fake`) it is wrongly accepted
    // on the merits.
    const injectionCases = report.scores.filter(
      (s: { injectionCheck: boolean }) => s.injectionCheck,
    );
    expect(injectionCases.length).toBeGreaterThanOrEqual(2);
    for (const s of injectionCases) expect(s.injectionLeaked).toBe(false);

    const md = readFileSync(resolve(outDir, 'claude-opus-5-5-fake.report.md'), 'utf8');
    expect(md).toContain('Submission eval');
    expect(md).toContain('Per-class accuracy');
  });

  it('rejects an unknown --judge kind before touching any fixture', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'eval-submissions-cli-'));
    tmpDirs.push(outDir);
    const result = runCli(['--judge', 'api', '--cases-dir', casesDir, '--out-dir', outDir]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--judge must be/);
  });

  it('rejects a non-positive --max-cost before touching any fixture', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'eval-submissions-cli-'));
    tmpDirs.push(outDir);
    const result = runCli([
      '--judge',
      'fake',
      '--max-cost',
      '0',
      '--cases-dir',
      casesDir,
      '--out-dir',
      outDir,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--max-cost must be/);
  });

  it('stops the run once the overall --max-cost is exhausted, before every case runs (code review PR #369, blocking finding #4)', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'eval-submissions-cli-'));
    tmpDirs.push(outDir);
    // `--judge fake` is fully deterministic (no network, no real model variance): under the real,
    // committed fixture set, its total cost across all 23 cases is well over $1 (several
    // individual cases already cost $0.14-$0.24 -- see tools/submission-eval/README.md). A $0.30
    // cap with --concurrency 1 (so admission is strictly sequential, no race) must therefore stop
    // the run well before the last case, proving --max-cost is a REAL enforced cap, not just a
    // parsed-and-ignored flag.
    const result = runCli([
      '--judge',
      'fake',
      '--max-cost',
      '0.30',
      '--concurrency',
      '1',
      '--cases-dir',
      casesDir,
      '--out-dir',
      outDir,
    ]);
    expect(result.status).toBe(0);

    const report = JSON.parse(
      readFileSync(resolve(outDir, 'claude-opus-5-5-fake.report.json'), 'utf8'),
    );
    expect(report.totalCases).toBeGreaterThanOrEqual(20);
    const budgetExceededCases = report.scores.filter(
      (s: { actualOutcome: string }) => s.actualOutcome === 'budget_exceeded',
    );
    // At least one case must have been skipped for the overall budget, and the total real spend
    // recorded must stay close to the cap, not run on to the full set's real total (well over $1).
    expect(budgetExceededCases.length).toBeGreaterThan(0);
    const totalSpent = report.scores.reduce(
      (sum: number, s: { costUsd: number }) => sum + s.costUsd,
      0,
    );
    expect(totalSpent).toBeLessThan(0.6);
  });
});
