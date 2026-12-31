import { describe, expect, it } from 'vitest';
import { decisionSchema } from './decision.ts';

const decision = {
  id: '2023-24-mju5',
  term: '2022-2026',
  dok_id: 'HB01MJU5',
  rm: '2023/24',
  beteckning: 'MJU5',
  title: 'Titel',
  committee: 'MJU',
  date: '2023-11-30',
  published: '2023-11-23',
  outcome: 'adopted',
  summary: ['Text.'],
  proposals: [],
  laws: [],
  points: [
    {
      punkt: 1,
      rubrik: 'Rubrik',
      kind: 'proposal',
      winner: 'committee',
      method: 'vote',
      vote: {
        about: 'decision',
        against: ['S'],
        parties: { S: [0, 2, 0, 1], M: [3, 0, 0, 0] },
        other: [1, 0, 0, 0],
        totals: [4, 2, 0, 1],
      },
    },
  ],
  main_point: 1,
  motions: [],
};

const [first] = decision.points;

describe('decisionSchema', () => {
  it('accepts a decision', () => {
    expect(decisionSchema.safeParse(decision).success).toBe(true);
  });

  it.each([
    ['an unknown key', { ...decision, text: 'model text' }],
    [
      'totals that differ from the rows',
      { ...decision, points: [{ ...first, vote: { ...first!.vote, totals: [3, 2, 0, 1] } }] },
    ],
    [
      'a vote on an acclamation point',
      { ...decision, points: [{ ...first, method: 'acclamation' }] },
    ],
    [
      'a reservation number without a reservation',
      { ...decision, points: [{ ...first, reservation: 2 }] },
    ],
    ['a main_point that does not exist', { ...decision, main_point: 9 }],
  ])('rejects %s', (_, value) => {
    expect(decisionSchema.safeParse(value).success).toBe(false);
  });
});
