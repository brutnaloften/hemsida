import { describe, expect, it } from 'vitest';
import { computeWatermarkChange, diffKeyedArray, diffRecord, newYears } from './ingest-refresh.ts';
import type { Rule } from './freshness-check.ts';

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

describe('computeWatermarkChange', () => {
  const maxAge: Rule = { kind: 'max-age', days: 30, closeAfter: '2026-10-31' };
  const annual: Rule = { kind: 'annual', month: 7, day: 1 };

  it('skips a max-age dataset already closed before this run, even if latestPeriod moved', () => {
    // The OLD entry is already on/after closeAfter: this is not the crossing run, just an
    // ordinary re-fetch of an already-closed dataset. Stays closed forever.
    const result = computeWatermarkChange(
      { fetchedAt: '2026-11-10', latestPeriod: '2026-10-05' },
      { fetchedAt: '2026-12-10', latestPeriod: '2026-10-20' },
      maxAge,
    );
    expect(result.changed).toBe(false);
    expect(result.reason).toMatch(/permanently closed/);
    expect(result.reason).toMatch(/2026-11-10/);
  });

  it('opens a "final snapshot" PR the run that crosses closeAfter for the first time, even if latestPeriod is unchanged', () => {
    // The OLD entry was NOT yet closed, but the NEW (just-fetched) entry now is: this is the
    // one-time closing event that must produce a reviewable PR, not a silent skip.
    const result = computeWatermarkChange(
      { fetchedAt: '2026-09-30', latestPeriod: '2026-10-05' },
      { fetchedAt: '2026-11-10', latestPeriod: '2026-10-05' },
      maxAge,
    );
    expect(result.changed).toBe(true);
    expect(result.reason).toMatch(/crosses its closeAfter date/);
    expect(result.reason).toMatch(/2026-11-10/);
  });

  it('still opens a PR for a max-age dataset within its staleness window with a new latestPeriod', () => {
    const result = computeWatermarkChange(
      { fetchedAt: '2026-07-01', latestPeriod: '2026-08-01' },
      { fetchedAt: '2026-09-01', latestPeriod: '2026-08-15' },
      maxAge,
    );
    expect(result.changed).toBe(true);
    expect(result.reason).toMatch(/latestPeriod advanced 2026-08-01 -> 2026-08-15/);
  });

  it('skips a max-age dataset within its window when latestPeriod is unchanged', () => {
    const result = computeWatermarkChange(
      { fetchedAt: '2026-07-01', latestPeriod: '2026-08-01' },
      { fetchedAt: '2026-09-01', latestPeriod: '2026-08-01' },
      maxAge,
    );
    expect(result.changed).toBe(false);
    expect(result.reason).toMatch(/latestPeriod unchanged/);
  });

  it('falls back to the latestPeriod rule for a non-max-age (e.g. annual) dataset', () => {
    const result = computeWatermarkChange(
      { fetchedAt: '2025-11-24', latestPeriod: '2024' },
      { fetchedAt: '2026-11-24', latestPeriod: '2025' },
      annual,
    );
    expect(result.changed).toBe(true);
  });

  it('falls back to the latestPeriod rule when no rule is configured for the dataset', () => {
    const result = computeWatermarkChange(
      undefined,
      { fetchedAt: '2026-11-24', latestPeriod: '2025' },
      undefined,
    );
    expect(result.changed).toBe(true);
  });

  it('generalises to a hypothetical second max-age+closeAfter dataset (e.g. a future riksdag-2026-2030 rule), not just a hardcoded one', () => {
    const futureTermRule: Rule = { kind: 'max-age', days: 30, closeAfter: '2030-10-31' };
    const stillOpen = computeWatermarkChange(
      { fetchedAt: '2030-08-15', latestPeriod: '2030-09-01' },
      { fetchedAt: '2030-09-15', latestPeriod: '2030-09-10' },
      futureTermRule,
    );
    expect(stillOpen.changed).toBe(true);

    // Crossing closeAfter for the first time: opens the closing PR.
    const crossing = computeWatermarkChange(
      { fetchedAt: '2030-09-01', latestPeriod: '2030-09-10' },
      { fetchedAt: '2030-11-01', latestPeriod: '2030-09-10' },
      futureTermRule,
    );
    expect(crossing.changed).toBe(true);
    expect(crossing.reason).toMatch(/crosses its closeAfter date/);

    // Already closed before this run: stays skipped.
    const alreadyClosed = computeWatermarkChange(
      { fetchedAt: '2030-11-01', latestPeriod: '2030-09-10' },
      { fetchedAt: '2030-12-01', latestPeriod: '2030-09-10' },
      futureTermRule,
    );
    expect(alreadyClosed.changed).toBe(false);
    expect(alreadyClosed.reason).toMatch(/permanently closed/);
  });
});
