import { describe, expect, it } from 'vitest';
import { changedPaths, parseNameList } from './pr.ts';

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
