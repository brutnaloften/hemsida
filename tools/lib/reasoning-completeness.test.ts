import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canAdvanceCompleteness,
  defaultCompletenessPath,
  loadCompleteThrough,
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
