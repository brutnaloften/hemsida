import { describe, expect, it } from 'vitest';
import {
  betIdsByDesignation,
  lawsWithUntreatedProps,
  renderUntreatedProps,
} from './sfs-bet-check.ts';
import type { SfsLaw } from './sfs-register.ts';

const betXml = (...props: string[]) =>
  `<dokumentstatus><dokument><doktyp>bet</doktyp></dokument><dokreferens>${props
    .map(
      (p) =>
        `<referens><referenstyp>behandlar</referenstyp><ref_dok_id>${p}</ref_dok_id><ref_dok_typ>prop</ref_dok_typ></referens>`,
    )
    .join('')}</dokreferens></dokumentstatus>`;
const law = (sfs: string, props: string[], bets: string[]): SfsLaw => ({
  sfs,
  title: `Lag (${sfs}) om något`,
  base_sfs: sfs,
  omfattning: null,
  ikraft: null,
  props,
  bets,
  rskr: [],
  url: '',
});

const betIds = betIdsByDesignation([
  { dok_id: 'H801MJU23', doktyp: 'bet', rm: '2020/21', beteckning: 'MJU23' },
  { dok_id: 'H801FiU1', doktyp: 'bet', rm: '2020/21', beteckning: 'FiU1' },
  { dok_id: 'H803180', doktyp: 'prop', rm: '2020/21', beteckning: '180' },
]);
const texts: Record<string, string> = {
  H801MJU23: betXml('H803180'),
  H801FiU1: betXml('H803001', 'H803002'),
};
const read = (id: string) => texts[id];

describe('lawsWithUntreatedProps', () => {
  const laws = {
    // The real case: the register cites Prop. 2020/21:181, MJU23 decides 2020/21:180.
    'sfs-2021-747': law('2021:747', ['H803181'], ['2020/21:MJU23']),
    'sfs-2021-1': law('2021:1', ['H803002'], ['2020/21:FiU1']),
    // Not resolvable (bet missing from the store) or no cited proposition: unknown, not listed.
    'sfs-2021-2': law('2021:2', ['H803181'], ['2020/21:SkU9']),
    'sfs-2021-3': law('2021:3', [], ['2020/21:MJU23']),
  };

  it('lists a law whose betänkanden treat none of its cited propositions', () => {
    const out = lawsWithUntreatedProps(laws, betIds, read);
    expect(out.map((m) => m.key)).toEqual(['sfs-2021-747']);
    expect(out[0]!.bets).toEqual([
      { designation: '2020/21:MJU23', dok_id: 'H801MJU23', treats: ['H803180'] },
    ]);
    expect(renderUntreatedProps(out)[0]).toContain('Bet. 2020/21:MJU23 (H801MJU23) treats H803180');
  });

  it('accepts a law whose correction is the treated proposition', () => {
    const corrections = { 'sfs-2021-747': { prop: 'H803180', reason: 'r' } };
    expect(lawsWithUntreatedProps(laws, betIds, read, corrections)).toEqual([]);
  });

  it('skips a law whose betänkande text is not cached', () => {
    expect(lawsWithUntreatedProps(laws, betIds, () => undefined)).toEqual([]);
  });
});
