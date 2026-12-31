import { describe, expect, it } from 'vitest';
import { isPending, lostMotionContent, parseMotion, selectCandidates } from './motions.ts';

const yrkande = (nummer: string, kammaren = 'Avslag') => ({
  nummer,
  lydelse: `Riksdagen avsl&#229;r yrkande ${nummer}.`,
  lydelse2: '',
  utskottet: 'Avslag',
  kammaren,
  behandlas_i: '2023/24:MJU5',
});

/** Trimmed from the live response for HB022761; one signer and one yrkande come as bare objects. */
const status = (over: { subtyp?: string; forslag?: unknown; intressent?: unknown } = {}) => ({
  dokumentstatus: {
    dokument: {
      dok_id: 'HB022761',
      rm: '2023/24',
      beteckning: '2761',
      subtyp: over.subtyp ?? 'Kommittémotion',
      titel: 'med anledning av prop. 2023/24:28',
      subtitel: 'av Anna-Caren Sätherberg (S)',
      organ: 'MJU',
      datum: '2023-11-01 00:00:00',
    },
    dokforslag: { forslag: over.forslag ?? ['1', '2', '3', '4', '5'].map((n) => yrkande(n)) },
    dokintressent: {
      intressent: over.intressent ?? {
        namn: 'Anna-Caren Sätherberg',
        partibet: 'S',
        roll: 'undertecknare',
      },
    },
    dokuppgift: { uppgift: { kod: 'motgrund', text: 'Proposition 2023/24:28' } },
  },
});

describe('parseMotion', () => {
  it('reads the yrkanden, kind and signers', () => {
    const m = parseMotion(status())!;
    expect(m).toMatchObject({
      id: '2023-24-2761',
      term: '2022-2026',
      kind: 'committee',
      filed: '2023-11-01',
      by: 'Anna-Caren Sätherberg (S)',
      signers: [{ name: 'Anna-Caren Sätherberg', party: 'S' }],
      answers: 'Proposition 2023/24:28',
    });
    expect(m.yrkanden).toHaveLength(5);
    expect(m.yrkanden.every((y) => y.chamber === 'Avslag')).toBe(true);
    expect(m.yrkanden[0]!.text).toBe('Riksdagen avslår yrkande 1.');
  });

  it('takes a single yrkande as an object and an array of signers', () => {
    const m = parseMotion(
      status({
        subtyp: 'Partimotion',
        forslag: yrkande('1', ''),
        intressent: [
          { namn: 'A', partibet: 'S', roll: 'undertecknare' },
          { namn: 'B', partibet: '-', roll: 'undertecknare' },
        ],
      }),
    )!;
    expect(m.kind).toBe('party');
    expect(m.yrkanden).toMatchObject([{ chamber: null }]);
    expect(m.signers.map((s) => s.party)).toEqual(['S', null]);
  });

  it('gives no page to an individual member', () => {
    expect(parseMotion(status({ subtyp: 'Enskild motion' }))).toBeNull();
  });
});

describe('refresh', () => {
  const done = parseMotion(status())!;
  const open = parseMotion(status({ forslag: yrkande('1', '') }))!;

  it('refetches a motion that awaits an answer, but not for ever', () => {
    expect(isPending(done, '2023-12-01')).toBe(false);
    expect(isPending(open, '2023-12-01')).toBe(true);
    expect(isPending(open, '2026-12-01')).toBe(false);
  });

  it('notices a response with less than the file', () => {
    expect(lostMotionContent(done, open)).toEqual([]);
    expect(lostMotionContent(open, done)).toContain('yrkanden 5 -> 1');
  });
});

describe('selectCandidates', () => {
  const motion = (dok_id: string, number: string, points: number[]) => ({
    dok_id,
    designation: `2023/24:${number}`,
    by: '',
    party: null,
    points,
  });
  const decision = {
    date: '2023-11-30',
    points: [
      { punkt: 1, method: 'vote' as const },
      { punkt: 2, method: 'acclamation' as const },
    ],
    motions: [motion('A', '1', [1]), motion('B', '2', [2]), motion('C', '3', [])],
  };
  const evidence = (dok_id: string, designation: string) => ({ kind: 'mot', dok_id, designation });

  it('takes evidence motions and motions answered in a point with a vote', () => {
    const { candidates, outsideTerms } = selectCandidates(
      [decision] as never,
      [{ evidence: [evidence('C', 'Mot. 2023/24:3'), evidence('D', 'Mot. 2021/22:4')] }] as never,
      new Set(['2022-2026']),
    );
    expect(candidates.map((c) => [c.dok_id, c.evidence, c.decided])).toEqual([
      ['A', false, '2023-11-30'],
      ['C', true, null],
    ]);
    expect(outsideTerms).toEqual(['2021/22:4 (D)']);
  });
});
