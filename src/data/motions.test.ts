import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decisionId, termOfRm } from '../../tools/lib/decisions.ts';
import type { Decision } from '../schema/decision.ts';
import { motionSchema, type Motion } from '../schema/motion.ts';

/** Terms with committed motion files (those with decision files). */
const TERMS = ['2022-2026', '2026-2030'];

const motions = TERMS.flatMap((term) => {
  const path = fileURLToPath(new URL(`./${term}/motions`, import.meta.url));
  if (!existsSync(path)) return [];
  return readdirSync(path)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({
      term,
      name: f.slice(0, -5),
      data: JSON.parse(readFileSync(`${path}/${f}`, 'utf8')) as unknown,
    }));
});

describe('motion files', () => {
  it('are valid and filed under their id and term', () => {
    expect(motions.length).toBeGreaterThan(1900);
    const bad = motions.flatMap(({ term, name, data }) => {
      const parsed = motionSchema.safeParse(data);
      if (!parsed.success) return [`${term}/${name}: ${parsed.error.message}`];
      const m: Motion = parsed.data;
      return m.id === name &&
        m.id === decisionId(m.rm, m.number) &&
        m.term === term &&
        termOfRm(m.rm) === term
        ? []
        : [`${term}/${name}: id or term does not match`];
    });
    expect(bad).toEqual([]);
  });

  it('link to a decision that exists', () => {
    const reports = new Set(
      TERMS.flatMap((term) => {
        const path = fileURLToPath(new URL(`./${term}/decisions`, import.meta.url));
        return readdirSync(path).map((f) => {
          const d = JSON.parse(readFileSync(`${path}/${f}`, 'utf8')) as Decision;
          return `${d.rm}:${d.beteckning}`;
        });
      }),
    );
    const without = motions.flatMap(({ name, data }) =>
      (data as Motion).yrkanden.some((y) => y.report?.split(',').some((r) => reports.has(r)))
        ? []
        : [name],
    );
    expect(without).toEqual([]);
  });

  it('have unique dok_id', () => {
    const ids = motions.map(({ data }) => (data as Motion).dok_id);
    expect(ids.length).toBe(new Set(ids).size);
  });
});
