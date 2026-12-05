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
import {
  decideOutcome,
  DEFAULT_ESCALATE_FRACTION,
  DEFAULT_MAX_ROUNDS,
  isPartialPipelineRunPrBody,
  partialPipelineRunNote,
} from './policy.ts';
import { diffPaths, runReview } from './run.ts';
import { revertFiles } from './revert.ts';
import type { Outcome, RevertedFile, RoundSummary } from './outcome.ts';

export interface ApplyLoopOptions {
  root: string;
  /** See `./revert.ts`'s own `RevertOptions.baseRef` doc comment: MUST be the exact ref each
   * round's review diffed against, not just "a ref that happens to contain roughly the same
   * history" — a caller against a real GitHub PR must pass the PR's actual base/merge-base SHA. */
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
  /** The PR's own body text, when available — only consulted for `isPartialPipelineRunPrBody`
   * (design D-7: "surface, not escalate, when the PR body says the pipeline run was partial").
   * Never required: omitting it just means this loop cannot surface that note. */
  prBody?: string;
  /** The PR this loop is reviewing, when known — passed straight through to every `revertFiles`
   * call's own `prNumber` (hemsida-bss6.9 AC1: a verdict-history entry records the PR it came from).
   * Never required: omitting it just means an entry's `pr_number` stays unset. */
  prNumber?: number;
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

/** What `root` was checked out to before this loop started: either a branch name, or a detached
 * commit SHA (`git symbolic-ref` fails on a detached HEAD — code review on this bead found that
 * the earlier version of this file used `rev-parse --abbrev-ref HEAD`, which returns the literal
 * STRING `"HEAD"` when detached, silently producing a branch name that does not exist). Restoring
 * to the right one of these two shapes afterwards is the fix for that bug. */
type StartRef = { kind: 'branch'; name: string } | { kind: 'detached'; sha: string };

function currentRef(root: string): StartRef {
  try {
    const name = gitAt(root, 'symbolic-ref', '--short', '-q', 'HEAD');
    if (name) return { kind: 'branch', name };
  } catch {
    // Detached HEAD: `git symbolic-ref` fails (exit 1); fall through to the detached case below.
  }
  return { kind: 'detached', sha: gitAt(root, 'rev-parse', 'HEAD') };
}

/**
 * Refuses to proceed if `root` has ANY uncommitted change to a tracked file — staged or not
 * (`git status --porcelain --untracked-files=no`; untracked files are deliberately excluded, since
 * this tool never touches a path it doesn't already know about, so an untracked file lying around
 * is never at risk). Code review round 2 on this bead found that `restoreToStartRef`'s `checkout
 * -f` — needed to recover from this tool's OWN failed-mid-revert staged state — will just as
 * happily discard pre-existing uncommitted work that had nothing to do with this run: an unstaged
 * edit gets carried onto the shadow branch and then silently wiped by the forced restore, and a
 * staged edit makes `revertFiles` itself refuse (its own pre-existing-staged guard), which THEN
 * triggers this same forced-restore cleanup. Checked in BOTH shadow and non-shadow mode, right
 * after the head-SHA guard, before anything else (no judge, no billing gate, no checkout) runs.
 */
function assertCleanWorkingTree(root: string): void {
  const status = gitAt(root, 'status', '--porcelain', '--untracked-files=no');
  if (status !== '') {
    throw new Error(
      `--apply refused: ${root} has uncommitted change(s) to tracked file(s) — both shadow and ` +
        'non-shadow mode need to force-restore the working tree during cleanup, which would ' +
        `otherwise discard this; commit, stash or discard them first:\n${status}`,
    );
  }
}

/** `-f` so this discards any uncommitted/staged state left behind by a `revertFiles` call that
 * threw partway through (after `git add`, before `git commit`) — restoring to the start ref must
 * never leave the real checkout dirty, regardless of where the loop failed. */
function restoreToStartRef(root: string, start: StartRef): void {
  if (start.kind === 'branch') {
    gitAt(root, 'checkout', '-f', start.name);
  } else {
    gitAt(root, 'checkout', '-f', '--detach', start.sha);
  }
}

/** Best-effort shadow-branch cleanup: NEVER throws (a cleanup failure must not mask the real error
 * from the loop body, nor — on a clean run — discard the outcome this function already computed).
 * Logs loudly instead; a stray local branch or a checkout left on it is a real problem worth
 * noticing, but losing the outcome JSON over it would be worse. */
function cleanupShadow(
  root: string,
  start: StartRef,
  shadowBranch: string,
  log: (m: string) => void,
): void {
  try {
    restoreToStartRef(root, start);
  } catch (err) {
    log(
      `WARNING: --shadow failed to restore the original ref after running (left on '${shadowBranch}'): ` +
        String(err),
    );
    return; // Don't attempt the delete below — it is still checked out, so it would fail too.
  }
  try {
    gitAt(root, 'branch', '-D', shadowBranch);
  } catch (err) {
    log(
      `WARNING: --shadow left a stray local branch '${shadowBranch}' (failed to delete it): ${String(err)}`,
    );
  }
}

/**
 * Runs the full review -> decide -> revert-and-reloop loop and returns the `./outcome.ts` shape.
 * Never throws for an ordinary escalation or a round's own review problems — those are reported as
 * `action: 'escalate'`, not an exception. It DOES throw for a genuine precondition failure (the
 * head-SHA guard, a detached-HEAD refusal outside `--shadow`, or a `revertFiles` byte-identity/
 * staging-guard failure, which would be a bug in this tool, not a normal outcome).
 */
export async function runApplyLoop(opts: ApplyLoopOptions): Promise<Outcome> {
  const log = opts.log ?? ((m: string) => console.error(m));
  const maxRounds = opts.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const escalateFraction = opts.escalateFraction ?? DEFAULT_ESCALATE_FRACTION;
  const cache = opts.cache ?? createReviewFileCache(`${opts.root}/tools/out/data-review-cache`);
  const partialPipelineRun = opts.prBody !== undefined && isPartialPipelineRunPrBody(opts.prBody);

  assertHeadMatches(opts.root, opts.prHeadSha);
  assertCleanWorkingTree(opts.root);

  const startRef = currentRef(opts.root);
  if (!opts.shadow && startRef.kind === 'detached') {
    // A non-shadow run commits (and later pushes) on whatever `root` is checked out to. A detached
    // HEAD has no branch for `git push` to target, so this would otherwise fail late and
    // confusingly, after already committing locally — refuse up front instead.
    throw new Error(
      '--apply (non-shadow) refused: the checkout at --root is on a detached HEAD, so there is no ' +
        'branch for a revert commit to push to — check out the PR branch first, or pass --shadow',
    );
  }
  // Shadow mode: do every revert on a throwaway local branch, never on the branch --apply was
  // called against, and restore that branch (and delete the throwaway one) before returning —
  // design D-11: "never pushes reverts or merges" must also mean "never even leaves the real
  // checkout sitting on a different branch than it started on". The branch name mixes the head SHA
  // with the process id and a timestamp so a concurrent/previous run's shadow branch is never
  // silently reset by `checkout -B` reusing the same name.
  const shadowBranch = `data-review-shadow-${opts.prHeadSha.slice(0, 12)}-${process.pid}-${Date.now()}`;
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
      if (round > maxRounds) {
        // Checked BEFORE spending anything on a review this round would never act on past this
        // point (code review: the earlier version ran the review first and only then discovered,
        // via `decideOutcome`'s own round>maxRounds check, that it had to escalate anyway).
        finalAction = 'escalate';
        finalReasons = [
          `round ${round} exceeds the max of ${maxRounds} rounds for one --apply loop`,
          // Same surfacing note `decideOutcome` itself would have appended (code review round 2:
          // this early-exit path must not silently drop it just because it never calls
          // `decideOutcome` for this round — `pipeline_run_partial` on the outcome carries the same
          // fact regardless, but `reasons` should say so too).
          ...(partialPipelineRun ? [partialPipelineRunNote()] : []),
        ];
        break;
      }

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
        partialPipelineRun,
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
        prNumber: opts.prNumber,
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
  } catch (err) {
    // `HEAD` has not moved past the last successfully made commit (a `revertFiles` call only moves
    // it on a successful `git commit`), so a hard reset to `HEAD` discards exactly the staged/
    // unstaged leftovers THIS run's own failed attempt made — never pre-existing work, which
    // `assertCleanWorkingTree` already refused to run with. This runs in BOTH modes: code review
    // round 2 noted a non-shadow failure used to leave the real branch dirty with no cleanup at all.
    try {
      gitAt(opts.root, 'reset', '--hard', 'HEAD');
    } catch (resetErr) {
      log(
        `WARNING: failed to reset ${opts.root} to HEAD during error cleanup: ${String(resetErr)}`,
      );
    }
    if (opts.shadow) cleanupShadow(opts.root, startRef, shadowBranch, log);
    throw err;
  }
  if (opts.shadow) cleanupShadow(opts.root, startRef, shadowBranch, log);

  // `rounds` is empty only when `round > maxRounds` fired on round 1, i.e. `maxRounds < 1` — a
  // caller error (every reasonable default/CLI value is >= 1), not a real loop outcome; this still
  // reports SOMETHING sensible rather than indexing into an empty array.
  const finalHeadSha =
    reverted.length > 0
      ? reverted[reverted.length - 1]!.commit_sha
      : rounds.length > 0
        ? rounds[rounds.length - 1]!.head_sha
        : opts.prHeadSha;

  return {
    // NOTE for hemsida-bss6.6: under `shadow: true`, `final_head_sha` is a commit that exists only
    // as a (possibly already garbage-collected) dangling object once this function returns — the
    // shadow branch that reached it was deleted in `cleanupShadow` above, and it was never pushed.
    // The workflow must never try to `--match-head-commit`/merge using this SHA in shadow mode; it
    // is reported only so a shadow run's own log/outcome is self-describing.
    action: finalAction,
    final_head_sha: finalHeadSha,
    rounds:
      rounds.length > 0
        ? rounds
        : [
            {
              round: 1,
              status: 'failed',
              head_sha: opts.prHeadSha,
              totals: {
                changed_paths: 0,
                reviewed_promise_files: 0,
                defensible: 0,
                indefensible: 0,
                unjudged: 0,
              },
              policy_action: 'escalate',
              policy_reasons: ['internal error: no round was ever run (maxRounds < 1?)'],
            },
          ],
    reverted,
    reasons: finalReasons,
    shadow: opts.shadow,
    pipeline_run_partial: partialPipelineRun,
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
