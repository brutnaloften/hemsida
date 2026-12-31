import { describe, expect, it } from 'vitest';
import {
  acceptedPairs,
  checkRequest,
  pairsToCheck,
  parseCheck,
  type CheckedPromise,
} from './recurrence.ts';

const promise = (id: string, year: number): CheckedPromise => ({
  id,
  year,
  party: 'X',
  title: `title ${id}`,
  description: `description ${id}`,
  quote: `quote ${id}`,
});

describe('pairsToCheck', () => {
  it('takes the `same` pairs that are not excluded', () => {
    const pairs = [
      { earlier: 'a', later: 'c', relation: 'same' },
      { earlier: 'b', later: 'c', relation: 'variant' },
      { earlier: 'a', later: 'b', relation: 'same' },
      { earlier: 'd', later: 'e', relation: 'same' },
    ];
    expect(pairsToCheck(pairs, { 'd e': 'why' })).toEqual([
      { earlier: 'a', later: 'b' },
      { earlier: 'a', later: 'c' },
    ]);
  });
});

describe('checkRequest', () => {
  it('shows both manifesto quotes and years', () => {
    const { prompt } = checkRequest(promise('a', 2018), promise('b', 2022), 'm');
    for (const text of ['quote a', 'quote b', 'election 2018', 'election 2022']) {
      expect(prompt).toContain(text);
    }
  });

  it('rejects an answer without a verdict', () => {
    expect(() => parseCheck({ reason: 'x' })).toThrow();
  });
});

describe('acceptedPairs', () => {
  it('lists only the pairs that passed, under the later promise', () => {
    const check = (earlier: string, later: string, same: boolean) => ({
      earlier,
      later,
      same,
      reason: '',
    });
    expect(
      acceptedPairs([check('b', 'z', true), check('a', 'z', true), check('a', 'y', false)]),
    ).toEqual({ z: ['a', 'b'] });
  });
});
