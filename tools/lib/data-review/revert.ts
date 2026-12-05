/**
 * Git side effects for the data-PR reviewer's revert-and-reloop (epic hemsida-bss6, design D-7/D-2,
 * hemsida-bss6.5): takes a `RevertPlanItem[]` from `./policy.ts`'s `decideOutcome` and actually
 * restores those promise files to the base ref's content on disk, commits and (by default) pushes.
 * This is the one module in the epic that is NOT pure — everything here shells out to `git` via
 * `../pr.ts`'s `gitAt` (which runs with `HUSKY=0`, see that module's own doc comment, so a `git
 * checkout`/`commit` here never trips a `post-checkout`/`pre-commit` hook that shells out to `bd`,
 * not installed in the CI runner this is meant to run in).
 *
 * Per AGENTS.md ("revert a promotion to unassessed rather than polish one that cannot be defended")
 * and design D-2 ("whole file restored... no partial edits, no polishing"), a flagged file is always
 * restored WHOLE, never patched. `git checkout <baseRef> -- <path>` (not `git show` piped into a
 * write) is deliberate: `git show`'s output goes through a trimming helper elsewhere in this repo
 * (`gitAt`'s callers that read stdout), and a promise file written with `writeJsonAtomic` always ends
 * in a trailing newline the base ref's blob itself has — `git checkout` copies the blob's exact bytes
 * into the working tree with no such risk, so the byte-identical assertion below is also a genuine
 * check of this function's own correctness, not just of `git`'s.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../json.ts';
import { gitAt, parseNameList } from '../pr.ts';
import { isBetDecided } from '../decided-by.ts';
import { assertStagingGuard } from '../riksdag-incremental.ts';
import { isRiksdagEvidence, promiseSchema, type PromiseRecord } from '../schema.ts';
import {
  appendVerdictHistoryEntries,
  buildReviewerRetryEntry,
  buildReviewerRevertEntry,
  verdictHistoryRelPath,
  type RejectedPair,
  type VerdictHistoryEntry,
} from './history.ts';
import type { RevertPlanItem } from './policy.ts';
import type { DroppedCandidateDocument } from './retry-candidate.ts';
import type { Finding } from './types.ts';

export interface RevertOptions {
  /** Repo root (or a scratch `--root`) this revert operates against. */
  root: string;
  /** The ref every flagged file is restored to (`git checkout <baseRef> -- <path>`) — MUST be the
   * exact same ref the review round diffed against (`./run.ts`'s `diffPaths`, a three-dot
   * `<baseRef>...<headRef>` diff against their merge base). When `baseRef` is a branch whose tip
   * has moved since the PR's actual merge base (e.g. `main` after another PR merged), the two can
   * disagree about what "changed" even means for a given path — a caller driving this against a
   * real GitHub PR (hemsida-bss6.6) must pass the PR's actual base/merge-base SHA here, not assume
   * a branch name like `main` is equivalent to it. */
  baseRef: string;
  /** Term whose `reasoning-pending.json` may need a matching fix-up (design: "drop reverted ids that
   * are not in the base ref's own reasoning-pending.json"). */
  term: string;
  items: readonly RevertPlanItem[];
  /** Push the commit to `remote`/`branch` once made. Default `true`; the CLI passes `false` for
   * `--no-push` and for `--shadow` (design: shadow mode "never pushes reverts or merges"). */
  push?: boolean;
  /** Remote to push to. Default `'origin'`. */
  remote?: string;
  /** Branch to push. Default: the current branch at `root`. */
  branch?: string;
  /** Run `pnpm fmt` on a changed `reasoning-pending.json`. Default `true`; the CLI passes `false`
   * under `--fake`/a scratch `--root`, which has no `node_modules` of its own for `pnpm fmt` to run
   * against (same convention as `tools/riksdag-incremental.ts`'s own `!fake` guard on its `pnpm fmt`
   * call). */
  runFmt?: boolean;
  /** The PR this revert happened on, when known (hemsida-bss6.9's `VerdictHistoryEntry.pr_number`).
   * Absent for a local `--apply` run not yet tied to a real GitHub PR. */
  prNumber?: number;
  /** Date recorded on every verdict-history entry this call appends, `YYYY-MM-DD`. Defaults to
   * today (UTC) — a parameter mainly so tests can pin it. */
  today?: string;
  /** Overrides the live "decided" status this call would otherwise compute itself (via
   * `cachedBetDecidedStatus`, reading `tools/out/riksdag-text/<dok_id>.xml` under `root`) for a
   * given dok_id, so each history entry can record an accurate `decided_at_rejection`
   * (hemsida-bss6.9's expiry design). Mainly for tests that want a specific status without a real
   * cached XML file on disk; production callers (`./apply.ts`'s `runApplyLoop`) can leave this
   * unset and rely on the cache-based default, which already reflects the SAME live status the
   * review round itself judged against (the cache the review step fetched into). */
  decidedByDokId?: ReadonlyMap<string, boolean>;
}

export interface RevertResult {
  commitSha: string;
  /** Every path actually staged and committed (the reverted promise files, plus
   * `reasoning-pending.json` when it changed). */
  committedPaths: string[];
  message: string;
  pushed: boolean;
}

/** Collapses internal whitespace/newlines to a single space, so a finding's `detail` (which can
 * legitimately contain a newline, e.g. a multi-sentence absence-claim quote) never breaks the
 * commit body's one-line-per-id bullet list. Same purpose as `./report.ts`'s own `oneLine` for its
 * markdown table cells, duplicated rather than imported: that one also escapes `|` for a markdown
 * table, which a git commit message has no reason to care about. */
function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Builds the revert commit message: a Conventional Commit title naming the count, and a body
 * listing every reverted id with its finding categories and a real, specific one-line reason —
 * never a generic "per review" (AGENTS.md's own house style for this), and never a bead ID (AGENTS.md
 * "Commits": the bead ID goes in the PR body, not commit messages — this commit is pushed straight
 * to the PR branch, not squashed away, so a bead ID here would actually land on `main` verbatim).
 * A similar spirit to PR #326's own hand-written revert commits (also a Conventional Commit naming
 * the count, also a body naming each failure class), but deliberately not claimed to be identical
 * to them.
 */
export function buildRevertCommitMessage(items: readonly RevertPlanItem[]): string {
  const n = items.length;
  const title = `revert(data): drop ${n} indefensible promotion${n === 1 ? '' : 's'} from the riksdag-incremental run`;
  const body = items
    .map((item) => `- ${item.id} [${item.categories.join(', ')}]: ${oneLine(item.reason)}`)
    .join('\n');
  return [
    title,
    '',
    body,
    '',
    "Restored to the base ref's content per AGENTS.md: revert a promotion that cannot be defended " +
      'rather than polish it.',
  ].join('\n');
}

/** Parses a path's content at `ref` as a JSON array of strings, defaulting to `[]` when the path
 * does not exist at that ref or does not parse as such an array. */
function stringArrayAt(root: string, ref: string, path: string): string[] {
  let text: string;
  try {
    text = gitAt(root, 'show', `${ref}:${path}`);
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) && parsed.every((x) => typeof x === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Drops every reverted id from the working tree's `reasoning-pending.json` UNLESS it was already
 * pending on `baseRef` (design: a reverted file is back to base content, so it must not be queued
 * for write-reasoning unless it already was). Returns whether the file changed; writes it back
 * (via `writeJsonAtomic`, same as `tools/write-reasoning.ts`'s own `--skipped-out`) only when it did.
 * No-op (returns `false`) when the file does not exist on disk or does not parse as a string array —
 * that case is `./checks.ts`'s `checkReasoningPending`'s job to flag, not this function's to fix.
 */
export function fixUpReasoningPending(
  root: string,
  baseRef: string,
  term: string,
  revertedIds: readonly string[],
  /** Epic hemsida-rbfg, design: "re-grounded: drop the id, its reasoning is fresh model text" — an
   * accepted retry's candidate already carries freshly-written reasoning (`./retry-candidate.ts`'s
   * `buildCandidate`, through `write-reasoning`'s own validator), so it is dropped unconditionally,
   * unlike a plain revert (which only drops an id absent from `baseRef`). Default `[]`: every
   * existing caller (`revertFiles`) is unaffected. */
  regroundedIds: readonly string[] = [],
): boolean {
  const pendingPath = `src/data/${term}/reasoning-pending.json`;
  let head: unknown;
  try {
    head = JSON.parse(readFileSync(join(root, pendingPath), 'utf8'));
  } catch {
    return false;
  }
  if (!Array.isArray(head) || !head.every((x) => typeof x === 'string')) return false;

  const baseIds = new Set(stringArrayAt(root, baseRef, pendingPath));
  const revertedSet = new Set(revertedIds);
  const regroundedSet = new Set(regroundedIds);
  const next = head.filter(
    (id: string) => !(revertedSet.has(id) && !baseIds.has(id)) && !regroundedSet.has(id),
  );
  if (next.length === head.length) return false;
  writeJsonAtomic(join(root, pendingPath), next);
  return true;
}

/**
 * Restores every `items` path to `baseRef`'s content (whole-file, byte-identical — asserted with
 * `git diff`), fixes up `reasoning-pending.json` if needed, commits with
 * `buildRevertCommitMessage`, re-runs `assertStagingGuard` on exactly what got staged, and (unless
 * `push: false`) pushes. Throws before any `git add`/`commit` if a restored file is not actually
 * byte-identical to `baseRef`, or if the staging guard rejects what would be committed — this
 * function NEVER stages or commits a path outside `items` plus (conditionally)
 * `reasoning-pending.json`.
 */
/** Whether `path` exists at `ref` (`git cat-file -e <ref>:<path>`) — used instead of a blind
 * try/catch around `git checkout` so "this path doesn't exist at `ref`" is decided by one targeted
 * check rather than inferred from whichever error `git checkout` happened to throw. NOTE this is
 * not itself a full distinction from every other kind of git failure: `cat-file -e` can also fail
 * on a bad `ref` or a corrupt object, the same as `checkout` would — in BOTH cases this just
 * returns `false` and the code below falls through to `git rm -f`, which then throws its own error
 * if `path` genuinely isn't there to remove either. The byte-identity `git diff` check right after
 * this loop is the actual backstop: it catches a wrong result here (e.g. a bad `baseRef` silently
 * treated as "existed, nothing to restore") regardless of which branch this function took. */
export function existsAtRef(root: string, ref: string, path: string): boolean {
  try {
    gitAt(root, 'cat-file', '-e', `${ref}:${path}`);
    return true;
  } catch {
    return false;
  }
}

/** Parses `path`'s content at `ref` as a `PromiseRecord`, or `undefined` when it does not exist or
 * does not parse (e.g. a NEW promise file this call is about to `git rm`, which never had a base). */
export function promiseAtRef(root: string, ref: string, path: string): PromiseRecord | undefined {
  if (!existsAtRef(root, ref, path)) return undefined;
  try {
    return promiseSchema.parse(JSON.parse(gitAt(root, 'show', `${ref}:${path}`)));
  } catch {
    return undefined;
  }
}

/** Same, but from the working tree (the file's current, pre-revert content on disk). Exported for
 * `./apply.ts`'s retry integration, which needs each retry-eligible item's base/head
 * `PromiseRecord` before any revert/write touches the working tree this round. */
export function promiseOnDisk(root: string, path: string): PromiseRecord | undefined {
  try {
    return promiseSchema.parse(JSON.parse(readFileSync(join(root, path), 'utf8')));
  } catch {
    return undefined;
  }
}

/** A `bet`'s live decided status read directly from its own cached XML
 * (`tools/out/riksdag-text/<dokId>.xml` under `root`) — the SAME cache
 * `tools/apply-links.ts`/the review step itself already reads via `isBetDecided`. Returns
 * `undefined` (UNKNOWN, never `false`) for anything but a `bet`, or when that XML is missing —
 * hemsida-bss6.9 review round 1: a missing cache must never be read as "confirmed not decided". */
export function cachedBetDecidedStatus(
  root: string,
  kind: string,
  dokId: string,
): boolean | undefined {
  if (kind !== 'bet') return undefined;
  try {
    return isBetDecided(readFileSync(join(root, 'tools/out/riksdag-text', `${dokId}.xml`), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Every NEW riksdag evidence entry on `head` not present (by `dok_id`) on `base` — the
 * `(promiseId, dok_id)` pairs this revert rejects (hemsida-bss6.9 AC1). `decidedStatusOf(dokId,
 * kind)` supplies each pair's `decided_at_rejection`, when known (see `cachedBetDecidedStatus` for
 * `revertFiles`'s own default). */
export function rejectedPairsFromDiff(
  base: PromiseRecord | undefined,
  head: PromiseRecord | undefined,
  decidedStatusOf: (dokId: string, kind: string) => boolean | undefined,
): RejectedPair[] {
  if (!head) return [];
  const baseDokIds = new Set((base?.evidence ?? []).filter(isRiksdagEvidence).map((e) => e.dok_id));
  return head.evidence
    .filter(isRiksdagEvidence)
    .filter((e) => !baseDokIds.has(e.dok_id))
    .map((e) => ({
      dok_id: e.dok_id,
      designation: e.designation,
      decided_at_rejection: decidedStatusOf(e.dok_id, e.kind),
    }));
}

export function revertFiles(opts: RevertOptions): RevertResult {
  if (opts.items.length === 0) {
    throw new Error('revertFiles: items must be non-empty — nothing to revert');
  }
  // Refuse to run with anything already staged: the commit this function makes must contain
  // EXACTLY the revert plan's own paths plus (conditionally) `reasoning-pending.json`, and `git
  // add -- <stagePaths>` below cannot un-stage something a caller (or a stray leftover from an
  // earlier failed run) already staged before this ran.
  const preExistingStaged = parseNameList(gitAt(opts.root, 'diff', '--cached', '--name-only'));
  if (preExistingStaged.length > 0) {
    throw new Error(
      `revertFiles: refusing to run with ${preExistingStaged.length} already-staged path(s): ` +
        `${preExistingStaged.join(', ')} — commit or unstage them first`,
    );
  }

  const runFmt = opts.runFmt ?? true;
  const paths = [...new Set(opts.items.map((item) => item.path))];
  const restoredPaths: string[] = [];

  // Capture each item's pre-revert (head) and base content BEFORE any `git checkout`/`rm` below
  // overwrites the working tree, so the verdict-history entries built further down can diff the
  // two (hemsida-bss6.9 AC1): which (promise, dok_id) pairs this revert rejects.
  const headByPath = new Map(paths.map((path) => [path, promiseOnDisk(opts.root, path)]));
  const baseByPath = new Map(
    paths.map((path) => [path, promiseAtRef(opts.root, opts.baseRef, path)]),
  );

  for (const path of paths) {
    if (existsAtRef(opts.root, opts.baseRef, path)) {
      gitAt(opts.root, 'checkout', opts.baseRef, '--', path);
      restoredPaths.push(path);
    } else {
      // `baseRef` never had this path: the pipeline only ever edits existing promise files, so a
      // file reaching this plan with no base content is itself always a preflight hard finding
      // ("NEW promise file") — restoring it to "base content" means removing it entirely, not
      // leaving a stray file no base ref ever had. `git rm -f` already stages the removal, so this
      // path is deliberately left out of `restoredPaths` (a later `git add` on an already-removed
      // path fails with "pathspec did not match").
      gitAt(opts.root, 'rm', '-f', '--', path);
    }
    const diff = gitAt(opts.root, 'diff', opts.baseRef, '--', path);
    if (diff !== '') {
      throw new Error(
        `revertFiles: ${path} is not byte-identical to ${opts.baseRef} after being restored`,
      );
    }
  }

  const pendingPath = `src/data/${opts.term}/reasoning-pending.json`;
  const pendingChanged = fixUpReasoningPending(
    opts.root,
    opts.baseRef,
    opts.term,
    opts.items.map((item) => item.id),
  );
  // Verdict history (hemsida-bss6.9 AC1): one entry per reverted item, recording the promise id,
  // every (promise, dok_id) pair the revert rejects, the reason/categories already in the revert
  // plan, the PR number (when known) and today's date. Always appended, even when `rejectedPairs`
  // is empty (a revert can be about the verdict/reasoning alone, with no new evidence pair to
  // reject) — AC1 only requires recording WHAT was rejected, which can legitimately be "nothing
  // beyond the verdict transition itself".
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const decidedStatusOf = (dokId: string, kind: string): boolean | undefined =>
    opts.decidedByDokId?.get(dokId) ?? cachedBetDecidedStatus(opts.root, kind, dokId);
  const historyEntries: VerdictHistoryEntry[] = opts.items.map((item) => {
    const head = headByPath.get(item.path);
    const base = baseByPath.get(item.path);
    return buildReviewerRevertEntry({
      id: item.id,
      date: today,
      fromVerdict: head?.verdict.value,
      toVerdict: base?.verdict.value,
      rejectedPairs: rejectedPairsFromDiff(base, head, decidedStatusOf),
      reason: item.reason,
      categories: item.categories,
      prNumber: opts.prNumber,
    });
  });
  appendVerdictHistoryEntries(opts.root, opts.term, historyEntries);
  const historyPath = verdictHistoryRelPath(opts.term);

  if (pendingChanged && runFmt) {
    execFileSync('pnpm', ['fmt', '--', pendingPath], { cwd: opts.root, stdio: 'inherit' });
  }
  if (runFmt) {
    execFileSync('pnpm', ['fmt', '--', historyPath], { cwd: opts.root, stdio: 'inherit' });
  }

  const stagePaths = [...restoredPaths, ...(pendingChanged ? [pendingPath] : []), historyPath];
  if (stagePaths.length > 0) gitAt(opts.root, 'add', '--', ...stagePaths);
  const stagedPaths = parseNameList(gitAt(opts.root, 'diff', '--cached', '--name-only'));
  // Re-run the SAME allow-list the pipeline itself enforces before its own commit (design D-7: "the
  // diff contains a path outside the pipeline allow-list" is an escalation condition in its own
  // right) — on exactly what is staged, never on `items`'s own paths, so a bug in this function
  // that staged something extra is caught here rather than silently committed.
  assertStagingGuard(stagedPaths);

  const message = buildRevertCommitMessage(opts.items);
  gitAt(opts.root, 'commit', '-m', message);
  const commitSha = gitAt(opts.root, 'rev-parse', 'HEAD');

  let pushed = false;
  if (opts.push !== false) {
    const branch = opts.branch ?? gitAt(opts.root, 'rev-parse', '--abbrev-ref', 'HEAD');
    gitAt(opts.root, 'push', opts.remote ?? 'origin', branch);
    pushed = true;
  }

  return { commitSha, committedPaths: stagedPaths, message, pushed };
}

// ---- Re-grounding commit (epic hemsida-rbfg, design R-4/R-6c): one commit that writes every ------
// accepted candidate AND reverts every other flagged file. --------------------------------------

/** One accepted re-grounding candidate (`./retry.ts`'s `AcceptedRetryResult`, plus the `head`
 * `PromiseRecord` `./apply.ts` already has on hand from its own `preparedById`) ready to be written
 * and committed by `applyReviewChanges`. Deliberately not `./retry.ts`'s own `AcceptedRetryResult`
 * type directly: this module only needs a subset of it, and never needs to know about
 * `FileReviewResult`/`spend_usd`, which belong to the outcome JSON (`./apply.ts`'s job), not to this
 * commit. */
export interface AcceptedRetryForCommit {
  id: string;
  path: string;
  attempt: number;
  record: PromiseRecord;
  /** The pipeline's own proposal for this promise (what the first-pass review flagged) — needed for
   * `head_verdict` on the `reviewer_retry` history entry and to resolve each dropped document's
   * `kind` for `decidedStatusOf` (a `DroppedCandidateDocument` itself carries no `kind`). */
  head: PromiseRecord;
  dropped: readonly DroppedCandidateDocument[];
  originalFindings: readonly Finding[];
}

/** Collapses `regrounded`'s `dropped` list to the designations the commit body names (design R-6c:
 * "dropped <designations>"), `'nothing'` when a candidate dropped no document at all (every attempt
 * is allowed to keep every candidate document — design R-2i never requires a drop). */
function droppedDesignations(dropped: readonly DroppedCandidateDocument[]): string {
  return dropped.length > 0 ? dropped.map((d) => d.designation).join(', ') : 'nothing';
}

/**
 * Builds the re-grounding commit message (design R-6c): today's plain-revert title/body
 * (`buildRevertCommitMessage`) when `regrounded` is empty — so a mode that never accepts a
 * candidate (`--retry-mode shadow`, or `on` with every attempt exhausted) produces a BYTE-IDENTICAL
 * message to a plain revert of the same `reverts` — otherwise a title naming both counts, with one
 * extra body line per re-grounded id ahead of the familiar per-reverted-id lines.
 */
export function buildReviewChangesCommitMessage(
  reverts: readonly RevertPlanItem[],
  regrounded: readonly AcceptedRetryForCommit[],
): string {
  if (regrounded.length === 0) return buildRevertCommitMessage(reverts);
  const n = reverts.length;
  const m = regrounded.length;
  const title =
    `fix(data): re-ground ${m} and revert ${n} promotion${n === 1 ? '' : 's'} from the ` +
    'riksdag-incremental run';
  const regroundedLines = regrounded.map((r) => {
    const categories = [...new Set(r.originalFindings.map((f) => f.category))].join(', ');
    return (
      `- ${r.id} re-grounded (attempt ${r.attempt}) [${categories}]: dropped ` +
      droppedDesignations(r.dropped)
    );
  });
  const revertLines = reverts.map(
    (item) => `- ${item.id} [${item.categories.join(', ')}]: ${oneLine(item.reason)}`,
  );
  const body = [...regroundedLines, ...revertLines].join('\n');
  return [
    title,
    '',
    body,
    '',
    "Restored reverted files to the base ref's content per AGENTS.md: revert a promotion that " +
      'cannot be defended rather than polish it. Re-grounded files passed a fresh, bounded, blind ' +
      'independent re-review at a stricter confidence bar — not a hand edit.',
  ].join('\n');
}

export interface ApplyReviewChangesOptions {
  root: string;
  /** See `RevertOptions.baseRef`'s own doc comment — identical requirement here. */
  baseRef: string;
  term: string;
  /** Flagged files restored to `baseRef`'s content, exactly as `RevertOptions.items` (may be empty
   * when every retry-eligible file in this round was accepted — `reverts.length +
   * regrounded.length` must be at least 1). */
  reverts: readonly RevertPlanItem[];
  /** Accepted re-grounding candidates written to their own path (never byte-identical to base — the
   * whole point), in the SAME commit as `reverts` (may be empty under `--retry-mode on` when every
   * retry-eligible file still ended up reverted). */
  regrounded: readonly AcceptedRetryForCommit[];
  push?: boolean;
  remote?: string;
  branch?: string;
  runFmt?: boolean;
  prNumber?: number;
  today?: string;
  decidedByDokId?: ReadonlyMap<string, boolean>;
}

export type ApplyReviewChangesResult = RevertResult;

/**
 * Like `revertFiles`, but also writes every `regrounded` candidate to its own path and appends a
 * `reviewer_retry` history entry for each (design R-6a) alongside the usual `reviewer_revert`
 * entries for `reverts` (design R-6b) — ALL of it in one commit (design R-4: "then ONE commit writes
 * the accepted candidates and reverts every other flagged file"). `reverts` may be empty (every
 * retry-eligible file accepted); `regrounded` may be empty (every retry-eligible file still
 * reverted, which makes this byte-identical in effect to `revertFiles(reverts)`, see
 * `buildReviewChangesCommitMessage`). Never called under `--retry-mode off`/`shadow` — those use
 * `revertFiles` directly so their own commit is untouched by this function's existence (AC1/AC3).
 */
export function applyReviewChanges(opts: ApplyReviewChangesOptions): ApplyReviewChangesResult {
  if (opts.reverts.length === 0 && opts.regrounded.length === 0) {
    throw new Error('applyReviewChanges: nothing to revert or re-ground');
  }
  const preExistingStaged = parseNameList(gitAt(opts.root, 'diff', '--cached', '--name-only'));
  if (preExistingStaged.length > 0) {
    throw new Error(
      `applyReviewChanges: refusing to run with ${preExistingStaged.length} already-staged path(s): ` +
        `${preExistingStaged.join(', ')} — commit or unstage them first`,
    );
  }

  const runFmt = opts.runFmt ?? true;
  const revertPaths = [...new Set(opts.reverts.map((item) => item.path))];
  const regroundedPaths = opts.regrounded.map((r) => r.path);
  const restoredPaths: string[] = [];

  const headByPath = new Map(revertPaths.map((path) => [path, promiseOnDisk(opts.root, path)]));
  const baseByRevertPath = new Map(
    revertPaths.map((path) => [path, promiseAtRef(opts.root, opts.baseRef, path)]),
  );

  for (const path of revertPaths) {
    if (existsAtRef(opts.root, opts.baseRef, path)) {
      gitAt(opts.root, 'checkout', opts.baseRef, '--', path);
      restoredPaths.push(path);
    } else {
      gitAt(opts.root, 'rm', '-f', '--', path);
    }
    const diff = gitAt(opts.root, 'diff', opts.baseRef, '--', path);
    if (diff !== '') {
      throw new Error(
        `applyReviewChanges: ${path} is not byte-identical to ${opts.baseRef} after being restored`,
      );
    }
  }

  // Write every accepted candidate — a candidate is, by design (R-2i), never byte-identical to its
  // own base, so there is no identity check to run here (contrast the revert loop above).
  for (const r of opts.regrounded) writeJsonAtomic(join(opts.root, r.path), r.record);

  const pendingPath = `src/data/${opts.term}/reasoning-pending.json`;
  const pendingChanged = fixUpReasoningPending(
    opts.root,
    opts.baseRef,
    opts.term,
    opts.reverts.map((item) => item.id),
    opts.regrounded.map((r) => r.id),
  );

  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const decidedStatusOf = (dokId: string, kind: string): boolean | undefined =>
    opts.decidedByDokId?.get(dokId) ?? cachedBetDecidedStatus(opts.root, kind, dokId);

  const revertEntries: VerdictHistoryEntry[] = opts.reverts.map((item) => {
    const head = headByPath.get(item.path);
    const base = baseByRevertPath.get(item.path);
    return buildReviewerRevertEntry({
      id: item.id,
      date: today,
      fromVerdict: head?.verdict.value,
      toVerdict: base?.verdict.value,
      rejectedPairs: rejectedPairsFromDiff(base, head, decidedStatusOf),
      reason: item.reason,
      categories: item.categories,
      prNumber: opts.prNumber,
      retryAttempts: item.retry_attempts,
    });
  });

  const retryEntries: VerdictHistoryEntry[] = opts.regrounded.map((r) => {
    const base = promiseAtRef(opts.root, opts.baseRef, r.path);
    const rejectedPairs: RejectedPair[] = r.dropped.map((d) => {
      const headEntry = r.head.evidence.find((e) => isRiksdagEvidence(e) && e.dok_id === d.dok_id);
      const kind = headEntry && isRiksdagEvidence(headEntry) ? headEntry.kind : '';
      return {
        dok_id: d.dok_id,
        designation: d.designation,
        decided_at_rejection: decidedStatusOf(d.dok_id, kind),
      };
    });
    return buildReviewerRetryEntry({
      id: r.id,
      date: today,
      attempt: r.attempt,
      fromVerdict: base?.verdict.value,
      toVerdict: r.record.verdict.value,
      headVerdict: r.head.verdict.value,
      rejectedPairs,
      originalFindings: r.originalFindings,
      reason:
        `re-grounded at attempt ${r.attempt} after an independent blind re-review; dropped ` +
        `${droppedDesignations(r.dropped)}`,
      categories: [...new Set(r.originalFindings.map((f) => f.category))],
      prNumber: opts.prNumber,
    });
  });

  appendVerdictHistoryEntries(opts.root, opts.term, [...retryEntries, ...revertEntries]);
  const historyPath = verdictHistoryRelPath(opts.term);

  if (pendingChanged && runFmt) {
    execFileSync('pnpm', ['fmt', '--', pendingPath], { cwd: opts.root, stdio: 'inherit' });
  }
  if (regroundedPaths.length > 0 && runFmt) {
    execFileSync('pnpm', ['fmt', '--', ...regroundedPaths], { cwd: opts.root, stdio: 'inherit' });
  }
  if (runFmt) {
    execFileSync('pnpm', ['fmt', '--', historyPath], { cwd: opts.root, stdio: 'inherit' });
  }

  const stagePaths = [
    ...restoredPaths,
    ...regroundedPaths,
    ...(pendingChanged ? [pendingPath] : []),
    historyPath,
  ];
  if (stagePaths.length > 0) gitAt(opts.root, 'add', '--', ...stagePaths);
  const stagedPaths = parseNameList(gitAt(opts.root, 'diff', '--cached', '--name-only'));
  assertStagingGuard(stagedPaths);

  const message = buildReviewChangesCommitMessage(opts.reverts, opts.regrounded);
  gitAt(opts.root, 'commit', '-m', message);
  const commitSha = gitAt(opts.root, 'rev-parse', 'HEAD');

  let pushed = false;
  if (opts.push !== false) {
    const branch = opts.branch ?? gitAt(opts.root, 'rev-parse', '--abbrev-ref', 'HEAD');
    gitAt(opts.root, 'push', opts.remote ?? 'origin', branch);
    pushed = true;
  }

  return { commitSha, committedPaths: stagedPaths, message, pushed };
}
