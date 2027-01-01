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
import { isRiksdagEvidence, type PromiseRecord } from '../schema.ts';
import { createReviewFileCache, type ReviewCache } from './cache.ts';
import type { FileJudge, ReviewConfidence } from './judge.ts';
import { diffEvidence } from './context.ts';
import {
  decideOutcome,
  planRetries,
  DEFAULT_ESCALATE_FRACTION,
  DEFAULT_MAX_ROUNDS,
  isPartialPipelineRunPrBody,
  partialPipelineRunNote,
  type DecideOutcomeResult,
  type RevertPlanItem,
} from './policy.ts';
import { diffPaths, runReview } from './run.ts';
import type { ReviewRunReport } from './report.ts';
import {
  applyReviewChanges,
  isByteIdenticalToRef,
  promiseAtRef,
  promiseOnDisk,
  revertFiles,
  type AcceptedRetryForCommit,
} from './revert.ts';
import { loadVerdictHistory } from './history.ts';
import { loadLinkInstructions } from './retry-prompt.ts';
import {
  runRetries,
  type AcceptedRetryResult,
  type PreparedRetryFile,
  type RetryResult,
  type RevertedRetryResult,
} from './retry.ts';
import type { RelabelCache } from './retry-cache.ts';
import { DEFAULT_RELABEL_MODEL, type RelabelJudge } from './retry-judge.ts';
import type { ReasoningJudge } from '../write-reasoning.ts';
import { createBudget } from '../run-budget.ts';
import {
  RETRY_MODES,
  type Outcome,
  type RetriedFile,
  type RetryMode,
  type RevertedFile,
  type RoundSummary,
} from './outcome.ts';
import { loadSourceDates } from '../source-dates.ts';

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

  // ---- Re-grounding (epic hemsida-rbfg, design R-4/R-7). All below are unused and may be omitted
  // when `retryMode` is `'off'` (the default) — a run with `retryMode: 'off'` never imports any of
  // this, let alone calls it, so AC1's "byte-for-byte today's behaviour" holds by construction. ----

  /** Rollout mode (design R-7). Default `'off'`. */
  retryMode?: RetryMode;
  /** The separate retry ledger's cap (design R-5) — required whenever `retryMode !== 'off'` (the
   * CLI enforces this before any spend; this function throws the same way if a caller skips that
   * check, see the top of `runApplyLoop`). A `0`/non-positive cap is a valid, deliberate "spend
   * nothing" setting (AC5): every retry-eligible file reverts for 'retry budget exhausted' without
   * calling the relabel judge at all, rather than throwing (`../run-budget.ts`'s `createBudget`
   * itself refuses a non-positive cap, so this is special-cased before ever calling it). */
  retryMaxCostUsd?: number;
  /** `./retry.ts`'s `DEFAULT_MAX_RETRIES` when omitted. */
  maxRetries?: number;
  acceptConfidence?: ReviewConfidence;
  minConfidence?: ReviewConfidence;
  relabelJudge?: RelabelJudge;
  relabelModel?: string;
  relabelCache?: RelabelCache;
  reasoningJudge?: ReasoningJudge;
  reasoningModel?: string;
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
  const retryMode: RetryMode = opts.retryMode ?? 'off';
  if (!RETRY_MODES.includes(retryMode)) {
    throw new Error(
      `runApplyLoop: invalid retryMode '${retryMode}' (expected one of ${RETRY_MODES.join(', ')})`,
    );
  }
  if (retryMode !== 'off' && opts.retryMaxCostUsd === undefined) {
    throw new Error("runApplyLoop: retryMaxCostUsd is required when retryMode is not 'off'");
  }
  if (retryMode !== 'off' && (!opts.relabelJudge || !opts.reasoningJudge)) {
    throw new Error(
      "runApplyLoop: relabelJudge and reasoningJudge are required when retryMode is not 'off'",
    );
  }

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
  const retried: RetriedFile[] = [];
  let retrySpend: { cap_usd: number; spent_usd: number } | undefined;
  const everDefensibleIds = new Set<string>();
  let expectedHeadAtRoundStart = opts.prHeadSha;
  // Tracks the last commit this loop actually made, independent of `reverted` (epic hemsida-rbfg:
  // a `retryMode: 'on'` round where EVERY retry-eligible file was accepted leaves `revertSet` — and
  // therefore `reverted` — empty for that round, even though `applyReviewChanges` still made a real
  // commit that `final_head_sha` below must report).
  let lastCommitSha: string | undefined;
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
          report.pr_findings.length === 0 &&
          // Decision and motion files that passed their checks are the run's whole point: merge them,
          // and so is the record of decisions checked for a missing link (an open PR blocks the next run).
          !diffPaths(opts.root, opts.baseRef, 'HEAD').some((p) =>
            /\/(decisions|motions)\/|\/decisions-checked-unlinked\.json$/.test(p),
          )
            ? 'nothing_to_do'
            : 'merge';
        finalReasons = decision.reasons;
        break;
      }

      // revert_and_continue
      const term = opts.term ?? inferTermFromRevertPlan(decision.revert);
      let revertSet: RevertPlanItem[] = decision.revert;
      let acceptedSet: AcceptedRetryForCommit[] = [];

      // Re-grounding (epic hemsida-rbfg, design R-4/R-2v): round 1 only, and only past this point —
      // `decideOutcome` already ran above for THIS round, so an escalate/merge round never reaches
      // here and never spends a single relabel/reasoning call (AC4). Code review round 2 (PR #350,
      // important 4): this `round === 1` check IS load-bearing, not dead code — an earlier version
      // of this comment argued a round 2+ `revert_and_continue` on retry-eligible content was
      // structurally unreachable because `everDefensibleIds` tracks every accepted id and
      // `decideOutcome`'s "regressed" rule escalates any later flag on one. That argument silently
      // assumed `opts.baseRef` names the exact merge-base commit. It need not: `./run.ts`'s
      // `diffPaths` diffs a three-dot `baseRef...HEAD` against the MERGE BASE of the two, while
      // `revertFiles`/`applyReviewChanges` restore a flagged file to `baseRef` ITSELF — and the CI
      // workflow (hemsida-rbfg.7) passes a moving branch tip (`origin/$BASE_REF`), not a pinned SHA.
      // If `main` advances a promise file after this PR branched, reverting that file restores it to
      // `main`'s NEWER content, not the merge-base content the three-dot diff compares against — so
      // the file stays in every later round's diff, was never in `everDefensibleIds` (it was
      // INDEFENSIBLE in round 1, never accepted), and a fresh flag on it in round 2+ is a genuine,
      // untracked `revert_and_continue`, reaching this exact line were it not for `round === 1`
      // (confirmed by `./apply-retry.test.ts`'s "an advanced base ref" test, built on exactly this
      // scenario).
      if (round === 1 && retryMode !== 'off') {
        const integration = await runRetryIntegration({
          root: opts.root,
          baseRef: opts.baseRef,
          term,
          decision,
          report,
          retryMode,
          retryMaxCostUsd: opts.retryMaxCostUsd!,
          maxRetries: opts.maxRetries,
          acceptConfidence: opts.acceptConfidence,
          minConfidence: opts.minConfidence,
          relabelJudge: opts.relabelJudge,
          relabelModel: opts.relabelModel,
          relabelCache: opts.relabelCache,
          reasoningJudge: opts.reasoningJudge,
          reasoningModel: opts.reasoningModel,
          reviewJudge: opts.judge,
          judgeKind: opts.judgeKind,
          reviewModel: opts.model,
          reviewCache: cache,
          verdictRulesText: opts.rulesText,
          fetchText: opts.fetchText,
          log,
        });
        retried.push(...integration.retried);
        if (integration.retrySpend) retrySpend = integration.retrySpend;
        if (retryMode === 'on') {
          revertSet = integration.revertSet;
          acceptedSet = integration.acceptedSet;
          for (const a of acceptedSet) everDefensibleIds.add(a.id);
        }
        // `retryMode === 'shadow'`: `revertSet` stays `decision.revert` — the commit below must be
        // a pure revert of everything flagged, byte-identical to `retryMode: 'off'` (AC3); only the
        // reporting above (`retried`/`retrySpend`) differs.
      }

      // hemsida-4ejk: a flagged file can be ALREADY byte-identical to `baseRef`'s CURRENT content
      // — the exact mechanism the big comment above describes: `diffPaths` keeps reporting it as
      // "changed" (it diffs against the ORIGINAL merge base) even after an earlier round of this
      // same loop already restored it to `baseRef`, once `baseRef` (a moving ref) has advanced past
      // that merge base. Committing another revert for such a file would change nothing on disk —
      // only append a redundant verdict-history entry — and loop to `maxRounds`/escalation for a
      // situation that is otherwise harmless. Drop it from this round's revert set instead; never
      // filters `acceptedSet` (a re-grounded candidate is, by design, never byte-identical to base).
      const alreadyResolved = revertSet.filter((item) =>
        isByteIdenticalToRef(opts.root, opts.baseRef, item.path),
      );
      if (alreadyResolved.length > 0) {
        const resolvedIds = new Set(alreadyResolved.map((item) => item.id));
        revertSet = revertSet.filter((item) => !resolvedIds.has(item.id));
        log(
          `round ${round}: ${alreadyResolved.length} flagged file(s) already byte-identical to ` +
            `${opts.baseRef} — skipping a no-op revert for: ` +
            alreadyResolved.map((i) => i.id).join(', '),
        );
      }

      if (revertSet.length === 0 && acceptedSet.length === 0) {
        // Nothing left to actually commit this round. `decideOutcome` never returns an empty
        // `decision.revert` for `revert_and_continue` (`flagged === 0` is the `merge` branch), so
        // reaching this with an empty filtered `revertSet` and no accepted candidates means every
        // flagged file this round was already resolved above — treat the loop as finished (merge)
        // rather than re-reviewing the same already-resolved content again next round.
        finalAction = 'merge';
        finalReasons = [
          `${alreadyResolved.length} flagged file(s) were already byte-identical to ` +
            `${opts.baseRef}'s current content (a no-op revert) and needed no further commit: ` +
            alreadyResolved.map((i) => i.id).join(', '),
        ];
        break;
      }

      const result =
        round === 1 && retryMode === 'on'
          ? applyReviewChanges({
              root: opts.root,
              baseRef: opts.baseRef,
              term,
              reverts: revertSet,
              regrounded: acceptedSet,
              push: opts.shadow ? false : opts.push,
              remote: opts.remote,
              runFmt: opts.runFmt,
              prNumber: opts.prNumber,
            })
          : revertFiles({
              root: opts.root,
              baseRef: opts.baseRef,
              term,
              items: revertSet,
              push: opts.shadow ? false : opts.push,
              remote: opts.remote,
              runFmt: opts.runFmt,
              prNumber: opts.prNumber,
            });
      for (const item of revertSet) {
        reverted.push({
          round,
          id: item.id,
          path: item.path,
          categories: item.categories,
          reason: item.reason,
          commit_sha: result.commitSha,
          retry_attempts: item.retry_attempts,
        });
      }
      expectedHeadAtRoundStart = result.commitSha;
      lastCommitSha = result.commitSha;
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
    lastCommitSha ?? (rounds.length > 0 ? rounds[rounds.length - 1]!.head_sha : opts.prHeadSha);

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
    retry_mode: retryMode,
    retried,
    ...(retrySpend ? { retry_spend: retrySpend } : {}),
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

// ---- Re-grounding integration (epic hemsida-rbfg, design R-4). --------------------------------

interface RetryIntegrationOptions {
  root: string;
  baseRef: string;
  term: string;
  decision: DecideOutcomeResult;
  report: ReviewRunReport;
  /** Never `'off'` — the caller only invokes this when `retryMode !== 'off'`. */
  retryMode: RetryMode;
  retryMaxCostUsd: number;
  maxRetries?: number;
  acceptConfidence?: ReviewConfidence;
  minConfidence?: ReviewConfidence;
  relabelJudge: RelabelJudge | undefined;
  relabelModel?: string;
  relabelCache?: RelabelCache;
  reasoningJudge: ReasoningJudge | undefined;
  reasoningModel?: string;
  reviewJudge: FileJudge;
  judgeKind: string;
  reviewModel: string;
  reviewCache: ReviewCache;
  verdictRulesText: string;
  fetchText: (dokId: string) => Promise<string | null>;
  log: (message: string) => void;
}

interface RetryIntegrationResult {
  retried: RetriedFile[];
  retrySpend?: { cap_usd: number; spent_usd: number };
  /** Meaningful only when the caller's `retryMode === 'on'`: `revertNow` plus every retry attempt
   * that still ended up reverted, each with `retry_attempts` set (design R-6b). Under `'shadow'`
   * the caller ignores this and commits a pure revert of the whole original `decision.revert`
   * instead (AC3). */
  revertSet: RevertPlanItem[];
  /** Meaningful only when `retryMode === 'on'`: every accepted candidate, ready for
   * `./revert.ts`'s `applyReviewChanges`. Always `[]` under `'shadow'`. */
  acceptedSet: AcceptedRetryForCommit[];
}

/** The categories an item/result's own findings cover — used both for a `RetriedFile`'s
 * `original_categories` and a `reviewer_retry` history entry's `categories`. */
function categoriesOf(findings: readonly { category: string }[]): string[] {
  return [...new Set(findings.map((f) => f.category))];
}

/** `RetriedFile`/`RevertedRetryResult` reasons whose text is NOT a short, bounded phrase from
 * `./retry.ts`'s own fixed vocabulary (e.g. `'retry budget exhausted'`, a reviewer finding's own
 * `detail` via `leadReviewReason`, or `./retry-candidate.ts`'s own EXPECTED `'reasoning validator
 * exhausted'`/`'term mismatch: ...'` failures) but instead interpolates arbitrary external text — a
 * relabel judge's own `err.message`, a blind review's own judge error, or `./retry-candidate.ts`'s
 * tagged `'unexpected error: ...'` catch-all (an invariant violation or any other thrown error, as
 * opposed to its other, expected `{ kind: 'failed' }` outcomes). Code review round 1, important 3
 * (minor): "relabel error: <message>" ended up verbatim in `verdict-history.json`, which is
 * permanent provenance a human may read later, not a debug log. Code review round 2: the first
 * version of this function also collapsed EVERY `'candidate build failed: ...'` reason, including
 * the expected `'reasoning validator exhausted'`/`'term mismatch: ...'` ones wrapped inside it —
 * mislabeling an ordinary rejection as an internal error. Now keyed on the `'unexpected error:'`
 * marker specifically, so only the genuinely unexpected case collapses; the raw text is still
 * visible in the tool's own `log(...)` output either way. */
export function sanitizeRetryStatus(reason: string): string {
  if (
    reason.startsWith('relabel error:') ||
    reason.startsWith('blind review was unjudged:') ||
    reason.startsWith('candidate build failed: unexpected error:') ||
    reason.startsWith('internal error') ||
    reason.includes('(internal error)')
  ) {
    return 're-grounding attempt failed (internal error)';
  }
  return reason;
}

/** The retry-attempt status note appended to a reverted-after-retry item's original reason (code
 * review round 1, important 3): names how many attempts ran, or omits that clause entirely when
 * the file was never actually attempted (budget exhausted before attempt 1, `r.attempts === 0`). */
function retryStatusNote(r: { attempts: number; reason: string }): string {
  const status = sanitizeRetryStatus(r.reason);
  return r.attempts > 0 ? `retried ${r.attempts} time(s), still rejected: ${status}` : status;
}

/**
 * Round-1-only re-grounding integration (epic hemsida-rbfg, design R-3/R-4/R-5): partitions
 * `decision.revert` into retry-eligible and not (`./policy.ts`'s `planRetries`), runs the attempt
 * loop (`./retry.ts`'s `runRetries`) under a fresh retry ledger, and reports every outcome —
 * without writing or committing anything itself (`./apply.ts`'s own caller decides what to commit,
 * per `retryMode`). A non-positive `retryMaxCostUsd` (AC5: "retry budget of 0") never calls
 * `createBudget` (which itself refuses a non-positive cap) or the relabel judge at all — every
 * eligible file reverts for 'retry budget exhausted' with zero spend, exactly as an exhausted real
 * budget would.
 */
async function runRetryIntegration(opts: RetryIntegrationOptions): Promise<RetryIntegrationResult> {
  const recordsById = new Map<string, { base: PromiseRecord | undefined; head: PromiseRecord }>();
  for (const item of opts.decision.revert) {
    const head = promiseOnDisk(opts.root, item.path);
    if (!head) continue; // Internal error (the file is on disk, head came from this very report).
    recordsById.set(item.id, { base: promiseAtRef(opts.root, opts.baseRef, item.path), head });
  }

  const headAddsSfs = (id: string): boolean => {
    const rec = recordsById.get(id);
    if (!rec?.base) return false; // No base: `planRetries` already excludes this (base_verdict check).
    return diffEvidence(rec.base.evidence, rec.head.evidence).added.some(
      (e) => isRiksdagEvidence(e) && e.kind === 'sfs',
    );
  };

  const { retry, revertNow } = planRetries(opts.decision, opts.report, { headAddsSfs });

  const preparedById = new Map<string, PreparedRetryFile>();
  for (const item of retry) {
    const rec = recordsById.get(item.id);
    const fileRow = opts.report.files.find((f) => f.id === item.id);
    if (!rec?.base || !fileRow) continue; // `runRetries` reports "no prepared base/head" itself.
    preparedById.set(item.id, {
      base: rec.base,
      head: rec.head,
      path: item.path,
      term: opts.term,
      firstPassFindings: fileRow.findings,
    });
  }

  let retryResults: RetryResult[] = [];
  let retrySpend: { cap_usd: number; spent_usd: number } | undefined;

  if (retry.length > 0) {
    if (opts.retryMaxCostUsd <= 0) {
      retryResults = retry.map((item) => ({
        id: item.id,
        path: item.path,
        outcome: 'reverted',
        attempts: 0,
        reason: 'retry budget exhausted',
        original_findings:
          preparedById.get(item.id)?.firstPassFindings.filter((f) => f.severity === 'hard') ?? [],
        spend_usd: 0,
        relabel_cost_usd: 0,
        reasoning_cost_usd: 0,
        review_cost_usd: 0,
      }));
      retrySpend = { cap_usd: opts.retryMaxCostUsd, spent_usd: 0 };
    } else {
      const retryBudget = createBudget(opts.retryMaxCostUsd);
      retryResults = await runRetries({
        items: retry,
        preparedById,
        relabelJudge: opts.relabelJudge!,
        relabelModel: opts.relabelModel ?? DEFAULT_RELABEL_MODEL,
        relabelCache: opts.relabelCache,
        reasoningJudge: opts.reasoningJudge!,
        reasoningModel: opts.reasoningModel ?? DEFAULT_RELABEL_MODEL,
        reviewJudge: opts.reviewJudge,
        judgeKind: opts.judgeKind,
        reviewModel: opts.reviewModel,
        reviewCache: opts.reviewCache,
        loadLinkInstructions: (t) => loadLinkInstructions(opts.root, t),
        verdictRulesText: opts.verdictRulesText,
        fetchText: opts.fetchText,
        history: loadVerdictHistory(opts.root, opts.term),
        today: new Date().toISOString().slice(0, 10),
        sourceDates: loadSourceDates(opts.root),
        retryBudget,
        maxRetries: opts.maxRetries,
        acceptConfidence: opts.acceptConfidence,
        minConfidence: opts.minConfidence,
        log: opts.log,
      });
      // `outcome.ts`'s `retry_spend` is a `z.strictObject({cap_usd, spent_usd})` — `summary()`
      // (`../run-budget.ts`) also returns `remaining_usd`/`entries`, which `outcomeSchema.parse`
      // rejects with `unrecognized_keys`. Code review round 1, critical 1: every shadow/on run
      // that reached the attempt loop crashed on that `.parse` call in the CLI, AFTER the commit
      // (and push) this loop makes further down had already happened. Stripped to the documented
      // shape here rather than widening the schema: `remaining_usd`/`entries` are not meant to be
      // surfaced in the outcome JSON.
      const fullSummary = retryBudget.summary();
      retrySpend = { cap_usd: fullSummary.cap_usd, spent_usd: fullSummary.spent_usd };
    }
  }

  const retried: RetriedFile[] = retryResults.map((r) =>
    r.outcome === 'accepted'
      ? {
          id: r.id,
          path: r.path,
          outcome: 'accepted',
          attempts: r.attempt,
          original_categories: categoriesOf(r.original_findings),
          dropped: r.dropped.map((d) => d.designation),
          spend_usd: r.spend_usd,
          applied: opts.retryMode === 'on',
          ...(r.review.summary_en ? { review_summary: r.review.summary_en } : {}),
        }
      : {
          id: r.id,
          path: r.path,
          outcome: 'reverted',
          attempts: r.attempts,
          original_categories: categoriesOf(r.original_findings),
          dropped: [],
          spend_usd: r.spend_usd,
          applied: false,
          // Minor (b), code review round 1: a shadow-mode report could not say WHY a retry
          // failed, only that it did. Sanitized the same way the revert reason appended below is.
          reason: sanitizeRetryStatus(r.reason),
        },
  );

  const accepted = retryResults.filter((r): r is AcceptedRetryResult => r.outcome === 'accepted');
  const revertedFromRetry = retryResults.filter(
    (r): r is RevertedRetryResult => r.outcome === 'reverted',
  );

  const revertSet: RevertPlanItem[] = [
    ...revertNow,
    ...revertedFromRetry.map((r) => {
      const original = retry.find((i) => i.id === r.id)!;
      return {
        id: original.id,
        path: original.path,
        categories: original.categories,
        // Code review round 1, important 3: this used to REPLACE `original.reason` (the real,
        // specific reason this file was flagged for revert in the first place — "never a generic
        // reason", `./policy.ts`'s own `leadReason`) with only the retry loop's status, so the
        // commit body, the `reviewer_revert` history entry and `outcome.reverted[].reason` all lost
        // why the file was ever flagged, keeping only "re-grounding also failed". The design (bead
        // hemsida-rbfg.6) asks for today's original reason with an attempt note APPENDED, not
        // replaced. `sanitizeRetryStatus` keeps a raw internal error (e.g. a relabel judge's own
        // `err.message`) out of `verdict-history.json`, which is permanent provenance, not a log.
        reason: `${original.reason} (${retryStatusNote(r)})`,
        retry_attempts: r.attempts,
      };
    }),
  ];

  const acceptedSet: AcceptedRetryForCommit[] = accepted.map((r) => ({
    id: r.id,
    path: r.path,
    attempt: r.attempt,
    record: r.record,
    head: preparedById.get(r.id)!.head,
    dropped: r.dropped,
    originalFindings: r.original_findings,
  }));

  return { retried, retrySpend, revertSet, acceptedSet };
}
