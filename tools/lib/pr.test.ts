import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { changedPaths, changedPathsAt, parseNameList } from './pr.ts';

describe('parseNameList', () => {
  it('trims each line on its own, never the whole blob', () => {
    // A leading space on the first line — as in `git status --porcelain`'s "unstaged" column —
    // must not be eaten by a trim() of the full multi-line string. This is the bug `changedPaths`
    // (via `git diff --name-only` / `git ls-files`, never `--porcelain`) exists to avoid.
    expect(parseNameList(' src/data/freshness.json\nsrc/data/other.json\n')).toEqual([
      'src/data/freshness.json',
      'src/data/other.json',
    ]);
  });

  it('drops empty lines and trailing newlines', () => {
    expect(parseNameList('a\n\nb\n')).toEqual(['a', 'b']);
  });

  it('returns [] for empty output', () => {
    expect(parseNameList('')).toEqual([]);
    expect(parseNameList('\n')).toEqual([]);
  });

  it('dedupes nothing by itself (callers that need a set still dedupe)', () => {
    expect(parseNameList('a\na\n')).toEqual(['a', 'a']);
  });
});

describe('changedPaths', () => {
  it('returns [] for an empty path list without shelling out to git', () => {
    // No repo/cwd needed: the empty-paths guard returns before any execFileSync call, so this
    // also documents that an unscoped call (which would report the whole repo) is refused.
    expect(changedPaths([])).toEqual([]);
  });
});

describe('changedPathsAt', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function initRepo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'changed-paths-at-'));
    dirs.push(dir);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: dir });
    mkdirSync(join(dir, 'a'), { recursive: true });
    writeFileSync(join(dir, 'a', 'tracked.txt'), 'one\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
    return dir;
  }

  it('sees a change already staged, not just an unstaged working-tree diff', () => {
    const dir = initRepo();
    writeFileSync(join(dir, 'a', 'tracked.txt'), 'two\n');
    execFileSync('git', ['add', '.'], { cwd: dir });
    // A plain `git diff --name-only` (working tree vs index) would see nothing here, because the
    // change is already staged — this is exactly the gap `changedPathsAt`'s `HEAD` comparison closes.
    expect(changedPathsAt(dir, ['a'])).toEqual(['a/tracked.txt']);
  });

  it('also sees new untracked files', () => {
    const dir = initRepo();
    writeFileSync(join(dir, 'a', 'new.txt'), 'new\n');
    expect(changedPathsAt(dir, ['a'])).toEqual(['a/new.txt']);
  });

  it('is scoped to the given paths only', () => {
    const dir = initRepo();
    mkdirSync(join(dir, 'b'), { recursive: true });
    writeFileSync(join(dir, 'b', 'other.txt'), 'other\n');
    expect(changedPathsAt(dir, ['a'])).toEqual([]);
  });
});
