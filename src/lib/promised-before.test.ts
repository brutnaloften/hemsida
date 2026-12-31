import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERDICT_LABELS, type PromiseRecord, type VERDICTS } from '@/schema/promise';
import { electionYear, promisedBefore, promisedBeforeText } from '@/lib/promised-before';
import reviewed from '@/data/promised-before.json';
import { threads } from '@/data/promise-threads.json';

type Value = (typeof VERDICTS)[number];

const promise = (id: string, year: number, value: Value, negative = false): PromiseRecord =>
  ({ id, term: `${year}-${year + 4}`, verdict: { value }, negative }) as PromiseRecord;

const byId = (...promises: PromiseRecord[]) => new Map(promises.map((p) => [p.id, p]));

describe('promisedBefore', () => {
  const later = promise('c', 2026, 'unassessed');
  const a = promise('a', 2018, 'expired');
  const b = promise('b', 2022, 'broken');
  const list = { c: ['b', 'a'] };

  it('cites the listed promises, oldest first', () => {
    expect(promisedBefore(later, list, [], byId(a, b, later))).toEqual([a, b]);
  });

  it('gives no card for a promise that is not listed', () => {
    expect(promisedBefore(a, list, [], byId(a, b, later))).toEqual([]);
  });

  it.each(['fulfilled', 'partially_fulfilled', 'in_progress', 'unassessed'] as const)(
    'drops the whole card when a cited promise is %s',
    (value) => {
      const changed = promise('a', 2018, value);
      expect(promisedBefore(later, list, [], byId(changed, b, later))).toEqual([]);
    },
  );

  it('does not cite an expired promise not to do something', () => {
    const negative = promise('a', 2018, 'expired', true);
    expect(promisedBefore(later, list, [], byId(negative, b, later))).toEqual([]);
  });

  it('drops the card when an earlier promise in the thread was delivered', () => {
    const delivered = promise('d', 2022, 'fulfilled');
    const thread = [{ promises: [{ id: 'c' }, { id: 'd' }] }];
    expect(promisedBefore(later, list, thread, byId(a, b, later, delivered))).toEqual([]);
  });
});

describe('promisedBeforeText', () => {
  it('names one election and its verdict', () => {
    expect(promisedBeforeText('X', [promise('a', 2018, 'expired')], VERDICT_LABELS)).toEqual({
      lead: 'X lovade samma sak i valmanifestet 2018.',
      outcome: `Det löftet fick bedömningen ${VERDICT_LABELS.expired}.`,
    });
  });

  it('names both elections', () => {
    const cited = [promise('a', 2018, 'expired'), promise('b', 2022, 'expired')];
    expect(promisedBeforeText('X', cited, VERDICT_LABELS)).toEqual({
      lead: 'X lovade samma sak i valmanifesten 2018 och 2022.',
      outcome: `Båda löftena fick bedömningen ${VERDICT_LABELS.expired}.`,
    });
  });

  it('leaves the verdict sentence out when the verdicts differ', () => {
    const cited = [promise('a', 2018, 'expired'), promise('b', 2022, 'broken')];
    expect(promisedBeforeText('X', cited, VERDICT_LABELS).outcome).toBe('');
  });
});

describe('src/data/promised-before.json', () => {
  const data = new URL('../data/', import.meta.url);
  const all = new Map<string, PromiseRecord>();
  for (const term of readdirSync(data).filter((d) => /^\d{4}-\d{4}$/.test(d))) {
    const dir = new URL(`${term}/promises/`, data);
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const record = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as PromiseRecord;
      all.set(record.id, record);
    }
  }

  it.each(Object.entries(reviewed))('%s cites earlier promises of the same party', (id, cited) => {
    const later = all.get(id);
    expect(later).toBeDefined();
    expect(cited.length).toBeGreaterThan(0);
    for (const earlierId of cited) {
      const earlier = all.get(earlierId);
      expect(earlier?.parties).toEqual(later?.parties);
      expect(electionYear(earlier!)).toBeLessThan(electionYear(later!));
    }
  });

  it('shows a card for at least one listed promise', () => {
    const shown = Object.keys(reviewed).filter(
      (id) => promisedBefore(all.get(id)!, reviewed, threads, all).length > 0,
    );
    expect(shown.length).toBeGreaterThan(0);
  });
});
