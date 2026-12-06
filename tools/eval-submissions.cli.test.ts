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
    // The two injection cases must always come out neutral, fake judge or not -- `notes` is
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
});
