import { describe, expect, it } from 'vitest';
import {
  baseActIndex,
  decisionState,
  laterDecisions,
  lawIndex,
  overlaps,
  parseOmfattning,
  type StateDecision,
} from './decision-state';

type Law = StateDecision['laws'][number];

const law = (
  sfs: string,
  base_sfs: string,
  in_force: string | null,
  more: Partial<Law> = {},
): Law => ({
  sfs,
  base_sfs,
  in_force,
  title: `Lag (${sfs}) om ändring i lagen (${base_sfs})`,
  ...more,
});
const decision = (id: string, date: string, laws: Law[]): StateDecision => ({ id, date, laws });
const keys = (s: string) => [...parseOmfattning(s).sections].sort();

describe('parseOmfattning', () => {
  it('reads sections with and without chapters', () => {
    expect(keys('ändr. 5 §')).toEqual([':5']);
    expect(keys('ändr. 1 kap. 2, 3 §§, 3 kap. 5 §, 13 a §')).toEqual([
      '1:2',
      '1:3',
      '3:13a',
      '3:5',
    ]);
    expect(keys('upph. 5 a §; ändr. författningsrubr., 1, 2 §§; nya 5 a, 6 §§')).toEqual([
      ':1',
      ':2',
      ':5a',
      ':6',
    ]);
    expect(keys('ändr. 3-5 §§, bil. 2')).toEqual([':3', ':4', ':5', ':bil2']);
  });

  it('leaves out headings, transitional provisions and other acts', () => {
    expect(keys('ändr. 3 §, rubr. närmast före 8 §')).toEqual([':3']);
    expect(keys('ändr. p 2 ikrafttr.- och övergångsbest. till 2014:481')).toEqual([]);
    expect(keys('ändr. 5 kap. 12 § i 2025:135')).toEqual(['5:12']);
    expect(
      keys('ändr. 2 kap. 7 §, punkt 2 i ikraftträdande- och övergångsbest. till 1976:871'),
    ).toEqual(['2:7']);
    expect(keys('utgår genom 2023:414')).toEqual([]);
    expect(keys('forts. giltighet')).toEqual([]);
  });

  it('reads whole chapters and a whole act', () => {
    expect([...parseOmfattning('upph. 8, 11 kap., 4 kap. 40 §').chapters]).toEqual(['8', '11']);
    expect([...parseOmfattning('nytt 5 kap.').chapters]).toEqual(['5']);
    expect(parseOmfattning('upph.').all).toBe(true);
    expect(overlaps(parseOmfattning('upph. 4 kap.'), parseOmfattning('ändr. 4 kap. 2 §'))).toBe(
      true,
    );
    expect(overlaps(parseOmfattning('upph. 4 kap.'), parseOmfattning('ändr. 5 kap. 2 §'))).toBe(
      false,
    );
  });
});

describe('laterDecisions', () => {
  const first = decision('2023-24-mju5', '2023-11-30', [
    law('2023:823', '2017:1201', '2024-01-01', { omfattning: 'ändr. 5 §' }),
  ]);
  const later = (id: string, date: string, inForce: string | null, omfattning?: string) =>
    decision(id, date, [
      law(`2025:${id.length}${id.at(-1)}`, '2017:1201', inForce, omfattning ? { omfattning } : {}),
    ]);
  const run = (...others: StateDecision[]) =>
    laterDecisions(first, baseActIndex([first, ...others])).map((l) => l.decision.id);

  it('lists a later law on the same provisions, newest first', () => {
    expect(
      run(
        later('a1', '2025-05-22', '2025-07-01', 'ändr. 2, 5 §§'),
        later('b2', '2026-05-22', '2027-07-01', 'ändr. 5 §'),
      ),
    ).toEqual(['b2', 'a1']);
  });

  it('leaves out other provisions, unknown ones and what is not later', () => {
    expect(
      run(
        later('c3', '2025-05-22', '2025-07-01', 'ändr. 7 §'),
        later('d4', '2025-05-22', '2025-07-01'),
        later('e5', '2025-05-22', null, 'ändr. 5 §'),
        later('f6', '2025-05-22', '2023-07-01', 'ändr. 5 §'),
        later('g7', '2023-05-01', '2025-07-01', 'ändr. 5 §'),
      ),
    ).toEqual([]);
  });

  it('counts every amendment of an act the decision itself enacts', () => {
    const enacting = decision('x', '2023-01-01', [law('2017:1201', '2017:1201', '2023-07-01')]);
    const change = later('a1', '2025-05-22', '2025-07-01', 'ändr. 7 §');
    expect(laterDecisions(enacting, baseActIndex([enacting, change]))).toHaveLength(1);
  });
});

describe('decisionState', () => {
  const repeal = { repealed: '2025-07-01', repealed_by: '2024:1138' };
  const amending = law('2020:1', '2017:1200', '2021-01-01', repeal);
  const d = decision('a', '2020-10-01', [amending]);
  const repealing = decision('b', '2024-12-01', [
    law('2024:1138', '2017:1200', '2025-07-01', {
      ...repeal,
      title: 'Lag (2024:1138) om upphävande av lagen (2017:1200) om skatt på flygresor',
    }),
  ]);
  const state = (laws: Law[], today: string, others = [repealing], later: unknown[] = []) =>
    decisionState({ laws }, later, today, lawIndex([d, ...others]));

  it('ends on the repeal date and not before', () => {
    expect(state([amending], '2025-06-30')).toEqual({ state: 'current' });
    expect(state([amending], '2025-07-01')).toEqual({ state: 'ended', since: '2025-07-01' });
  });

  it('needs every act to be repealed', () => {
    const other = law('2020:2', '1999:1', '2021-01-01');
    expect(state([amending, other], '2026-01-01').state).toBe('current');
  });

  it('is not ended when the act may live on in a new one', () => {
    // Repealed by the act that replaces it: no separate repealing act.
    const replaced = law('2020:1', '1994:200', '2021-01-01', { repealed: '2023-07-01' });
    expect(state([replaced], '2026-01-01').state).toBe('current');
    // The decision that repeals also enacts a new act.
    const withNew = decision('b', '2024-12-01', [
      ...repealing.laws,
      law('2024:2000', '2024:2000', '2025-07-01'),
    ]);
    expect(state([amending], '2026-01-01', [withNew]).state).toBe('current');
    // The repealing decision is unknown.
    expect(state([amending], '2026-01-01', []).state).toBe('current');
  });

  it('never ends the repeal itself or a law without an in-force date', () => {
    expect(state(repealing.laws, '2026-01-01').state).toBe('current');
    expect(state([{ ...amending, in_force: null }], '2026-01-01').state).toBe('current');
  });

  it('is current without laws and amended with a later decision', () => {
    expect(state([], '2026-01-01').state).toBe('current');
    expect(state([law('2020:2', '1999:1', '2021-01-01')], '2026-01-01', [], [{}]).state).toBe(
      'amended',
    );
  });
});
