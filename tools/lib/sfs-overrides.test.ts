import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SfsOverride } from './apply-links.ts';

const root = new URL('../../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

interface PromiseFile {
  id: string;
  evidence: { kind?: string; dok_id?: string; note?: string | null; date?: string }[];
}

const promises = readdirSync(new URL('src/data/', root))
  .filter((dir) => /^\d{4}-\d{4}$/.test(dir))
  .flatMap((term) =>
    readdirSync(new URL(`src/data/${term}/promises/`, root))
      .filter((file) => file.endsWith('.json'))
      .map((file): PromiseFile => readJson(`src/data/${term}/promises/${file}`)),
  );

describe('tools/sfs-overrides.json', () => {
  // `apply-links --refresh-sfs-notes` replaces a committed note with the override's `missing_sv`,
  // so a hand-rewritten note has to be copied into the override too (hemsida-sd52).
  it('has the same missing_sv as the note committed on the promise', () => {
    const overrides: Record<string, SfsOverride> = readJson('tools/sfs-overrides.json');
    const byId = new Map(promises.map((p) => [p.id, p]));
    const stale = Object.entries(overrides).flatMap(([key, override]) => {
      if (override.label === 'full' || !override.missing_sv) return [];
      const [promiseId, law] = key.split('::');
      const entry = byId.get(promiseId)?.evidence.find((e) => e.kind === 'sfs' && e.dok_id === law);
      // A full entry carries no note.
      return entry?.note && entry.note !== override.missing_sv ? [key] : [];
    });
    expect(stale).toEqual([]);
  });

  // An `ikraft` override dates the promise's sfs entry (hemsida-g0xf); keep the two in step.
  it('has the same ikraft as the date of the sfs entry committed on the promise', () => {
    const overrides: Record<string, SfsOverride> = readJson('tools/sfs-overrides.json');
    const byId = new Map(promises.map((p) => [p.id, p]));
    const stale = Object.entries(overrides).flatMap(([key, override]) => {
      if (!override.ikraft) return [];
      const [promiseId, law] = key.split('::');
      const entry = byId.get(promiseId)?.evidence.find((e) => e.kind === 'sfs' && e.dok_id === law);
      return entry && entry.date !== override.ikraft ? [key] : [];
    });
    expect(stale).toEqual([]);
  });
});
