import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canAdvanceCompleteness,
  defaultCompletenessPath,
  loadCompleteThrough,
  shouldAdvanceCompleteness,
  writeCompleteThrough,
} from './reasoning-completeness.ts';

describe('defaultCompletenessPath', () => {
  it('is per-term, under src/data', () => {
    expect(defaultCompletenessPath('/repo', '2026-2030')).toBe(
      '/repo/src/data/2026-2030/reasoning-completeness.json',
    );
  });
});

describe('loadCompleteThrough / writeCompleteThrough', () => {
  it('treats a missing file as "never established" and throws on an invalid one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reasoning-completeness-'));
    try {
      const path = join(dir, 'reasoning-completeness.json');
      expect(loadCompleteThrough(path)).toBeUndefined();
      writeFileSync(path, JSON.stringify({ completeThrough: 'not-a-date' }));
      expect(() => loadCompleteThrough(path)).toThrow(/Invalid reasoning-completeness marker/);
      writeFileSync(path, JSON.stringify({ completeThrough: '2026-09-30', extra: 1 }));
      expect(() => loadCompleteThrough(path)).toThrow(/Invalid reasoning-completeness marker/);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('round-trips a written date', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reasoning-completeness-'));
    try {
      const path = join(dir, 'reasoning-completeness.json');
      writeCompleteThrough(path, '2026-09-30');
      expect(loadCompleteThrough(path)).toBe('2026-09-30');
      writeCompleteThrough(path, '2026-10-14');
      expect(loadCompleteThrough(path)).toBe('2026-10-14');
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe('canAdvanceCompleteness', () => {
  it('refuses to advance a marker that was never seeded', () => {
    expect(canAdvanceCompleteness(undefined, '2026-09-30')).toBe(false);
  });

  it('refuses to advance a marker that has already fallen behind the watermark it started from', () => {
    // The classic bootstrap-only gap (Critical finding 1): the marker is behind an earlier,
    // ingest-only watermark advance, so bridging it now would silently claim completeness over a
    // period that was never actually linked.
    expect(canAdvanceCompleteness('2026-01-01', '2026-03-01')).toBe(false);
    expect(canAdvanceCompleteness('2026-03-01', '2026-01-01')).toBe(false);
  });

  it('allows the advance only when the marker exactly matches the watermark this run started from', () => {
    expect(canAdvanceCompleteness('2026-09-30', '2026-09-30')).toBe(true);
  });
});

describe('shouldAdvanceCompleteness', () => {
  // Minor finding, code review round 2: the end-to-end `--fake` CLI test for "a held-back run leaves
  // the marker untouched" cannot tell a correct implementation from a broken one, because the
  // watermark never advances under `--fake` either way. This is the real test of the `watermarkAdvanced
  // &&` gate at tools/riksdag-incremental.ts:875, exercised directly instead of through the CLI.
  it('refuses to advance when the watermark did not actually advance, even with a caught-up marker', () => {
    expect(shouldAdvanceCompleteness(false, '2026-09-30', '2026-09-30')).toBe(false);
  });

  it('advances only when the watermark advanced AND the marker was caught up with where this run started', () => {
    expect(shouldAdvanceCompleteness(true, '2026-09-30', '2026-09-30')).toBe(true);
    expect(shouldAdvanceCompleteness(true, undefined, '2026-09-30')).toBe(false);
    expect(shouldAdvanceCompleteness(true, '2026-01-01', '2026-09-30')).toBe(false);
  });
});
