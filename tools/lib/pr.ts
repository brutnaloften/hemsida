/**
 * Git helpers for tools that produce a PR from their output, plus `openPrPerChange`, a helper for
 * the narrower case where each change really does need its own branch, commit and PR so reviewers
 * can merge or reject them independently.
 *
 * This is not the project's default PR shape. Per AGENTS.md ("Data changes") and how
 * `tools/riksdag-incremental.ts` works, a tool run normally produces one PR per run/batch — e.g. a
 * whole scoring or linking pass, with every promise it touched listed in the PR body — reviewed by
 * `code-reviewer` rounds until approved, not one PR per individual promise or verdict change.
 * `openPrPerChange` is still useful when a change is genuinely independent of the others (e.g. one
 * change per source document), but most new tooling should build a single commit/PR for the whole
 * run instead of looping this helper over promises.
 */

import { execFileSync } from 'node:child_process';

const REPO_ROOT = new URL('../../', import.meta.url).pathname;

/** Like `git`, but against an explicit `cwd` instead of this repo's own root (hemsida-4np.21.8: a
 * pipeline that can be pointed at a scratch root for testing needs its git calls to follow it). */
export function gitAt(cwd: string, ...args: string[]): string {
  // Use execFileSync with an array — no shell, so arbitrary content in
  // args (commit messages, file paths) cannot be interpreted as shell
  // syntax. Don't switch to execSync with string interpolation.
  // HUSKY=0 (husky's documented CI opt-out) skips .husky/* hooks: a `checkout` here can otherwise
  // fire post-checkout, which shells out to the `bd` binary -- not installed in the CI runner that
  // runs this pipeline, so the hook (and then this git call) would fail there.
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, HUSKY: '0' },
  }).trim();
}

export function git(...args: string[]): string {
  return gitAt(REPO_ROOT, ...args);
}

/**
 * Split multi-line `git` output (e.g. `diff --name-only`, `ls-files`) into clean paths. Each line
 * is trimmed on its own, never the whole blob — unlike the `git()` helper above, which trims only
 * the start/end of the full output and can silently eat the first character of a `git status
 * --porcelain` line that happens to start with a space (the "unstaged" column). Callers that need
 * one run's worth of changed paths should prefer `changedPaths` over parsing `--porcelain` by hand
 * (hemsida-4np.21.8 found this the hard way in an earlier, unmerged draft of this file).
 */
export function parseNameList(output: string): string[] {
  return output
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/**
 * Paths under `paths` that differ from HEAD, tracked or not: tracked changes — staged or not —
 * (`git diff --name-only HEAD`, not a plain `git diff --name-only`, which only compares the working
 * tree to the index and so misses anything already staged) plus new untracked files (`git ls-files
 * --others`). Nothing here is staged by this call itself. Empty `paths` returns `[]` without
 * shelling out (an unscoped `git diff` would report the whole repo).
 */
export function changedPathsAt(cwd: string, paths: string[]): string[] {
  if (paths.length === 0) return [];
  const modified = parseNameList(gitAt(cwd, 'diff', '--name-only', 'HEAD', '--', ...paths));
  const untracked = parseNameList(
    gitAt(cwd, 'ls-files', '--others', '--exclude-standard', '--', ...paths),
  );
  return [...new Set([...modified, ...untracked])].sort();
}

export function changedPaths(paths: string[]): string[] {
  return changedPathsAt(REPO_ROOT, paths);
}

export interface PrSpec<C> {
  /** Branch name for this change; should be unique per run. */
  branch: (change: C) => string;
  /** Write the change to disk and return the paths to commit. */
  apply: (change: C) => string[];
  title: (change: C) => string;
  body: (change: C) => string;
}

export interface PrOptions {
  /** Write files for every change, skip all git/gh operations. */
  dryRun?: boolean;
  /** Abort before doing anything if there are more changes than this. */
  maxChanges?: number;
}

export interface PrSummary {
  succeeded: number;
  failed: number;
}

/**
 * Open one PR per change in `changes`. Use this only when each change is independently
 * mergeable/rejectable (see the module doc comment above) — most tools should instead stage one
 * commit for the whole run and open a single PR for it.
 */
export function openPrPerChange<C>(
  changes: C[],
  spec: PrSpec<C>,
  { dryRun = false, maxChanges = 100 }: PrOptions = {},
): PrSummary {
  if (changes.length > maxChanges) {
    throw new Error(
      `${changes.length} changes exceeds limit of ${maxChanges}. ` +
        'Review manually or raise maxChanges.',
    );
  }

  if (dryRun) {
    for (const change of changes) spec.apply(change);
    console.error(`DRY RUN: wrote files for ${changes.length} changes, skipping git operations`);
    return { succeeded: 0, failed: 0 };
  }

  const baseBranch = git('rev-parse', '--abbrev-ref', 'HEAD');
  const baseSha = git('rev-parse', 'HEAD');

  let succeeded = 0;
  let failed = 0;

  for (const [i, change] of changes.entries()) {
    const branch = spec.branch(change);
    try {
      // Start each PR from a clean baseSha — discards any working-tree
      // state from a previous iteration's failure mid-way through.
      git('reset', '--hard', baseSha);
      git('checkout', '-B', branch);
      const paths = spec.apply(change);
      git('add', '--', ...paths);
      git('commit', '-m', spec.title(change));
      git('push', '-u', 'origin', branch);
      const pr = execFileSync(
        'gh',
        ['pr', 'create', '--title', spec.title(change), '--body', spec.body(change)],
        { cwd: REPO_ROOT, encoding: 'utf-8' },
      ).trim();
      console.error(`PR ${i + 1}/${changes.length}: ${pr}`);
      succeeded++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Failed PR for ${branch}: ${msg}`);
      failed++;
    }
  }

  // Restore whatever branch we started on so the caller is left in a tidy state.
  try {
    git('reset', '--hard', baseSha);
    git('checkout', baseBranch);
  } catch {
    // Best-effort cleanup — don't mask the real result.
  }

  console.error(`Summary: ${succeeded} PRs created, ${failed} failed`);
  return { succeeded, failed };
}
