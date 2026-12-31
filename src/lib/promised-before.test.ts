import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERDICT_LABELS, type PromiseRecord, type VERDICTS } from '@/schema/promise';
import { electionYear, promisedBefore, promisedBeforeText } from '@/lib/promised-before';
import accepted from '@/data/promised-before.json';
import cardTexts from '@/data/promised-before-analysis.json';
import { pairs } from '@/data/promise-threads.json';
import { checks } from '../../tools/promised-before-checks.json';
import exclusions from '../../tools/promised-before-exclusions.json';

type Value = (typeof VERDICTS)[number];

const promise = (id: string, year: number, value: Value): PromiseRecord =>
  ({ id, term: `${year}-${year + 4}`, verdict: { value } }) as PromiseRecord;

const byId = (...promises: PromiseRecord[]) => new Map(promises.map((p) => [p.id, p]));

describe('promisedBefore', () => {
  const later = promise('c', 2026, 'unassessed');
  const a = promise('a', 2018, 'fulfilled');
  const b = promise('b', 2022, 'broken');
  const list = { c: ['b', 'a'] };

  it('cites the listed promises whatever their verdicts, oldest first', () => {
    expect(promisedBefore(later, list, byId(a, b, later))).toEqual([a, b]);
  });

  it('gives no card for a promise that is not listed', () => {
    expect(promisedBefore(a, list, byId(a, b, later))).toEqual([]);
  });
});

describe('promisedBeforeText', () => {
  it('names one election and its verdict', () => {
    expect(promisedBeforeText('X', [promise('a', 2018, 'expired')], VERDICT_LABELS)).toEqual({
      lead: 'X lovade samma sak inför valet 2018.',
      outcome: `Det löftet har bedömningen ”${VERDICT_LABELS.expired}”.`,
    });
  });

  it('names both elections', () => {
    const cited = [promise('a', 2018, 'expired'), promise('b', 2022, 'expired')];
    expect(promisedBeforeText('X', cited, VERDICT_LABELS)).toEqual({
      lead: 'X lovade samma sak inför valen 2018 och 2022.',
      outcome: `Båda löftena har bedömningen ”${VERDICT_LABELS.expired}”.`,
    });
  });

  it.each(['fulfilled', 'partially_fulfilled', 'in_progress'] as const)(
    'states a %s verdict',
    (value) => {
      expect(promisedBeforeText('X', [promise('a', 2018, value)], VERDICT_LABELS).outcome).toBe(
        `Det löftet har bedömningen ”${VERDICT_LABELS[value]}”.`,
      );
    },
  );

  it('leaves the verdict sentence out when the cited promise is unassessed', () => {
    const cited = [promise('a', 2018, 'unassessed')];
    expect(promisedBeforeText('X', cited, VERDICT_LABELS).outcome).toBe('');
  });

  it('leaves the verdict sentence out when the verdicts differ', () => {
    const cited = [promise('a', 2018, 'expired'), promise('b', 2022, 'broken')];
    expect(promisedBeforeText('X', cited, VERDICT_LABELS).outcome).toBe('');
  });
});

describe('src/data/promised-before.json', () => {
  const pairKey = (p: { earlier: string; later: string }) => `${p.earlier} ${p.later}`;

  const data = new URL('../data/', import.meta.url);
  const all = new Map<string, PromiseRecord>();
  for (const term of readdirSync(data).filter((d) => /^\d{4}-\d{4}$/.test(d))) {
    const dir = new URL(`${term}/promises/`, data);
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const record = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as PromiseRecord;
      all.set(record.id, record);
    }
  }

  it.each(Object.entries(accepted))('%s cites earlier promises of the same party', (id, cited) => {
    const later = all.get(id);
    expect(later).toBeDefined();
    expect(cited.length).toBeGreaterThan(0);
    for (const earlierId of cited) {
      const earlier = all.get(earlierId);
      expect(earlier?.parties).toEqual(later?.parties);
      expect(electionYear(earlier!)).toBeLessThan(electionYear(later!));
    }
  });

  it('lists only pairs that are `same`, passed the second check and are not excluded', () => {
    const same = new Set(pairs.filter((p) => p.relation === 'same').map(pairKey));
    const passed = new Set(checks.filter((c) => c.same).map(pairKey));
    const listed = Object.entries(accepted).flatMap(([later, earlier]) =>
      earlier.map((id) => pairKey({ earlier: id, later })),
    );
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.filter((k) => !same.has(k) || !passed.has(k) || k in exclusions)).toEqual([]);
  });
});

describe('promised-before-analysis.json', () => {
  it('has a headline and a text only for pages that have a card', () => {
    for (const [id, card] of Object.entries(cardTexts)) {
      expect(Object.keys(accepted), id).toContain(id);
      expect(card.headline.length, id).toBeGreaterThan(0);
      expect(card.text.length, id).toBeGreaterThan(0);
    }
  });
});
