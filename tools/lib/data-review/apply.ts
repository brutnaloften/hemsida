/**
 * The `--apply` loop for the data-PR reviewer (epic hemsida-bss6, design: "round 1 review ->
 * decideOutcome -> on revert_and_continue: revert + commit (+ push unless --no-push) -> round 2
 * review on the new head -> decideOutcome ... max 3 rounds, more = escalate"). Wires
 * `./run.ts`'s `runReview`, `./policy.ts`'s `decideOutcome` and `./revert.ts`'s `revertFiles`
 * together and produces the `./outcome.ts` JSON the CLI writes for the workflow (hemsida-bss6.6).
 *
 * This module never posts a PR comment, labels anything, opens an issue or merges — only the
 * workflow does any of that (hemsida-bss6.5's own scope, see the bead description).
 */
import { gitAt } from '../pr.ts';
import { createReviewFileCache, type ReviewCache } from './cache.ts';
import type { FileJudge } from './judge.ts';
import { decideOutcome, DEFAULT_ESCALATE_FRACTION, DEFAULT_MAX_ROUNDS } from './policy.ts';
import type { ReviewTotals } from './report.ts';
import { diffPaths, runReview } from './run.ts';
import { revertFiles } from './revert.ts';
import type { Outcome, RevertedFile, RoundSummary } from './outcome.ts';

export interface ApplyLoopOptions {
  root: string;
  baseRef: string;
  /** The PR branch's HEAD this loop was told to review, re-checked before round 1 (design: "--apply
   * refuses unless --pr-head-sha matches the current HEAD at start"). */
  prHeadSha: string;
  term?: string;
  judge: FileJudge;
  judgeKind: string;
  model: string;
  rulesText: string;
  /** Budget cap given to EACH round's `runReview` call (a fresh cap every round, same as every
   * other round-based tool in this repo never carries an unspent cap forward) — so one `--apply`
   * loop can spend up to `maxRounds * maxCostUsd` in the worst case, most of it round 1 (round 2+
   * mostly reuses round 1's cache, design D-8). */
  maxCostUsd: number;
  concurrency?: number;
  escalateFraction?: number;
  maxRounds?: number;
  fetchText: (dokId: string) => Promise<string | null>;
  cache?: ReviewCache;
  /** Shadow mode (design D-11, the default in CI until go-live): every decision is computed on a
   * throwaway local branch, but nothing is ever pushed and the real branch is left exactly as it
   * started. */
  shadow: boolean;
  /** Push each revert commit to the PR branch. Ignored (always `false`) under `shadow: true`.
   * Default `true`. */
  push?: boolean;
  remote?: string;
  /** Run `pnpm fmt` on a changed `reasoning-pending.json` (see `./revert.ts`). Default `true`; the
   * CLI passes `false` for `--fake`/a scratch `--root`. */
  runFmt?: boolean;
  log?: (message: string) => void;
}

/** Throws unless `root`'s current HEAD is exactly `expectedSha` (design: "guards against reviewing
 * a moved branch"). Exported for the CLI's own early check before any other `--apply` work starts. */
export function assertHeadMatches(root: string, expectedSha: string): void {
  const actual = gitAt(root, 'rev-parse', 'HEAD');
  if (actual !== expectedSha) {
    throw new Error(
      `--apply refused: --pr-head-sha ${expectedSha} does not match the current HEAD ${actual} — ` +
        're-run against the branch current head (it moved since this was dispatched)',
    );
  }
}

function emptyTotals(): ReviewTotals {
  return {
    changed_paths: 0,
    reviewed_promise_files: 0,
    defensible: 0,
    indefensible: 0,
    unjudged: 0,
  };
}

/**
 * Runs the full review -> decide -> revert-and-reloop loop and returns the `./outcome.ts` shape.
 * Never throws for an ordinary escalation or a round's own review problems — those are reported as
 * `action: 'escalate'`, not an exception. It DOES throw for a genuine precondition failure (the
 * head-SHA guard, or a `revertFiles` byte-identity/staging-guard failure, which would be a bug in
 * this tool, not a normal outcome).
 */
export async function runApplyLoop(opts: ApplyLoopOptions): Promise<Outcome> {
  const log = opts.log ?? ((m: string) => console.error(m));
  const maxRounds = opts.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const escalateFraction = opts.escalateFraction ?? DEFAULT_ESCALATE_FRACTION;
  const cache = opts.cache ?? createReviewFileCache(`${opts.root}/tools/out/data-review-cache`);

  assertHeadMatches(opts.root, opts.prHeadSha);

  // Shadow mode: do every revert on a throwaway local branch, never on the branch --apply was
  // called against, and restore that branch (and delete the throwaway one) before returning —
  // design D-11: "never pushes reverts or merges" must also mean "never even leaves the real
  // checkout sitting on a different branch than it started on".
  const startBranch = gitAt(opts.root, 'rev-parse', '--abbrev-ref', 'HEAD');
  const shadowBranch = `data-review-shadow-${opts.prHeadSha.slice(0, 12)}`;
  if (opts.shadow) {
    gitAt(opts.root, 'checkout', '-B', shadowBranch, opts.prHeadSha);
  }

  const rounds: RoundSummary[] = [];
  const reverted: RevertedFile[] = [];
  const everDefensibleIds = new Set<string>();
  let expectedHeadAtRoundStart = opts.prHeadSha;
  let finalAction: Outcome['action'] = 'escalate';
  let finalReasons: string[] = ['internal error: the --apply loop never reached a final decision'];

  try {
    for (let round = 1; ; round++) {
      const actualHeadAtRoundStart = gitAt(opts.root, 'rev-parse', 'HEAD');
      const changedSincePreviousRound =
        round > 1 && actualHeadAtRoundStart !== expectedHeadAtRoundStart
          ? diffPaths(opts.root, expectedHeadAtRoundStart, actualHeadAtRoundStart)
          : [];

      const report = await runReview({
        root: opts.root,
        baseRef: opts.baseRef,
        headRef: 'HEAD',
        term: opts.term,
        fetchText: opts.fetchText,
        judge: opts.judge,
        judgeKind: opts.judgeKind,
        model: opts.model,
        rulesText: opts.rulesText,
        maxCostUsd: opts.maxCostUsd,
        concurrency: opts.concurrency,
        cache,
        log,
      });

      const decision = decideOutcome(report, {
        round,
        maxRounds,
        escalateFraction,
        previouslyDefensibleIds: everDefensibleIds,
        changedSincePreviousRound,
      });
      rounds.push({
        round,
        status: report.status,
        head_sha: report.head_sha,
        totals: report.totals,
        policy_action: decision.action,
        policy_reasons: decision.reasons,
      });
      for (const f of report.files) if (f.decision === 'defensible') everDefensibleIds.add(f.id);

      log(
        `round ${round}: ${report.status}, ${report.totals.indefensible} indefensible of ` +
          `${report.totals.reviewed_promise_files} -> ${decision.action}`,
      );

      if (decision.action === 'escalate') {
        finalAction = 'escalate';
        finalReasons = decision.reasons;
        break;
      }
      if (decision.action === 'merge') {
        finalAction =
          round === 1 &&
          report.totals.reviewed_promise_files === 0 &&
          report.pr_findings.length === 0
            ? 'nothing_to_do'
            : 'merge';
        finalReasons = decision.reasons;
        break;
      }

      // revert_and_continue
      const result = revertFiles({
        root: opts.root,
        baseRef: opts.baseRef,
        term: opts.term ?? inferTermFromRevertPlan(decision.revert),
        items: decision.revert,
        push: opts.shadow ? false : opts.push,
        remote: opts.remote,
        runFmt: opts.runFmt,
      });
      for (const item of decision.revert) {
        reverted.push({
          round,
          id: item.id,
          path: item.path,
          categories: item.categories,
          reason: item.reason,
          commit_sha: result.commitSha,
        });
      }
      expectedHeadAtRoundStart = result.commitSha;
    }
  } finally {
    if (opts.shadow) {
      gitAt(opts.root, 'checkout', startBranch);
      gitAt(opts.root, 'branch', '-D', shadowBranch);
    }
  }

  const finalHeadSha =
    reverted.length > 0
      ? reverted[reverted.length - 1]!.commit_sha
      : rounds[rounds.length - 1]!.head_sha;

  return {
    action: finalAction,
    final_head_sha: finalHeadSha,
    rounds: rounds.length > 0 ? rounds : [{ ...emptyRoundSummary() }],
    reverted,
    reasons: finalReasons,
    shadow: opts.shadow,
  };
}

function emptyRoundSummary(): RoundSummary {
  return {
    round: 1,
    status: 'failed',
    head_sha: 'unknown',
    totals: emptyTotals(),
    policy_action: 'escalate',
    policy_reasons: ['internal error: no round was ever run'],
  };
}

/** `term` is required by `revertFiles` (it fixes up `reasoning-pending.json` for that term); when
 * the CLI never resolved one explicitly, it is inferred from the revert plan's own paths — the same
 * `src/data/<term>/promises/...` shape `./run.ts`'s `PROMISE_PATH_RE` already parses. Every item in
 * one round's plan is a promise file from the same review run, so they always share one term. */
function inferTermFromRevertPlan(items: readonly { path: string }[]): string {
  const m = /^src\/data\/(\d{4}-\d{4})\/promises\//.exec(items[0]?.path ?? '');
  if (!m) {
    throw new Error(
      `--apply: could not infer a term from the revert plan's own paths (${items.map((i) => i.path).join(', ')}); pass --term explicitly`,
    );
  }
  return m[1]!;
}
