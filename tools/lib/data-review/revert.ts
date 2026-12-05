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
import { assertStagingGuard } from '../riksdag-incremental.ts';
import type { RevertPlanItem } from './policy.ts';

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
  const next = head.filter((id: string) => !(revertedSet.has(id) && !baseIds.has(id)));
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
function existsAtRef(root: string, ref: string, path: string): boolean {
  try {
    gitAt(root, 'cat-file', '-e', `${ref}:${path}`);
    return true;
  } catch {
    return false;
  }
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
  if (pendingChanged && runFmt) {
    execFileSync('pnpm', ['fmt', '--', pendingPath], { cwd: opts.root, stdio: 'inherit' });
  }

  const stagePaths = pendingChanged ? [...restoredPaths, pendingPath] : restoredPaths;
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
