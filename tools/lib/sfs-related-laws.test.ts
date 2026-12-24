import { describe, expect, it } from 'vitest';
import type { PromiseRecord } from './schema.ts';
import { planRelatedLawPairs, sharedKeywords, titleSimilarity } from './sfs-judge.ts';
import type { SfsLaw } from './sfs-register.ts';

const law = (sfs: string, props: string[], bets: string[]): SfsLaw => ({
  sfs,
  title: `Lag (${sfs}) om något`,
  base_sfs: sfs,
  omfattning: null,
  ikraft: '2020-01-01',
  props,
  bets,
  rskr: [],
  url: 'x',
});
const sfs = {
  laws: {
    'sfs-2019-326': law('2019:326', ['P82'], ['2018/19:SkU18']),
    'sfs-2020-32': law('2020:32', ['P47'], ['2019/20:SkU13']),
    'sfs-2020-99': law('2020:99', ['P99'], ['2019/20:JuU9']),
    'sfs-1985-706': law('1985:706', ['P82'], ['2018/19:SkU18']),
  },
  byProp: { P82: ['sfs-2019-326', 'sfs-1985-706'], P47: ['sfs-2020-32'], P99: ['sfs-2020-99'] },
};
const docs = [
  { dok_id: 'P82', doktyp: 'prop', rm: '2018/19', beteckning: '82' },
  { dok_id: 'P47', doktyp: 'prop', rm: '2019/20', beteckning: '47' },
  { dok_id: 'P99', doktyp: 'prop', rm: '2019/20', beteckning: '99' },
  { dok_id: 'B18', doktyp: 'bet', rm: '2018/19', beteckning: 'SkU18' },
  { dok_id: 'B13', doktyp: 'bet', rm: '2019/20', beteckning: 'SkU13' },
  { dok_id: 'B9', doktyp: 'bet', rm: '2019/20', beteckning: 'JuU9' },
];
const ev = (kind: string, dok_id: string, designation: string, relevance = 'full') => ({
  kind,
  dok_id,
  designation,
  relevance,
});
const prom = (
  id: string,
  title: string,
  evidence: ReturnType<typeof ev>[],
  extra: { type?: string; verdict?: string; keywords?: string[] } = {},
) =>
  ({
    id,
    title,
    keywords: extra.keywords ?? [],
    type: extra.type ?? 'legislative',
    description: 'd',
    verdict: { value: extra.verdict ?? 'unassessed' },
    evidence,
  }) as unknown as PromiseRecord;

describe('titleSimilarity', () => {
  it('is 1 for the same content words and matches inflected forms by prefix', () => {
    expect(
      titleSimilarity(
        'Slopad särskild löneskatt för äldre',
        'Slopa den särskilda löneskatten för äldre',
      ),
    ).toBeGreaterThanOrEqual(2 / 3);
    expect(
      titleSimilarity('Höjt bostadstillägg för pensionärer', 'Höjt bostadstillägg för pensionärer'),
    ).toBe(1);
  });
  it('is low for promises that only share a verb', () => {
    expect(
      titleSimilarity('Skärpta straff för gängkriminella', 'Skärpta straff för djurplågeri'),
    ).toBeLessThan(2 / 3);
    expect(titleSimilarity('Inför ett bidragstak', 'Införa språkplikt')).toBeLessThan(2 / 3);
    expect(titleSimilarity('', 'x')).toBe(0);
  });
});

describe('titleSimilarity with "tas bort"', () => {
  it('treats "X tas bort" like "Avskaffa X"', () => {
    expect(titleSimilarity('Värnskatten tas bort', 'Avskaffa värnskatten')).toBe(1);
  });
});

describe('sharedKeywords', () => {
  it('counts keyword phrases that match word by word, inflections included', () => {
    expect(
      sharedKeywords(
        ['värnskatt', 'statlig inkomstskatt', 'brytpunkt'],
        ['värnskatten', 'statlig inkomstskatt'],
      ),
    ).toBe(2);
    expect(sharedKeywords(['statlig inkomstskatt'], ['inkomstskatt'])).toBe(0);
    expect(sharedKeywords([], ['x'])).toBe(0);
  });
});

describe('planRelatedLawPairs', () => {
  it('pairs a promise with the laws of its own betänkande when the proposition is not linked', () => {
    const target = prom('t', 'Slopad särskild löneskatt för äldre', [
      ev('bet', 'B18', 'Bet. 2018/19:SkU18'),
    ]);
    const pairs = planRelatedLawPairs([target], [target], sfs, docs, { startYear: 2018 });
    // the pre-term act under the same bill is left out
    expect(pairs.map((p) => p.id)).toEqual(['t::sfs-2019-326']);
    expect(pairs[0]).toMatchObject({ prop_ids: ['P82'], bet_ids: ['B18'], outside: true });
  });

  it('takes the laws of a sibling with a near-identical title or a shared document', () => {
    const target = prom('t', 'Inför skatt på plastpåsar', [
      ev('bet', 'B9', 'Bet. 2019/20:JuU9', 'partial'),
    ]);
    const titleSibling = prom('s1', 'Skatt på plastpåsar', [
      ev('prop', 'P47', 'Prop. 2019/20:47'),
      ev('sfs', 'sfs-2020-32', 'SFS 2020:32'),
    ]);
    const sharedDoc = prom('s2', 'Något helt annat', [
      ev('bet', 'B9', 'Bet. 2019/20:JuU9'),
      ev('sfs', 'sfs-2019-326', 'SFS 2019:326', 'partial'),
    ]);
    const unrelated = prom('s3', 'Något helt annat igen', [
      ev('sfs', 'sfs-2019-326', 'SFS 2019:326'),
    ]);
    const pairs = planRelatedLawPairs(
      [target],
      [target, titleSibling, sharedDoc, unrelated],
      sfs,
      docs,
      { startYear: 2018 },
    );
    expect(pairs.map((p) => p.id)).toEqual(['t::sfs-2019-326', 't::sfs-2020-32', 't::sfs-2020-99']);
  });

  it('takes the laws of a sibling with two shared keywords or a shared inquiry', () => {
    const target = prom('t', 'Talangvisum', [ev('sou', 'S1', 'SOU 2021:1', 'partial')], {
      keywords: ['uppehållstillstånd', 'högkvalificerade', 'arbetskraft'],
    });
    const byKeywords = prom(
      's1',
      'Lättare för högkvalificerade att komma',
      [ev('sfs', 'sfs-2020-32', 'SFS 2020:32')],
      {
        keywords: [
          'högkvalificerad',
          'uppehållstillstånd för att söka arbete',
          'uppehållstillstånd',
        ],
      },
    );
    const oneKeyword = prom('s2', 'Annat', [ev('sfs', 'sfs-2020-99', 'SFS 2020:99')], {
      keywords: ['arbetskraft'],
    });
    const sharedSou = prom('s3', 'Helt annat', [
      ev('sou', 'S1', 'SOU 2021:1'),
      ev('sfs', 'sfs-2019-326', 'SFS 2019:326'),
    ]);
    const pairs = planRelatedLawPairs(
      [target],
      [target, byKeywords, oneKeyword, sharedSou],
      sfs,
      docs,
      {
        startYear: 2018,
      },
    );
    expect(pairs.map((p) => p.id)).toEqual(['t::sfs-2019-326', 't::sfs-2020-32']);
  });

  it('skips pairs the ordinary planner reaches, contradicting evidence, and fulfilled or non-legislative targets', () => {
    const linked = prom('a', 'A', [
      ev('prop', 'P82', 'Prop. 2018/19:82'),
      ev('bet', 'B18', 'Bet. 2018/19:SkU18'),
    ]);
    const against = prom('b', 'B', [ev('bet', 'B18', 'Bet. 2018/19:SkU18', 'contradicts')]);
    const done = prom('c', 'C', [ev('bet', 'B18', 'Bet. 2018/19:SkU18')], { verdict: 'fulfilled' });
    const budget = prom('d', 'D', [ev('bet', 'B18', 'Bet. 2018/19:SkU18')], { type: 'budget' });
    const all = [linked, against, done, budget];
    expect(planRelatedLawPairs(all, all, sfs, docs, { startYear: 2018 })).toEqual([]);
  });
});
