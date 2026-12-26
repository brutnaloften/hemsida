import { describe, expect, it } from 'vitest';
import { priorProps } from './prior-props.ts';
import type { SfsStore } from './sfs-register.ts';
import { planSfsPairs } from './sfs-judge.ts';
import { promiseSchema, type PromiseRecord } from './schema.ts';

const prop = (dok_id: string, relevance = 'full') => ({
  kind: 'prop',
  dok_id,
  designation: 'Prop. 2024/25:165',
  title: 'Stärkt skydd för demokratin',
  date: '2025-04-28',
  url: `https://data.riksdagen.se/dokument/${dok_id}.html`,
  relevance,
  note: null,
});

const promise = promiseSchema.parse({
  id: 'val2026-x',
  term: '2026-2030',
  title: 'T',
  description: 'D',
  source: { id: 'valmanifest-2026-m' },
  parties: ['M'],
  roles: { M: 'government' },
  type: 'legislative',
  area: 'Kriminalpolitik',
  evidence: [prop('HC03165')],
  verdict: { value: 'unassessed', reasoning: '', date: '2026-12-01', history: [] },
}) as PromiseRecord;

describe('priorProps', () => {
  it('stands in for a linked proposition the store does not hold', () => {
    const docs = priorProps([promise], {});
    expect(docs).toEqual([
      expect.objectContaining({
        dok_id: 'HC03165',
        doktyp: 'prop',
        rm: '2024/25',
        beteckning: '165',
        datum: '2025-04-28',
      }),
    ]);
    const sfs = {
      byProp: { HC03165: ['2026-1895'] },
      laws: { '2026-1895': { bets: [] } },
    } as unknown as SfsStore;
    expect(planSfsPairs([promise], sfs, docs, { since: '2026-11-01' })).toEqual([]);
    expect(planSfsPairs([promise], sfs, docs, { laws: new Set(['2026-1895']) })).toEqual([
      expect.objectContaining({ sfs_key: '2026-1895', prop_ids: ['HC03165'] }),
    ]);
  });

  it('skips a stored proposition and one that only contradicts', () => {
    expect(priorProps([promise], { HC03165: {} })).toEqual([]);
    expect(priorProps([{ ...promise, evidence: [prop('X', 'contradicts')] } as never], {})).toEqual(
      [],
    );
  });
});
