import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decisionSchema, type Decision } from '@/schema/decision';
import {
  buildPromiseIndex,
  countHandlers,
  lawGroups,
  orderedParties,
  ownVotes,
  partyStance,
  proposedBy,
  sfsRange,
  splitMotions,
  touchedPromises,
  voteSides,
  sideParties,
  roleRecord,
  type LinkedPromiseData,
} from './decision-page';

const load = (id: string): Decision =>
  decisionSchema.parse(JSON.parse(readFileSync(`src/data/2022-2026/decisions/${id}.json`, 'utf8')));
const mju5 = load('2023-24-mju5');
const all = readdirSync('src/data/2022-2026/decisions').map((f) => load(f.replace(/\.json$/, '')));
const handlers = countHandlers(all);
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
    const { same, against } = touchedPromises(mju5, index, handlers);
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
    const { same, against } = touchedPromises(mju5, index, handlers);
    expect(same).toMatchObject([{ relevance: 'partial' }]);
    expect(against.map((t) => t.promise.id)).toEqual(['contra']);
  });

  it('gives the mockup split for the reduction obligation: five along, three against', () => {
    const { same, against } = touchedPromises(mju5, buildPromiseIndex(promises), handlers);
    expect(same).toHaveLength(5);
    expect(against).toHaveLength(3);
    const own = against.map((t) =>
      partyStance(mju5.points[0]!.vote!.parties[t.promise.parties[0]!]),
    );
    expect(own).toEqual(['yes', 'yes', 'no']);
  });
});

describe('proposition links', () => {
  const index = buildPromiseIndex([
    promise('prop-along', [['prop', 'HB0328', 'full']]),
    promise('prop-against', [['prop', 'HB0328', 'contradicts']]),
    promise('bet-and-prop', [
      ['bet', 'HB01MJU5', 'partial'],
      ['prop', 'HB0328', 'contradicts'],
    ]),
  ]);
  const ids = (t: ReturnType<typeof touchedPromises>) =>
    [...t.same, ...t.against].map((p) => p.promise.id).sort();

  it.each(['rejected', 'partly', 'other'] as const)('claim nothing when the outcome is %s', (o) => {
    const touched = touchedPromises({ ...mju5, outcome: o }, index, handlers);
    expect(ids(touched)).toEqual(['bet-and-prop']);
    expect(touched.against).toEqual([]);
  });

  it('claim nothing when several decisions handle the proposition', () => {
    const shared = new Map([['HB0328', 2]]);
    const touched = touchedPromises(mju5, index, shared);
    expect(ids(touched)).toEqual(['bet-and-prop']);
    expect(touched.against).toEqual([]);
  });

  it('claim nothing for the budget bill, even before its other parts are decided', () => {
    const budget = {
      ...mju5,
      proposals: [{ ...mju5.proposals[0]!, designation: '2026/27:1' }],
    };
    expect(ids(touchedPromises(budget, index, handlers))).toEqual(['bet-and-prop']);
  });

  it('keep a budget betänkande to the promises that cite it or its laws', () => {
    const kru1 = load('2024-25-kru1');
    const real = buildPromiseIndex(promises);
    const own = new Set([kru1.dok_id, ...kru1.laws.map((l) => `sfs-${l.sfs.replace(':', '-')}`)]);
    const { same, against } = touchedPromises(kru1, real, handlers);
    for (const { promise: p } of [...same, ...against]) {
      expect(
        p.evidence.some((e) => 'dok_id' in e && own.has(e.dok_id)),
        p.id,
      ).toBe(true);
    }
    expect(handlers.get(kru1.proposals[0]!.dok_id)).toBeGreaterThan(1);
  });
});

describe('law links', () => {
  const ubu27 = load('2025-26-ubu27');
  const shared = ubu27.laws.filter((l) => handlers.get(`sfs-${l.sfs.replace(':', '-')}`)! > 1);
  const sfsId = (sfs: string) => `sfs-${sfs.replace(':', '-')}`;

  it('claim nothing for a law that several decisions list', () => {
    expect(shared.length).toBeGreaterThan(0);
    const index = buildPromiseIndex([
      promise('shared-law', [['sfs', sfsId(shared[0]!.sfs), 'full']]),
      promise('bet-and-shared-law', [
        ['bet', ubu27.dok_id, 'partial'],
        ['sfs', sfsId(shared[0]!.sfs), 'contradicts'],
      ]),
    ]);
    const { same, against } = touchedPromises(ubu27, index, handlers);
    expect(same.map((t) => t.promise.id)).toEqual(['bet-and-shared-law']);
    expect(against).toEqual([]);
  });

  it('keep UbU27 to the promises that cite it, not those of its sister decisions', () => {
    const { same, against } = touchedPromises(ubu27, buildPromiseIndex(promises), handlers);
    const listed = [...same, ...against];
    expect(listed.length).toBeGreaterThan(0);
    const own = new Set([
      ubu27.dok_id,
      ...ubu27.laws.filter((l) => !shared.includes(l)).map((l) => sfsId(l.sfs)),
    ]);
    for (const { promise: p } of listed) {
      expect(
        p.evidence.some((e) => 'dok_id' in e && own.has(e.dok_id)),
        p.id,
      ).toBe(true);
    }
  });
});

describe('ownVotes', () => {
  const vote = mju5.points[0]!.vote!;

  it('shows a yes only against the promise, a no on either side', () => {
    expect(ownVotes(['L'], vote, false)).toEqual([]);
    expect(ownVotes(['L'], vote, true)).toEqual([{ party: 'L', stance: 'yes' }]);
    expect(ownVotes(['S'], vote, false)).toEqual([{ party: 'S', stance: 'no' }]);
  });

  it('shows nothing for a vote on the reasoning', () => {
    expect(ownVotes(['S'], { ...vote, about: 'reasoning' }, true)).toEqual([]);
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

describe('proposedBy', () => {
  const empty: Decision = { ...mju5, proposals: [], motions: [], proposer: undefined };

  it('never claims a proposer that the documents do not give', () => {
    expect(proposedBy(empty)).toBeUndefined();
  });

  it('names the government or the committee where the betänkande says so', () => {
    expect(proposedBy({ ...empty, proposer: 'government' })).toBe('Regeringen');
    expect(proposedBy({ ...empty, proposer: 'committee' })).toBe('Utskottet');
    expect(proposedBy(load('2024-25-ku14'))).toBe('Utskottet och riksdagsledamöter');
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

it('gives VoteSummary the parties on yes, no and abstain, with an empty side kept', () => {
  const parties = orderedParties(term);
  expect(sideParties(mju5.points[0]!.vote!.parties, parties)).toEqual([
    ['M', 'KD', 'L', 'SD'],
    ['S', 'V', 'C', 'MP'],
    [],
  ]);
  expect(roleRecord([{ party: 'M', role: undefined }])).toEqual({});
});
