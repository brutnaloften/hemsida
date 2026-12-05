import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * End-to-end smoke test for `tools/review-data-pr.ts` (hemsida-bss6.3): runs the REAL script against
 * a scratch git repo with `--judge fake` (deterministic, offline — the fake judge re-reports only
 * the hard preflight findings it is given, see `tools/lib/data-review/judge.ts`'s
 * `createFakeFileJudge`) and `--root <scratch repo>`, so it never touches this actual repo. There is
 * no separate `--fake` flag (see the script's own doc comment): `--judge fake` plus a scratch
 * `--root` whose `tools/out/riksdag-text/<dok_id>.xml` is pre-seeded never makes a real network call
 * on its own, because `createTextFetcher` only fetches a document not already cached.
 *
 * Fixtures (design: "fixtures for: one clean promotion, one outcome-type promotion, one
 * planned-bet evidence-only change, one non-allow-listed path"):
 *   - `val2026-clean`: unassessed -> in_progress on a new `dir`, nothing for preflight to flag —
 *     the only file that actually reaches the (fake) judge.
 *   - `val2026-outcome`: an `outcome`-type promise promoted on riksdag evidence alone, no statistic
 *     — a hard `outcome_type_rule` preflight finding, so it never reaches the judge.
 *   - `val2026-planned-bet`: verdict UNCHANGED (evidence-only change), but a new `bet` evidence
 *     entry whose cached dokumentstatus text has no `rdbeslut` note — a hard `planned_not_decided`
 *     preflight finding, so it never reaches the judge either.
 *   - `stray-file.txt`: a changed path outside the promise/freshness/reasoning-pending allow-list —
 *     a PR-level finding, not a per-file one.
 */
const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = resolve(scriptRoot, 'tools/review-data-pr.ts');

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** Runs the real `tools/review-data-pr.ts` script and captures its outcome without throwing, the
 * same pattern `tools/judge-sfs.cli.test.ts` uses for its own gate-rejection assertions. */
function run(
  args: string[],
  env?: Record<string, string | undefined>,
): {
  status: number;
  stdout: string;
  stderr: string;
} {
  try {
    const stdout = execFileSync('node', ['--experimental-strip-types', SCRIPT, ...args], {
      cwd: scriptRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(env ? { env } : {}),
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { status: e.status, stdout: e.stdout, stderr: e.stderr };
  }
}

function promise(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'val2026-x',
    term: '2026-2030',
    title: 'X',
    description: 'Ett löfte.',
    source: { id: 'val2026' },
    parties: ['C'],
    roles: { C: 'government' },
    type: 'legislative',
    area: 'Arbetsmarknad',
    verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
    evidence: [],
    ...over,
  };
}

function evidence(over: Record<string, unknown> & { kind: string; dok_id: string }) {
  return {
    designation: `Doc ${over.dok_id}`,
    title: `Title ${over.dok_id}`,
    date: '2026-11-01',
    url: `https://data.riksdagen.se/dokument/${over.dok_id}.html`,
    relevance: 'full',
    note: null,
    ...over,
  };
}

const UNDECIDED_BET_XML =
  '<dokumentstatus><dokument><doktyp>bet</doktyp></dokument></dokumentstatus>';

function setup(): string {
  const root = mkdtempSync(join(tmpdir(), 'review-data-pr-root-'));
  tmpDirs.push(root);
  const write = (rel: string, data: unknown) => {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  };

  write(
    'src/data/2026-2030/promises/val2026-clean.json',
    promise({
      id: 'val2026-clean',
      verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
    }),
  );
  write(
    'src/data/2026-2030/promises/val2026-outcome.json',
    promise({
      id: 'val2026-outcome',
      type: 'outcome',
      verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
    }),
  );
  write(
    'src/data/2026-2030/promises/val2026-planned-bet.json',
    promise({
      id: 'val2026-planned-bet',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har lagt fram ett förslag om detta.',
        date: '2026-01-01',
      },
      evidence: [evidence({ kind: 'dir', dok_id: 'D0' })],
    }),
  );

  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'test');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'branch', 'base');

  write(
    'src/data/2026-2030/promises/val2026-clean.json',
    promise({
      id: 'val2026-clean',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har tillsatt en utredning om detta.',
        date: '2026-11-01',
      },
      evidence: [evidence({ kind: 'dir', dok_id: 'D1' })],
    }),
  );
  write(
    'src/data/2026-2030/promises/val2026-outcome.json',
    promise({
      id: 'val2026-outcome',
      type: 'outcome',
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har lagt fram en proposition om detta.',
        date: '2026-11-01',
      },
      evidence: [evidence({ kind: 'prop', dok_id: 'P1' })],
    }),
  );
  write(
    'src/data/2026-2030/promises/val2026-planned-bet.json',
    promise({
      id: 'val2026-planned-bet',
      // Verdict UNCHANGED: an evidence-only change still gets reviewed (design D-2).
      verdict: {
        value: 'in_progress',
        reasoning: 'Regeringen har lagt fram ett förslag om detta.',
        date: '2026-01-01',
      },
      evidence: [
        evidence({ kind: 'dir', dok_id: 'D0' }),
        evidence({ kind: 'bet', dok_id: 'B3', designation: 'Bet. 2026/27:X1' }),
      ],
    }),
  );
  write('stray-file.txt', 'a changed path outside the allow-list');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'head');

  // Every NEW riksdag evidence document's text must be pre-seeded here — never committed (a real
  // checkout's `tools/out/` is gitignored, so this script must never see it in the diff either),
  // just present on disk: there is no separate `--fake` flag (see the script's own doc comment), so
  // `createTextFetcher` would otherwise try a REAL network fetch for any dok_id not already cached
  // under `--root`.
  mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
  writeFileSync(
    join(root, 'tools/out/riksdag-text/D1.xml'),
    '<dokumentstatus><dokument><doktyp>dir</doktyp></dokument></dokumentstatus>',
  );
  writeFileSync(
    join(root, 'tools/out/riksdag-text/P1.xml'),
    '<dokumentstatus><dokument><doktyp>prop</doktyp></dokument></dokumentstatus>',
  );
  writeFileSync(join(root, 'tools/out/riksdag-text/B3.xml'), UNDECIDED_BET_XML);

  return root;
}

interface Report {
  status: string;
  files: { path: string; id: string; decision: string; decided_by: string; error?: string }[];
  pr_findings: { category: string; severity: string; detail: string }[];
  totals: Record<string, number>;
  spend: { cap_usd?: number; spent_usd: number };
}

describe('review-data-pr.ts --judge fake', () => {
  it('reviews the four fixtures: a clean promotion, a hard outcome-type and planned-bet finding each skipping the judge, and a PR-level finding for the stray path (AC1, AC3)', () => {
    const root = setup();
    const outPath = join(root, 'out', 'report.json');
    const mdPath = join(root, 'out', 'comment.md');
    const summaryPath = join(root, 'out', 'summary.json');
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--model',
      'claude-haiku-5-5',
      '--max-cost',
      '5',
      '--root',
      root,
      '--out',
      outPath,
      '--markdown-out',
      mdPath,
      '--summary-out',
      summaryPath,
      '--concurrency',
      '1',
    ]);
    expect(result.status).toBe(0);

    const report = JSON.parse(readFileSync(outPath, 'utf8')) as Report;
    expect(report.status).toBe('complete');
    expect(report.totals).toEqual({
      changed_paths: 4,
      reviewed_promise_files: 3,
      defensible: 1,
      indefensible: 2,
      unjudged: 0,
    });

    const byId = Object.fromEntries(report.files.map((f) => [f.id, f]));
    expect(byId['val2026-clean']!.decision).toBe('defensible');
    expect(byId['val2026-clean']!.decided_by).toBe('judge');
    expect(byId['val2026-outcome']!.decision).toBe('indefensible');
    expect(byId['val2026-outcome']!.decided_by).toBe('preflight');
    expect(byId['val2026-planned-bet']!.decision).toBe('indefensible');
    expect(byId['val2026-planned-bet']!.decided_by).toBe('preflight');

    expect(report.pr_findings.some((f) => f.detail.includes('stray-file.txt'))).toBe(true);

    const markdown = readFileSync(mdPath, 'utf8');
    expect(markdown).toContain('## DATA REVIEW: FLAGGED');
    expect(markdown).toContain('```json');

    const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as {
      status: string;
      sent: number;
    };
    expect(summary.status).toBe('complete');
    expect(summary.sent).toBe(1);
  });

  it('ends budget_exceeded with the unjudged file reported as unjudged, report/summary still written (AC2)', () => {
    const root = setup();
    const outPath = join(root, 'out', 'report.json');
    const summaryPath = join(root, 'out', 'summary.json');
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--model',
      'claude-haiku-5-5',
      '--max-cost',
      '0.0000001',
      '--root',
      root,
      '--out',
      outPath,
      '--summary-out',
      summaryPath,
      '--concurrency',
      '1',
    ]);
    // budget_exceeded is an expected, non-failing outcome (exit 0), unlike `incomplete`.
    expect(result.status).toBe(0);

    const report = JSON.parse(readFileSync(outPath, 'utf8')) as Report;
    expect(report.status).toBe('budget_exceeded');
    const clean = report.files.find((f) => f.id === 'val2026-clean')!;
    expect(clean.decision).toBe('unjudged');
    expect(clean.error).toBe('budget_exceeded');

    const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as { status: string };
    expect(summary.status).toBe('budget_exceeded');
  });

  it('rejects --max-cost outside --dry-run', () => {
    const root = setup();
    const result = run(['--base-ref', 'base', '--root', root, '--judge', 'fake']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--max-cost is required/);
  });

  it('--dry-run makes no network call and needs no credential (AC4)', () => {
    const root = setup();
    const result = run(['--base-ref', 'base', '--head-ref', 'HEAD', '--root', root, '--dry-run'], {
      ...process.env,
      ANTHROPIC_API_KEY: '',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('--dry-run');
    expect(result.stdout).toContain('promise file(s) to review');
    expect(result.stdout).toContain('No network call made, no credential needed, no file changed');
  });

  it('refuses the api judge kind without the full assertCiApiBilling gate (AC5)', () => {
    const root = setup();
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.BRUTNA_CI_API_BILLING;
    delete env.GITHUB_ACTIONS;
    const result = run(
      [
        '--base-ref',
        'base',
        '--head-ref',
        'HEAD',
        '--judge',
        'api',
        '--max-cost',
        '1',
        '--root',
        root,
      ],
      env,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/api-billing gate/);
  });
});

/**
 * `--apply` loop (hemsida-bss6.5): review -> decideOutcome -> revert-and-reloop against a scratch
 * repo, `--judge fake`, same no-network/no-credential pattern as the report-only tests above. Each
 * scenario here is a real end-to-end run of `tools/review-data-pr.ts --apply`, not a unit test of
 * `decideOutcome`/`revertFiles` in isolation (those have their own tests in
 * `tools/lib/data-review/policy.test.ts`/`revert.test.ts`) — this is what actually exercises the
 * loop wiring (`tools/lib/data-review/apply.ts`'s `runApplyLoop`) end to end (AC3).
 */
describe('review-data-pr.ts --apply', () => {
  /** Two promise files: one clean promotion (defensible) and one outcome-type promotion with no
   * statistic evidence (a hard preflight finding, so always indefensible) — exactly 1 of 2 flagged
   * (50%, the threshold boundary that does NOT escalate on the fraction rule either). */
  function setupOneFlagged(): string {
    const root = mkdtempSync(join(tmpdir(), 'review-data-pr-apply-'));
    tmpDirs.push(root);
    const write = (rel: string, data: unknown) => {
      const path = join(root, rel);
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
    };

    write(
      'src/data/2026-2030/promises/val2026-clean.json',
      promise({
        id: 'val2026-clean',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
      }),
    );
    write(
      'src/data/2026-2030/promises/val2026-outcome.json',
      promise({
        id: 'val2026-outcome',
        type: 'outcome',
        verdict: { value: 'unassessed', reasoning: '', date: '2026-01-01' },
      }),
    );
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 'test@example.com');
    git(root, 'config', 'user.name', 'test');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'branch', 'base');

    write(
      'src/data/2026-2030/promises/val2026-clean.json',
      promise({
        id: 'val2026-clean',
        verdict: {
          value: 'in_progress',
          reasoning: 'Regeringen har tillsatt en utredning om detta.',
          date: '2026-11-01',
        },
        evidence: [evidence({ kind: 'dir', dok_id: 'D1' })],
      }),
    );
    write(
      'src/data/2026-2030/promises/val2026-outcome.json',
      promise({
        id: 'val2026-outcome',
        type: 'outcome',
        verdict: {
          value: 'in_progress',
          reasoning: 'Regeringen har lagt fram en proposition om detta.',
          date: '2026-11-01',
        },
        evidence: [evidence({ kind: 'prop', dok_id: 'P1' })],
      }),
    );
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'head');

    mkdirSync(join(root, 'tools/out/riksdag-text'), { recursive: true });
    writeFileSync(
      join(root, 'tools/out/riksdag-text/D1.xml'),
      '<dokumentstatus><dokument><doktyp>dir</doktyp></dokument></dokumentstatus>',
    );
    writeFileSync(
      join(root, 'tools/out/riksdag-text/P1.xml'),
      '<dokumentstatus><dokument><doktyp>prop</doktyp></dokument></dokumentstatus>',
    );
    return root;
  }

  interface Outcome {
    action: string;
    final_head_sha: string;
    shadow: boolean;
    rounds: { round: number; policy_action: string; totals: Record<string, number> }[];
    reverted: { id: string; round: number; commit_sha: string }[];
    reasons: string[];
    pipeline_run_partial: boolean;
  }

  function headSha(root: string): string {
    return git(root, 'rev-parse', 'HEAD');
  }

  it('one flagged file: revert commit, round 2 clean, outcome merge with final_head_sha = the revert commit', () => {
    const root = setupOneFlagged();
    const prHeadSha = headSha(root);
    const outcomePath = join(root, 'out', 'outcome.json');
    const outcomeMdPath = join(root, 'out', 'outcome.md');
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--model',
      'claude-haiku-5-5',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--no-push',
      '--outcome-out',
      outcomePath,
      '--outcome-markdown-out',
      outcomeMdPath,
      '--concurrency',
      '1',
    ]);
    expect(result.status).toBe(0);

    const outcome = JSON.parse(readFileSync(outcomePath, 'utf8')) as Outcome;
    expect(outcome.action).toBe('merge');
    const outcomeMd = readFileSync(outcomeMdPath, 'utf8');
    expect(outcomeMd).toContain('DATA REVIEW: MERGE');
    expect(outcomeMd).toContain('val2026-outcome');
    expect(outcomeMd).toContain('```json');
    expect(outcome.shadow).toBe(false);
    expect(outcome.rounds.map((r) => r.policy_action)).toEqual(['revert_and_continue', 'merge']);
    expect(outcome.reverted).toHaveLength(1);
    expect(outcome.reverted[0]!.id).toBe('val2026-outcome');
    expect(outcome.reverted[0]!.round).toBe(1);

    const revertCommitSha = outcome.reverted[0]!.commit_sha;
    expect(outcome.final_head_sha).toBe(revertCommitSha);
    expect(headSha(root)).toBe(revertCommitSha); // real (non-shadow) revert, landed on the branch
    expect(
      JSON.parse(
        readFileSync(join(root, 'src/data/2026-2030/promises/val2026-outcome.json'), 'utf8'),
      ).verdict.value,
    ).toBe('unassessed'); // reverted to base content
    expect(git(root, 'log', '-1', '--format=%s')).toMatch(/^revert\(data\): drop 1/);
  });

  it('a majority-flagged head escalates with NO commit made', () => {
    const root = setup(); // the report-only fixture: 2 of 3 promise files flagged + a PR-level finding
    const prHeadSha = headSha(root);
    const outcomePath = join(root, 'out', 'outcome.json');
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--model',
      'claude-haiku-5-5',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--no-push',
      '--outcome-out',
      outcomePath,
      '--concurrency',
      '1',
    ]);
    expect(result.status).toBe(0);

    const outcome = JSON.parse(readFileSync(outcomePath, 'utf8')) as Outcome;
    expect(outcome.action).toBe('escalate');
    expect(outcome.reverted).toEqual([]);
    expect(outcome.rounds).toEqual([
      expect.objectContaining({ round: 1, policy_action: 'escalate' }),
    ]);
    expect(outcome.final_head_sha).toBe(prHeadSha);
    expect(headSha(root)).toBe(prHeadSha); // no commit made
  });

  it('--shadow makes no change to the PR branch and reports the would-be outcome', () => {
    const root = setupOneFlagged();
    const prHeadSha = headSha(root);
    const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
    const outcomePath = join(root, 'out', 'outcome.json');
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--model',
      'claude-haiku-5-5',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--shadow',
      '--outcome-out',
      outcomePath,
      '--concurrency',
      '1',
    ]);
    expect(result.status).toBe(0);

    const outcome = JSON.parse(readFileSync(outcomePath, 'utf8')) as Outcome;
    expect(outcome.action).toBe('merge');
    expect(outcome.shadow).toBe(true);
    expect(outcome.reverted).toHaveLength(1);
    // The would-be revert commit exists (dangling, from the deleted shadow branch) but was never
    // pushed and the real branch never moved off its original head.
    expect(outcome.final_head_sha).not.toBe(prHeadSha);
    expect(headSha(root)).toBe(prHeadSha);
    expect(git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    expect(
      JSON.parse(
        readFileSync(join(root, 'src/data/2026-2030/promises/val2026-outcome.json'), 'utf8'),
      ).verdict.value,
    ).toBe('in_progress'); // working tree restored to the real branch's own (unreverted) content
  });

  it('--pr-body-file surfaces pipeline_run_partial without changing the outcome action', () => {
    const root = setupOneFlagged();
    const prHeadSha = headSha(root);
    const outcomePath = join(root, 'out', 'outcome.json');
    const prBodyPath = join(root, 'pr-body.txt');
    writeFileSync(
      prBodyPath,
      '## Riksdag incremental pipeline: budget_exceeded\n\n' +
        'This run committed what it DID finish instead of discarding it (see the PR).',
    );
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--model',
      'claude-haiku-5-5',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--no-push',
      '--pr-body-file',
      prBodyPath,
      '--outcome-out',
      outcomePath,
      '--concurrency',
      '1',
    ]);
    expect(result.status).toBe(0);

    const outcome = JSON.parse(readFileSync(outcomePath, 'utf8')) as Outcome;
    expect(outcome.action).toBe('merge'); // same scenario as the "one flagged file" test above
    expect(outcome.pipeline_run_partial).toBe(true);
    expect(outcome.reasons.join(' ')).toMatch(/merging a partial run is allowed/);
  });

  it('refuses when --pr-head-sha does not match the current HEAD (AC4)', () => {
    const root = setupOneFlagged();
    const staleSha = git(root, 'rev-parse', 'HEAD~1');
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      staleSha,
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--apply refused/);
  });

  it('never posts a PR comment, label, issue or merge — only writes files (AC5)', () => {
    // This tool has no gh/comment/label/merge code path at all for --apply (only --out/--markdown-out/
    // --outcome-out file writes); a grep-level guard that it never shells out to `gh` keeps this true
    // even if a later change adds one.
    const source = readFileSync(resolve(scriptRoot, 'tools/review-data-pr.ts'), 'utf8');
    expect(source).not.toMatch(/\bgh\b/);
  });

  // ---- Re-grounding CLI flags (epic hemsida-rbfg, design R-7, hemsida-rbfg.6) ------------------

  it('defaults --retry-mode to off and the outcome gains only retry_mode/retried (AC1)', () => {
    const root = setupOneFlagged();
    const prHeadSha = headSha(root);
    const outcomePath = join(root, 'out', 'outcome.json');
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--no-push',
      '--outcome-out',
      outcomePath,
      '--concurrency',
      '1',
    ]);
    expect(result.status).toBe(0);
    const outcome = JSON.parse(readFileSync(outcomePath, 'utf8')) as Outcome & {
      retry_mode: string;
      retried: unknown[];
      retry_spend?: unknown;
    };
    expect(outcome.retry_mode).toBe('off');
    expect(outcome.retried).toEqual([]);
    expect(outcome.retry_spend).toBeUndefined();
  });

  it('rejects an unknown --retry-mode value before any review spend', () => {
    const root = setupOneFlagged();
    const prHeadSha = headSha(root);
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--no-push',
      '--retry-mode',
      'bogus',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--retry-mode must be one of/);
    expect(headSha(root)).toBe(prHeadSha); // refused before anything ran
  });

  it('requires --retry-max-cost whenever --retry-mode is not off, before any review spend (AC7)', () => {
    const root = setupOneFlagged();
    const prHeadSha = headSha(root);
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--no-push',
      '--retry-mode',
      'on',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--retry-max-cost is required/);
    expect(headSha(root)).toBe(prHeadSha);
  });

  it('refuses a negative --retry-max-cost before any judge is built (code review round 1, critical 2)', () => {
    // A negative cap used to survive CLI validation (only `Number.isFinite` was checked) into
    // `createBudget`/the outcome's `retry_spend.cap_usd` (`z.number().nonnegative()`), which only
    // failed `outcomeSchema.parse` AFTER `runApplyLoop` had already committed and pushed. This
    // must now fail fast, exactly like the other budget-flag checks above.
    const root = setupOneFlagged();
    const prHeadSha = headSha(root);
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--no-push',
      '--retry-mode',
      'on',
      // Node's `parseArgs` treats a separate `-1` token as ambiguous (looks like another flag);
      // `--opt=value` is the documented way to pass a value starting with `-`.
      '--retry-max-cost=-1',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--retry-max-cost must be a non-negative number/);
    expect(headSha(root)).toBe(prHeadSha); // refused before anything ran, no commit/push
  });

  it('refuses --relabel-model equal to --model (re-grounding independence, AC7)', () => {
    const root = setupOneFlagged();
    const prHeadSha = headSha(root);
    const result = run([
      '--base-ref',
      'base',
      '--head-ref',
      'HEAD',
      '--judge',
      'fake',
      '--model',
      'claude-opus-5-5',
      '--max-cost',
      '5',
      '--root',
      root,
      '--apply',
      '--pr-head-sha',
      prHeadSha,
      '--no-push',
      '--retry-mode',
      'on',
      '--retry-max-cost',
      '1',
      '--relabel-model',
      'claude-opus-5-5',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/must differ from the reviewer model/);
    expect(headSha(root)).toBe(prHeadSha); // refused before any commit
  });
});
