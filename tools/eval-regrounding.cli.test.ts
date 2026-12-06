import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * End-to-end smoke test for `tools/eval-regrounding.ts` (hemsida-rbfg.8, AC1's "runs offline with
 * --judge fake"): runs the REAL script against the REAL, committed `tools/data-review-eval/
 * pr326/` fixture with `--judge fake` (deterministic, offline, no credentials, no network -- same
 * `fake` judge kind `tools/eval-data-review.cli.test.ts` uses for the first-pass reviewer), and
 * checks the numbers this fake run is known to produce. A real `--judge claude` run is exercised
 * manually, never in this suite (it needs the local subscription login and real spend); its
 * results -- if any accepted candidates exist to cross-check/hand-read -- are recorded in `tools/
 * data-review-eval/regrounding/README.md` instead.
 */
const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = resolve(scriptRoot, 'tools/eval-regrounding.ts');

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

interface RetryEvalJson {
  retry: {
    totalFlagged: number;
    notRetryable: { id: string; reason: string }[];
    eligible: number;
    acceptedByAttempt: Record<string, number>;
    acceptedTotal: number;
    revertedTotal: number;
  };
  crossChecks: { id: string; agree: boolean }[];
  acceptedIds: string[];
}

describe('eval-regrounding.ts --judge fake', () => {
  it('runs the re-grounding attempt loop over the PR #326 fixture deterministically offline (AC1)', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'eval-regrounding-out-'));
    // Isolated, empty dirs throughout (same reasoning as `eval-data-review.cli.test.ts`): a
    // coverage gap in the fixture's own frozen document text must fail loudly here (a real
    // network fetch against an empty dir), never silently fall back to a developer's shared
    // cache; a shared judge-result/relabel cache would also let this test's numbers drift from a
    // fresh, uncached run's real numbers.
    const cacheDir = mkdtempSync(join(tmpdir(), 'eval-regrounding-cache-'));
    const reviewCacheDir = mkdtempSync(join(tmpdir(), 'eval-regrounding-review-cache-'));
    const relabelCacheDir = mkdtempSync(join(tmpdir(), 'eval-regrounding-relabel-cache-'));
    tmpDirs.push(outDir, cacheDir, reviewCacheDir, relabelCacheDir);
    const result = run([
      '--judge',
      'fake',
      '--model',
      'claude-opus-5-5',
      '--relabel-model',
      'claude-sonnet-5-5',
      '--reasoning-model',
      'claude-sonnet-5-5',
      '--second-reviewer-model',
      'claude-sonnet-5-5',
      '--concurrency',
      '2',
      '--out-dir',
      outDir,
      '--cache-dir',
      cacheDir,
      '--review-cache-dir',
      reviewCacheDir,
      '--relabel-cache-dir',
      relabelCacheDir,
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Re-grounding retry');

    const out = JSON.parse(
      readFileSync(join(outDir, 'claude-opus-5-5-fake.retry.json'), 'utf8'),
    ) as RetryEvalJson;

    // 9 of the fixture's files are flagged `indefensible` by the fake first-pass judge (the fake
    // judge never calls a model; these are the preflight-hard-finding catches, same set the
    // `eval-data-review.ts` "fake-judge baseline" documents); 2 of those 9 carry an
    // `outcome_type_rule` hard finding (never retryable, design R-3), leaving exactly 7 eligible.
    expect(out.retry.totalFlagged).toBe(9);
    expect(out.retry.eligible).toBe(7);
    expect(out.retry.notRetryable.map((n) => n.id).sort()).toEqual([
      'val2026-kd-fullfolj-nya-karnkraftverk',
      'val2026-mp-energieffektivisera-mer',
    ]);
    // The fake relabel/reasoning/review judges are trivial stubs (no model call): every candidate
    // they produce either passes the blind review outright (attempt 1) or ends up identical to
    // base (relabel drops every added document) and reverts -- never a later attempt, since there
    // is no real judgement to change between attempts.
    expect(out.retry.acceptedTotal).toBe(5);
    expect(out.retry.revertedTotal).toBe(2);
    expect(out.retry.acceptedByAttempt).toEqual({ '1': 5 });
    expect(out.acceptedIds.sort()).toEqual(
      [
        'val2026-c-se-over-antalet-myndigheter-och-krav-med-mal-om-bantning',
        'val2026-c-slopa-minst-100-regler-for-att-minska-regelbordan',
        'val2026-s-arbeta-aktivt-inom-eu-for-att-starka-den-europeiska-konkurre',
        'val2026-s-kunna-stalla-krav-vid-energiintensiva-etableringar-exempelvi',
        'val2026-sd-sla-samman-myndigheter',
      ].sort(),
    );
    // The fake second reviewer is the same trivial stub: it accepts every candidate the first
    // fake reviewer already accepted, so the cross-check never disagrees under `--judge fake`.
    expect(out.crossChecks).toHaveLength(5);
    expect(out.crossChecks.every((c) => c.agree)).toBe(true);
  }, 60_000);

  it('rejects an --judge kind other than claude/fake (never bills per token)', () => {
    const result = run(['--judge', 'api', '--max-cost', '1', '--retry-max-cost', '1']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/must be 'claude'.*or 'fake'/);
  });

  it('rejects an explicit --second-reviewer-model equal to --model (code review round 1, PR #354: the cross-check would be a trivial cache hit on the review it is meant to check)', () => {
    const result = run([
      '--judge',
      'fake',
      '--model',
      'claude-opus-5-5',
      '--second-reviewer-model',
      'claude-opus-5-5',
      '--max-cost',
      '1',
      '--retry-max-cost',
      '1',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--second-reviewer-model.*must differ from --model/);
  });
});
