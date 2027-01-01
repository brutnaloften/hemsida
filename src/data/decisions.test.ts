import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadDecisionData } from '../../tools/lib/decision-texts/data.ts';
import { decisionId, termOfRm } from '../../tools/lib/decisions.ts';
import { loadChecked } from '../../tools/lib/reverse-check.ts';
import { decisionSchema, type Decision } from '../schema/decision.ts';

/** Terms with committed decision files (2018-2022 is hemsida-5l60.22). */
const TERMS = ['2022-2026', '2026-2030'];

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

  // A riksmöte is closed once a later one has decisions. The running one may cite a betänkande
  // whose file the weekly pipeline has not written yet, so it is only reported.
  it('cover every betänkande of a closed riksmöte cited as evidence', () => {
    const latestRm = decisions
      .map(({ data }) => (data as Decision).rm)
      .sort()
      .at(-1)!;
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
    const closed = [...cited].filter(
      ([, designation]) => (/(\d{4}\/\d{2}):/.exec(designation)?.[1] ?? '') < latestRm,
    );
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.filter(([id]) => !covered.has(id))).toEqual([]);
  });
});

describe('decisions checked for a missing promise link', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));

  it('exist in their term and have no linked promise', () => {
    const { decisions: all, linked } = loadDecisionData(root);
    const bad = TERMS.flatMap((term) =>
      loadChecked(root, term).flatMap(({ id }) => {
        if (!all.some((d) => d.id === id && d.term === term)) return [`${term}/${id}: no decision`];
        // Fix: node --experimental-strip-types tools/reverse-check.ts --prune
        return linked.has(id) ? [`${term}/${id}: has a linked promise, prune the record`] : [];
      }),
    );
    expect(bad).toEqual([]);
  });
});

describe('chamber votes', () => {
  // 2018-2022 has no other decision files yet.
  const votes = ['2018-2022', ...TERMS]
    .flatMap((term) => jsonFiles(`./${term}/decisions`))
    .filter(([, data]) => (data as Decision).chamber_vote);

  it('are valid, so each outcome follows from the 175 rule', () => {
    expect(votes.length).toBeGreaterThanOrEqual(16);
    for (const [name, data] of votes) {
      expect(decisionSchema.safeParse(data).error?.message, name).toBeUndefined();
    }
  });
});
