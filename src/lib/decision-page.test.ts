import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decisionSchema, type Decision } from '@/schema/decision';
import {
  buildPromiseIndex,
  lawGroups,
  orderedParties,
  partyStance,
  sfsRange,
  splitMotions,
  touchedPromises,
  voteSides,
  type LinkedPromiseData,
} from './decision-page';

const load = (id: string): Decision =>
  decisionSchema.parse(JSON.parse(readFileSync(`src/data/2022-2026/decisions/${id}.json`, 'utf8')));
const mju5 = load('2023-24-mju5');
const promises = readdirSync('src/data/2022-2026/promises').map(
  (f) => JSON.parse(readFileSync(`src/data/2022-2026/promises/${f}`, 'utf8')) as LinkedPromiseData,
);
const term = JSON.parse(readFileSync('src/data/2022-2026/term.json', 'utf8'));

const promise = (id: string, evidence: [string, string, string][]): LinkedPromiseData =>
  ({
    id,
    title: id,
    parties: ['L'],
    roles: {},
    verdict: { value: 'unassessed' },
    evidence: evidence.map(([kind, dok_id, relevance]) => ({ kind, dok_id, relevance })),
  }) as unknown as LinkedPromiseData;

describe('touchedPromises', () => {
  it('matches the betänkande, its proposals and its laws', () => {
    const index = buildPromiseIndex([
      promise('bet', [['bet', 'HB01MJU5', 'partial']]),
      promise('prop', [['prop', 'HB0328', 'full']]),
      promise('sfs', [['sfs', 'sfs-2023-823', 'partial']]),
      promise('other', [['bet', 'HB01MJU6', 'full']]),
    ]);
    const { same, against } = touchedPromises(mju5, index);
    expect(same.map((t) => t.promise.id)).toEqual(['prop', 'bet', 'sfs']);
    expect(against).toEqual([]);
  });

  it('lets the bet entry set the relevance, and any contradicts entry the side', () => {
    const index = buildPromiseIndex([
      promise('bet-wins', [
        ['prop', 'HB0328', 'full'],
        ['bet', 'HB01MJU5', 'partial'],
      ]),
      promise('contra', [
        ['bet', 'HB01MJU5', 'partial'],
        ['sfs', 'sfs-2023-823', 'contradicts'],
      ]),
    ]);
    const { same, against } = touchedPromises(mju5, index);
    expect(same).toMatchObject([{ relevance: 'partial' }]);
    expect(against.map((t) => t.promise.id)).toEqual(['contra']);
  });

  it('gives the mockup split for the reduction obligation: five along, three against', () => {
    const { same, against } = touchedPromises(mju5, buildPromiseIndex(promises));
    expect(same).toHaveLength(5);
    expect(against).toHaveLength(3);
    const own = against.map((t) =>
      partyStance(mju5.points[0]!.vote!.parties[t.promise.parties[0]!]),
    );
    expect(own).toEqual(['yes', 'yes', 'no']);
  });
});

describe('party sides', () => {
  const parties = orderedParties(term);

  it('lists government, support and opposition', () => {
    expect(parties.map((p) => p.party)).toEqual(['M', 'KD', 'L', 'SD', 'S', 'V', 'C', 'MP']);
  });

  it('puts each party where most of its members are', () => {
    const [yes, no] = voteSides(mju5.points[0]!.vote!.parties, parties);
    expect(yes!.parties.map((p) => p.party)).toEqual(['M', 'KD', 'L', 'SD']);
    expect(no!.parties.map((p) => p.party)).toEqual(['S', 'V', 'C', 'MP']);
  });

  it('places an evenly split party on no side', () => {
    expect(partyStance([5, 5, 0, 1])).toBeUndefined();
    expect(partyStance([0, 0, 0, 3])).toBe('absent');
    expect(partyStance(undefined)).toBeUndefined();
  });
});

describe('motions and laws', () => {
  it('separates the följdmotioner', () => {
    const { followUps, parties, others } = splitMotions(mju5);
    expect(followUps.map((m) => m.designation)).toEqual([
      '2023/24:2758',
      '2023/24:2760',
      '2023/24:2761',
      '2023/24:2763',
    ]);
    expect(parties).toEqual(['V', 'MP', 'S', 'C']);
    expect(others).toBe(2);
  });

  it('groups the 22 laws of the defence agreement and writes them as a range', () => {
    const groups = lawGroups(load('2023-24-ufou1').laws);
    expect(groups).toHaveLength(1);
    expect(sfsRange(groups[0]!.laws)).toBe('SFS 2024:535–556');
  });
});
