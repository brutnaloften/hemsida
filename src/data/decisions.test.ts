import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decisionId, termOfRm } from '../../tools/lib/decisions.ts';
import { decisionSchema, type Decision } from '../schema/decision.ts';

/** Terms with committed decision files (2018-2022 is hemsida-5l60.22). */
const TERMS = ['2022-2026', '2026-2030'];
const CLOSED_RM = /\b(2022\/23|2023\/24|2024\/25|2025\/26):/;

const jsonFiles = (dir: string): [string, unknown][] => {
  const path = fileURLToPath(new URL(dir, import.meta.url));
  if (!existsSync(path)) return [];
  return readdirSync(path)
    .filter((f) => f.endsWith('.json'))
    .map((f) => [f.slice(0, -5), JSON.parse(readFileSync(`${path}/${f}`, 'utf8'))]);
};

const decisions = TERMS.flatMap((term) =>
  jsonFiles(`./${term}/decisions`).map(([name, data]) => ({ term, name, data })),
);

describe('decision files', () => {
  it('are valid and filed under their id and term', () => {
    expect(decisions.length).toBeGreaterThan(1400);
    const bad = decisions.flatMap(({ term, name, data }) => {
      const parsed = decisionSchema.safeParse(data);
      if (!parsed.success) return [`${term}/${name}: ${parsed.error.message}`];
      const d: Decision = parsed.data;
      return d.id === name &&
        d.id === decisionId(d.rm, d.beteckning) &&
        d.term === term &&
        termOfRm(d.rm) === term
        ? []
        : [`${term}/${name}: id or term does not match`];
    });
    expect(bad).toEqual([]);
  });

  it('have unique dok_id', () => {
    const ids = decisions.map(({ data }) => (data as Decision).dok_id);
    expect(ids.length).toBe(new Set(ids).size);
  });

  // The threshold holds for the closed riksmöten only: new evidence on a betänkande of the running
  // one would otherwise fail data PRs until the weekly pipeline writes its file (hemsida-5l60.6).
  it('cover at least 95 percent of the betänkanden cited as evidence', () => {
    const covered = new Set(decisions.map(({ data }) => (data as Decision).dok_id));
    type Evidence = { kind: string; dok_id?: string; designation?: string };
    const cited = new Map(
      TERMS.flatMap((term) =>
        jsonFiles(`./${term}/promises`).flatMap(([, data]) =>
          ((data as { evidence?: Evidence[] }).evidence ?? [])
            .filter((e) => e.kind === 'bet')
            .map((e) => [e.dok_id!, e.designation!] as const),
        ),
      ),
    );
    const missing = [...cited.keys()].filter((id) => !covered.has(id)).sort();
    console.log(
      `bet evidence without a decision file: ${missing.length} of ${cited.size}`,
      missing,
    );
    const closed = [...cited].filter(([, designation]) => CLOSED_RM.test(designation));
    expect(closed.length).toBeGreaterThan(0);
    const unresolved = closed.filter(([id]) => !covered.has(id));
    expect(unresolved.length / closed.length).toBeLessThanOrEqual(0.05);
  });
});
