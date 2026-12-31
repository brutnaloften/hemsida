import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  agreementSplitText,
  buildStartModel,
  formatDate,
  mostLinkedDecisions,
  previousEndedTerm,
  type SourceInfo,
  type StartPromise,
} from './start-page';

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
    expect(m.keyNumbers).toMatchObject({ promises: 4, parties: 8, assessed: 2 });
    expect(m.agreements).toMatchObject([{ name: 'Tidöavtalet', points: 1 }]);
    expect(m.roleGroups.map((g) => g.parties)).toEqual([
      ['M', 'KD', 'L'],
      ['SD'],
      ['S', 'V', 'C', 'MP'],
    ]);
    const cards = m.cardGroups.flatMap((g) => g.cards);
    const mCard = cards.find((c) => c.party === 'M')!;
    expect(mCard.promises).toBe(2);
    expect(mCard.assessed).toBe(1);
    expect(mCard.verdicts.unassessed).toBe(1);
    expect(m.keyNumbers.verdicts.unassessed).toBe(2);
    // The agreement point is not a vallöfte, but is reported per party behind it.
    expect(mCard.agreementPoints).toMatchObject([{ points: 1, assessed: 1 }]);
    expect(cards.find((c) => c.party === 'S')!.agreementPoints).toEqual([]);
    expect(agreementSplitText(mCard.agreementSplits[0]!.counts)).toBe('1 med · 1 saknas');
    expect(cards.find((c) => c.party === 'S')!.agreementSplits).toEqual([]);
  });

  it('scenario 2: no agreement, so no agreement data at all', () => {
    const m = buildStartModel({ roles, agreements: [] }, manifestos, promisesFor('x'));
    expect(m.agreements).toEqual([]);
    expect(m.cardGroups.flatMap((g) => g.cards).every((c) => c.agreementSplits.length === 0)).toBe(
      true,
    );
    // The hero counts every promise in the term, whatever its source.
    expect(m.keyNumbers).toMatchObject({ promises: 4, assessed: 2 });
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
    expect(m.keyNumbers.expired).toEqual({ withDocuments: 1, withoutDocuments: 1 });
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

describe('mostLinkedDecisions', () => {
  const row = (id: string, promises: number, date = '2024-01-01') => ({
    id,
    title: id,
    date,
    committee: 'JuU',
    designation: `2023/24:${id}`,
    outcome: 'adopted' as const,
    promises,
    votes: 0,
    text: '',
  });
  const ids = (rows: ReturnType<typeof row>[]) => mostLinkedDecisions(rows).map((r) => r.id);

  it('takes the three with the most promises, newest first on ties', () => {
    const rows = [
      row('a', 1, '2025-01-01'),
      row('b', 5),
      row('c', 2, '2023-01-01'),
      row('d', 2, '2024-05-01'),
      row('e', 0, '2026-01-01'),
    ];
    expect(ids(rows)).toEqual(['b', 'd', 'c']);
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('is empty with fewer than three linked decisions', () => {
    expect(ids([])).toEqual([]);
    expect(ids([row('a', 3), row('b', 1), row('c', 0)])).toEqual([]);
  });
});
