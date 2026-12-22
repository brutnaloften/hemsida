import { describe, expect, it } from 'vitest';
import { joinSwedish, termMethod, verdictUsage } from './method-page';

const source = (id: string, kind: string, parties: string[]) => ({
  id,
  title: id,
  kind,
  parties,
  date: '2022-01-01',
});

const sources = [
  source('avtal', 'government_agreement', ['M', 'KD']),
  source('manifest-kd', 'manifesto', ['KD']),
  source('manifest-s', 'manifesto', ['S']),
  source('tal', 'speech', ['KD']),
];

const promise = (id: string, compared = false) => ({
  source: { id },
  evidence: compared
    ? [
        {
          kind: 'agreement' as const,
          source: 'avtal',
          date: '2022-01-01',
          promises: [],
          outcome: 'not_addressed' as const,
          note: null,
        },
      ]
    : [],
});

describe('termMethod', () => {
  it('groups the sources a term has promises from', () => {
    const result = termMethod(
      { id: 't', agreements: ['avtal'] },
      [promise('avtal'), promise('manifest-s'), promise('manifest-kd', true), promise('tal')],
      sources,
    );
    expect(result.agreements.map((s) => s.id)).toEqual(['avtal']);
    expect(result.manifestoParties).toEqual(['S', 'KD']);
    expect(result.comparedParties).toEqual(['KD']);
    expect(result.otherSources.map((s) => s.id)).toEqual(['tal']);
    expect(result.promiseCount).toBe(4);
  });

  it('fails on an unknown source', () => {
    expect(() => termMethod({ id: 't', agreements: [] }, [promise('x')], sources)).toThrow(
      'source x not found',
    );
  });
});

describe('verdictUsage', () => {
  it('counts every value, including unused ones', () => {
    const usage = verdictUsage([{ verdict: { value: 'broken' } }]);
    expect(usage.broken).toBe(1);
    expect(usage.abandoned).toBe(0);
  });
});

describe('joinSwedish', () => {
  it('joins with och', () => {
    expect(joinSwedish(['A', 'B', 'C'])).toBe('A, B och C');
  });
});
