import { describe, expect, it } from 'vitest';
import { motionRow } from '@/lib/motion-list';
import type { Decision } from '@/schema/decision';
import type { Motion, Yrkande } from '@/schema/motion';

const yrkande = (chamber: string | null): Yrkande => ({
  number: '1',
  text: 'Riksdagen avslår propositionen.',
  committee: chamber,
  chamber,
  report: null,
});

const motion = (...chambers: (string | null)[]): Motion => ({
  id: '2023-24-1',
  term: '2022-2026',
  dok_id: 'HB021',
  rm: '2023/24',
  number: '1',
  kind: 'committee',
  title: 'med anledning av prop. 2023/24:28',
  committee: 'MJU',
  filed: '2023-11-01',
  by: 'Kajsa Fredholm m.fl. (V)',
  signers: [{ name: 'Kajsa Fredholm', party: 'V' }],
  answers: 'Proposition 2023/24:28',
  yrkanden: chambers.map(yrkande),
});

const row = (...chambers: (string | null)[]) =>
  motionRow(motion(...chambers), new Map(), 0, '2024-01-01');

describe('motionRow', () => {
  it('says the one answer of all yrkanden', () => {
    expect(row('Avslag', 'Avslag')).toMatchObject({ result: 'avslas', label: 'Avslås' });
    expect(row('Avslag', 'Avslag').counts).toBeUndefined();
    expect(row('Bifall')).toMatchObject({ result: 'bifalls', label: 'Bifalls' });
  });

  it('counts the yrkanden per answer when they differ', () => {
    expect(row('Avslag', 'Bifall', 'Avslag')).toMatchObject({
      result: 'delvis',
      counts: [
        ['Avslås', 2],
        ['Bifalls', 1],
      ],
    });
    expect(row('Avslag', null)).toMatchObject({ result: 'oavgjort', label: 'Svar återstår' });
  });

  it('says an answer is missing once the term has ended', () => {
    const ended = (...chambers: (string | null)[]) =>
      motionRow(motion(...chambers), new Map(), 0, '2026-10-01');
    expect(ended('Avslag', null)).toMatchObject({
      result: 'saknas',
      label: 'Svar saknas',
      counts: [
        ['Avslås', 1],
        ['Svar saknas', 1],
      ],
    });
    expect(ended()).toMatchObject({ result: 'saknas', label: 'Svar saknas' });
    expect(ended('Bifall', null)).toMatchObject({ result: 'delvis' });
  });

  it('lets a pending answer go before a missing one', () => {
    // 'Vilande' is no answer we read, so it counts as missing.
    expect(row('Vilande', null)).toMatchObject({ result: 'oavgjort', label: 'Svar återstår' });
  });

  it('has an open answer without a yes, also without yrkanden', () => {
    expect(row()).toMatchObject({ result: 'oavgjort', yrkanden: 0 });
    expect(row(null)).toMatchObject({ result: 'oavgjort', label: 'Svar återstår' });
  });

  it('heads a follow-up motion with the party and keeps the formal title', () => {
    expect(row('Avslag')).toMatchObject({
      title: 'Följdmotion från Vänsterpartiet',
      formal: 'Med anledning av prop. 2023/24:28',
      parties: ['V'],
    });
  });

  it('names the decision only when its title adds something', () => {
    const decided = (title: string) =>
      new Map([['2023/24:MJU5', { id: '2023-24-mju5', title, date: '2024-01-01' } as Decision]]);
    const m = { ...motion(), yrkanden: [{ ...yrkande('Avslag'), report: '2023/24:MJU5' }] };
    const m2 = { ...m, title: 'med anledning av prop. 2023/24:28 Reduktionsplikten' };
    expect(motionRow(m2, decided('Reduktionsplikten'), 0).decision).toBeUndefined();
    expect(motionRow(m2, decided('Klimatet'), 0).decision).toBe('Behandlas i beslutet Klimatet');
  });
});
