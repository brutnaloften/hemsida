import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * End-to-end smoke test for `tools/eval-data-review.ts` (hemsida-bss6.4, AC2's "runs offline with
 * --judge fake"): runs the REAL script against the REAL, committed `tools/data-review-eval/pr326/`
 * fixture with `--judge fake` (deterministic, offline, no credentials -- same `fake` judge as
 * `tools/review-data-pr.cli.test.ts`), and checks the numbers this fake run is known to produce
 * (derived by hand from `labels.json` and the deterministic preflight checks, see the fixture's
 * own README.md "Fake-judge baseline"). A real `--judge claude` run is exercised manually, never in
 * this suite (it needs the subscription login and real, if small, spend) -- its results are
 * recorded in the fixture README instead.
 */
const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = resolve(scriptRoot, 'tools/eval-data-review.ts');

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function run(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('node', ['--experimental-strip-types', SCRIPT, ...args], {
      cwd: scriptRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { status: e.status, stdout: e.stdout, stderr: e.stderr };
  }
}

interface EvalResultJson {
  totalFiles: number;
  indefensibleExpected: number;
  indefensibleCaught: number;
  overallRecall: number;
  falsePositiveCount: number;
  escalate: boolean;
  schemaRejectedIds: string[];
}

describe('eval-data-review.ts --judge fake', () => {
  it('scores the real PR #326 fixture deterministically offline (AC2)', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'eval-data-review-out-'));
    // An EMPTY, isolated cache dir, never this repo's own `tools/out/riksdag-text`: if the
    // fixture's committed `riksdag-text/`/`dokumentstatus/` ever stopped covering every dok_id
    // this fixture's 58 files cite, the fetcher would fall through to a REAL network fetch
    // against this empty dir and fail loudly here, instead of silently reading a developer's
    // already-populated shared cache and passing by accident (code review round 1 on this bead).
    const cacheDir = mkdtempSync(join(tmpdir(), 'eval-data-review-cache-'));
    // Also an EMPTY, isolated judge-RESULT cache (separate from the document-text cache above):
    // without this, a `--judge fake` test run would read/write the same shared
    // `tools/out/data-review-eval-cache` a real `--judge claude` run uses, so a committed report's
    // cost figures could silently diverge from a fresh, uncached run's real spend (code review
    // round 2 on this bead).
    const reviewCacheDir = mkdtempSync(join(tmpdir(), 'eval-data-review-review-cache-'));
    tmpDirs.push(outDir, cacheDir, reviewCacheDir);
    const result = run([
      '--judge',
      'fake',
      '--model',
      'claude-haiku-5-5',
      '--concurrency',
      '2',
      '--out-dir',
      outDir,
      '--cache-dir',
      cacheDir,
      '--review-cache-dir',
      reviewCacheDir,
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Overall recall on indefensible files');

    const evalResult = JSON.parse(
      readFileSync(join(outDir, 'claude-haiku-5-5-fake.eval.json'), 'utf8'),
    ) as EvalResultJson;
    // 58 labelled files (55 from PR #326 itself, plus 3 CONSTRUCTED cases added by hemsida-2kxr --
    // see the fixture README's "hemsida-2kxr" section); the fake judge only ever re-reports a HARD
    // preflight finding, so it misses every `attention`-only category (continuing_budget_line,
    // budget_direction_contradicts, unit_error, false_absence_claim, evidence_mismatch) UNLESS the
    // current `promiseSchema` itself already rejects the file outright (27 of the 58 do --
    // unchanged by hemsida-2kxr, whose 3 new files deliberately do NOT trip the schema, so they
    // reach the judge instead -- see the fixture README). One of those three (the chemicals/MJU3
    // case) was relabelled `borderline`, not `indefensible`, after code review found it collides
    // with an already-accepted PR #326 twin citing the same bet (see the fixture README), so it
    // is excluded from both the expected and caught counts below. Net effect: 34 indefensible
    // files expected, 31 caught, entirely via preflight hard findings plus schema rejections, with
    // zero model judgement involved; the 3 now-missed evidence_mismatch files (the original real
    // one plus hemsida-2kxr's remaining 2 unambiguous constructed ones) are exactly what widens the
    // judge-decided slice this bead exists to grow.
    expect(evalResult.totalFiles).toBe(58);
    expect(evalResult.indefensibleExpected).toBe(34);
    expect(evalResult.indefensibleCaught).toBe(31);
    expect(evalResult.overallRecall).toBeCloseTo(31 / 34);
    expect(evalResult.schemaRejectedIds.length).toBe(27);
    expect(evalResult.falsePositiveCount).toBe(4);
    expect(evalResult.escalate).toBe(true);
  }, 60_000);

  it('rejects an --judge kind other than claude/fake (never bills per token)', () => {
    const result = run(['--judge', 'api', '--max-cost', '1']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/must be 'claude'.*or 'fake'/);
  });
});
