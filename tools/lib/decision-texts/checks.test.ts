import { describe, expect, it } from 'vitest';
import { changedWords, figures, headlineFailures } from './checks.ts';

const source = 'Reduktionsplikten sänks till sex procent 2024–2026. Taket är 75 000 kronor, 7,8.';
const ok = {
  present: 'Riksdagen sänker reduktionsplikten till 6 procent',
  past: 'Riksdagen sänkte reduktionsplikten till 6 procent',
};

describe('figures', () => {
  it('reads digits, grouped thousands, decimals and number words', () => {
    expect(figures(source).sort()).toEqual(['2024', '2026', '6', '7,8', '75000']);
    expect(figures('En lag och ett nytt stöd')).toEqual([]);
  });
});

describe('headlineFailures', () => {
  it('passes a figure written in words in the source', () => {
    expect(headlineFailures(ok, source)).toEqual([]);
  });

  it.each([
    ['a figure not in the source', { present: ok.present.replace('6', '5') }, /figure 5/],
    ['different figures', { past: 'Riksdagen sänkte reduktionsplikten' }, /same figures/],
    ['identical forms', { past: ok.present }, /identical/],
    [
      'another opening',
      { present: 'Nu sänker riksdagen reduktionsplikten till 6 procent' },
      /start/,
    ],
    ['an em dash', { present: `${ok.present} — nu` }, /em dash/],
    ['a full stop', { present: `${ok.present}.` }, /full stop/],
    [
      'a closed review',
      { present: 'Riksdagen avslutar granskningen av 6 saker' },
      /closes a matter/,
    ],
    ['a trailing "och mer"', { present: `${ok.present} och mer` }, /och mer/],
    ['too long', { present: `${ok.present} ${'och mer '.repeat(6)}`.trim() }, /at most 90/],
    ['a rewritten past', { past: 'Riksdagen beslutade att plikten blir 6 procent' }, /differ in/],
  ])('refuses %s', (_name, change, reason) => {
    expect(headlineFailures({ ...ok, ...change }, source).join('; ')).toMatch(reason);
  });

  it('counts changed words', () => {
    expect(changedWords('a tar bort b', 'a tog bort b')).toBe(1);
    expect(changedWords('a b c', 'a c')).toBe(1);
  });
});
