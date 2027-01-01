import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildStartModel,
  formatDate,
  latestDecisions,
  previousEndedTerm,
  type SourceInfo,
  type StartPromise,
} from './start-page';
import { agreementRows, verdictRows } from './count-rows';
import type { DecisionRowData } from './decision-filter';

const roles = {
  S: 'opposition',
  V: 'opposition',
  C: 'opposition',
  MP: 'opposition',
  M: 'government',
  KD: 'government',
  L: 'government',
  SD: 'support',
} as const;

function agreementSource(id: string, shortTitle: string): SourceInfo {
  return {
    id,
    title: `${shortTitle}: lång titel`,
    shortTitle,
    kind: 'government_agreement',
    parties: ['M', 'KD', 'L', 'SD'],
    date: '2022-10-14',
  };
}

const manifestos: SourceInfo[] = ['m', 's'].map((p) => ({
  id: `valmanifest-2022-${p}`,
  title: p,
  kind: 'manifesto',
  parties: [p.toUpperCase()],
  date: '2022-08-29',
}));

function promise(
  source: string,
  parties: string[],
  verdict = 'unassessed',
  evidence: unknown[] = [],
): StartPromise {
  return { source: { id: source }, parties, verdict: { value: verdict }, evidence } as StartPromise;
}

const outcome = (source: string, o: string) => ({
  kind: 'agreement',
  source,
  date: '2022-10-14',
  promises: [],
  outcome: o,
  note: null,
});

function promisesFor(agreementId: string): StartPromise[] {
  return [
    promise('valmanifest-2022-m', ['M'], 'fulfilled', [outcome(agreementId, 'included')]),
    promise('valmanifest-2022-m', ['M'], 'unassessed', [outcome(agreementId, 'not_addressed')]),
    promise('valmanifest-2022-s', ['S']),
    promise(agreementId, ['M', 'KD', 'L', 'SD'], 'in_progress'),
  ];
}

describe('buildStartModel', () => {
  it('scenario 1: an agreement, split only on parties behind it', () => {
    const m = buildStartModel(
      { roles, agreements: ['tidoavtalet'] },
      [agreementSource('tidoavtalet', 'Tidöavtalet'), ...manifestos],
      promisesFor('tidoavtalet'),
    );
    expect(m.keyNumbers).toMatchObject({ promises: 4, parties: 8, raised: 2 });
    expect(m.agreements).toMatchObject([{ name: 'Tidöavtalet', points: 1 }]);
    expect(m.roleGroups.map((g) => g.parties)).toEqual([
      ['M', 'KD', 'L'],
      ['SD'],
      ['S', 'V', 'C', 'MP'],
    ]);
    const cards = m.cardGroups.flatMap((g) => g.cards);
    const mCard = cards.find((c) => c.party === 'M')!;
    expect(mCard.promises).toBe(2);
    expect(mCard.raised).toBe(1);
    expect(mCard.verdicts.unassessed).toBe(1);
    expect(m.keyNumbers.verdicts.unassessed).toBe(2);
    // The agreement point is not a vallöfte, but is reported per party behind it.
    expect(mCard.agreementPoints).toMatchObject([{ points: 1, raised: 1 }]);
    expect(cards.find((c) => c.party === 'S')!.agreementPoints).toEqual([]);
    expect(agreementRows(mCard.agreementSplits[0]!.counts)).toEqual([
      { label: 'Finns med', n: 1 },
      { label: 'Saknas', n: 1 },
    ]);
    // Every verdict the party has gets its own row, and no verdict with a zero count.
    expect(verdictRows(mCard.verdicts, false)).toEqual([
      { label: 'Uppfyllt', n: 1 },
      { label: 'Väntar', n: 1 },
    ]);
    expect(verdictRows(mCard.verdicts, true)[1]).toEqual({ label: 'Inte bedömt', n: 1 });
    expect(cards.find((c) => c.party === 'S')!.agreementSplits).toEqual([]);
  });

  it('scenario 2: no agreement, so no agreement data at all', () => {
    const m = buildStartModel({ roles, agreements: [] }, manifestos, promisesFor('x'));
    expect(m.agreements).toEqual([]);
    expect(m.cardGroups.flatMap((g) => g.cards).every((c) => c.agreementSplits.length === 0)).toBe(
      true,
    );
    // The hero counts every promise in the term, whatever its source.
    expect(m.keyNumbers).toMatchObject({ promises: 4, raised: 2 });
  });

  it('scenario 3: a differently named agreement', () => {
    const m = buildStartModel(
      { roles, agreements: ['exempel'] },
      [agreementSource('exempel', 'Exempelavtalet')],
      promisesFor('exempel'),
    );
    expect(m.agreements[0]!.name).toBe('Exempelavtalet');
  });

  it('fails loudly when the term lists an unknown agreement', () => {
    expect(() => buildStartModel({ roles, agreements: ['saknas'] }, [], [])).toThrow(/saknas/);
  });

  it('splits expired promises by linked documents', () => {
    const m = buildStartModel({ roles, agreements: [] }, manifestos, [
      promise('valmanifest-2022-m', ['M'], 'expired', [{ kind: 'prop', designation: '1' }]),
      promise('valmanifest-2022-m', ['M'], 'expired'),
    ]);
    expect(m.keyNumbers.expired).toEqual({ withDocuments: 1, onlyAgainst: 0, withoutDocuments: 1 });
  });

  it('finds the previous finished term with promises', () => {
    const t = (id: string, promiseCount: number, rolesPending = false) => ({
      id,
      rolesPending,
      published: true,
      promiseCount,
      complete: false,
    });
    const terms = [t('2018-2022', 0), t('2022-2026', 5), t('2026-2030', 5)];
    expect(previousEndedTerm('2026-2030', terms)).toBe('2022-2026');
    expect(previousEndedTerm('2022-2026', terms)).toBeUndefined();
    // Not finished while the next government is still being formed.
    expect(
      previousEndedTerm('2026-2030', [t('2022-2026', 5), t('2026-2030', 5, true)]),
    ).toBeUndefined();
  });

  it('formats dates in Swedish', () => {
    expect(formatDate('2022-10-14')).toBe('14 oktober 2022');
  });
});

describe('start page source', () => {
  it('does not hardcode an agreement name', () => {
    for (const f of ['./start-page.ts', '../components/pages/StartPage.astro']) {
      const text = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(text).not.toMatch(/tidö|avtalet/i);
    }
  });
});

describe('latestDecisions', () => {
  const row = (id: string, date: string, over: Partial<DecisionRowData> = {}): DecisionRowData => ({
    id,
    title: id,
    date,
    committee: 'JuU',
    designation: `2023/24:${id}`,
    outcome: 'adopted',
    promises: 0,
    votes: 1,
    text: '',
    ...over,
  });
  const ids = (rows: DecisionRowData[]) => latestDecisions(rows).map((r) => r.id);

  it('takes the five newest, whatever their number of promises', () => {
    const rows = [
      row('a', '2024-01-01', { promises: 9 }),
      row('b', '2024-02-01'),
      row('c', '2024-03-01'),
      row('d', '2024-04-01'),
      row('e', '2024-05-01'),
      row('f', '2024-06-01'),
    ];
    expect(ids(rows)).toEqual(['f', 'e', 'd', 'c', 'b']);
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('orders one day by promises, then votes, then designation', () => {
    const rows = [
      row('a', '2024-01-01'),
      row('b', '2024-01-01', { votes: 2 }),
      row('c', '2024-01-01', { promises: 1, votes: 0 }),
      row('d', '2024-01-02'),
      row('e', '2024-01-01'),
    ];
    expect(ids(rows)).toEqual(['d', 'c', 'b', 'a', 'e']);
  });

  it('needs a recorded vote or a promise', () => {
    const rows = [
      row('a', '2024-01-01'),
      row('b', '2024-02-01', { votes: 0, promises: 1 }),
      row('c', '2024-03-01', { votes: 0 }),
    ];
    expect(ids(rows)).toEqual(['b', 'a']);
  });

  it('leaves out single budget areas but keeps the budget frame', () => {
    const rows = [
      row('a', '2024-12-01', { title: 'Statens budget 2025 – Rambeslutet' }),
      row('b', '2024-12-18', { title: 'Utgiftsområde 4 Rättsväsendet', promises: 3 }),
      row('c', '2024-12-02', { title: 'Indelning i utgiftsområden' }),
    ];
    expect(ids(rows)).toEqual(['c', 'a']);
  });

  it('is empty without a qualifying decision', () => {
    expect(ids([])).toEqual([]);
    expect(ids([row('a', '2024-01-01', { votes: 0 })])).toEqual([]);
  });
});
