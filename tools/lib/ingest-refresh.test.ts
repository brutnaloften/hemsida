import { describe, expect, it } from 'vitest';
import { diffKeyedArray, diffRecord, newYears } from './ingest-refresh.ts';

describe('newYears', () => {
  it('returns years present in new but not old', () => {
    expect(newYears([2022, 2023], [2022, 2023, 2024])).toEqual([2024]);
  });

  it('is empty when nothing new', () => {
    expect(newYears([2022, 2023], [2022, 2023])).toEqual([]);
  });

  it('treats a missing old list as all new', () => {
    expect(newYears(undefined, [2022, 2023])).toEqual([2022, 2023]);
  });
});

describe('diffRecord', () => {
  it('finds added, removed and changed keys', () => {
    const diff = diffRecord({ '2022': 1, '2023': 2 }, { '2023': 3, '2024': 4 });
    expect(diff.added).toEqual(['2024']);
    expect(diff.removed).toEqual(['2022']);
    expect(diff.changed).toEqual(['2023']);
  });

  it('is empty for identical records', () => {
    const diff = diffRecord({ '2022': 1 }, { '2022': 1 });
    expect(diff).toEqual({ added: [], removed: [], changed: [] });
  });
});

describe('diffKeyedArray', () => {
  it('matches entries by key field regardless of order', () => {
    const old = [
      { kod: 'a', belopp: 1 },
      { kod: 'b', belopp: 2 },
    ];
    const now = [
      { kod: 'b', belopp: 20 },
      { kod: 'c', belopp: 3 },
    ];
    const diff = diffKeyedArray(old, now, 'kod');
    expect(diff.added).toEqual(['c']);
    expect(diff.removed).toEqual(['a']);
    expect(diff.changed).toEqual(['b']);
    expect(diff.shapeChanged).toBe(false);
  });

  it('flags a shape change when the first entry gains/loses a field', () => {
    const old = [{ kod: 'a', belopp: 1 }];
    const now = [{ kod: 'a', belopp: 1, extra: true }];
    expect(diffKeyedArray(old, now, 'kod').shapeChanged).toBe(true);
  });

  it('handles empty/undefined arrays without throwing', () => {
    expect(diffKeyedArray(undefined, undefined, 'kod')).toEqual({
      added: [],
      removed: [],
      changed: [],
      shapeChanged: false,
    });
  });
});
