import { describe, expect, it } from 'vitest';
import type { Decision } from '../schema.ts';
import { partiesIn, pastClaims, sectionProblems, voteNumberProblems } from './checks.ts';

const vote = {
  punkt: 1,
  vote: {
    about: 'decision',
    against: ['S'],
    parties: { S: [0, 92, 0, 15], L: [12, 0, 0, 4], C: [0, 0, 20, 4] },
    totals: [148, 147, 0, 54],
  },
};
const d = {
  title: 'Sänkning av reduktionsplikten',
  summary: [],
  date: '2023-11-30',
  points: [vote],
} as unknown as Decision;

describe('pastClaims', () => {
  it('flags what the riksdag or a party does in this decision told in the past', () => {
    for (const s of [
      'Riksdagen sänkte kravet till 6 procent.',
      'Liberalerna röstade ja.',
      'Därför röstade L för lagen.',
      'Förslaget gick igenom med en rösts marginal.',
    ]) {
      expect(pastClaims(s, '2023-11-30'), s).toHaveLength(1);
    }
  });

  it('allows the present, and a past background', () => {
    for (const s of [
      'Riksdagen sänker kravet till 6 procent.',
      'Liberalerna har lovat att inblandningen ska fortsätta.',
      'Riksdagen beslutade om nivåerna 2021.',
      'Tidigare ville Liberalerna höja kravet.',
    ]) {
      expect(pastClaims(s, '2023-11-30'), s).toEqual([]);
    }
  });
});

describe('voteNumberProblems', () => {
  it('accepts the figures of the decision file', () => {
    expect(
      voteNumberProblems(
        'Det går igenom med 148 röster mot 147, en rösts marginal. Partiets 20 ledamöter avstår.',
        d,
      ),
    ).toEqual([]);
  });

  it('refuses other figures', () => {
    expect(voteNumberProblems('Det går igenom med 149 röster mot 147.', d)).toHaveLength(1);
    expect(voteNumberProblems('Med tre rösters marginal.', d)).toHaveLength(1);
    expect(voteNumberProblems('Förslaget får 150 ja.', d)).toHaveLength(1);
  });
});

describe('sectionProblems', () => {
  const base = { kind: 'votes', decision: d } as const;

  it('refuses a party with no part, a hedge, a digit first and an unknown figure', () => {
    expect(partiesIn('Socialdemokraterna och C, men m.fl.')).toEqual(['S', 'C']);
    const problems = sectionProblems({
      ...base,
      text: '12 ledamöter avgör kanske frågan för Moderaterna, som får 4,5 miljarder.',
      allowedParties: new Set(['L']),
      sources: ['12'],
    }).join('\n');
    expect(problems).toContain('names a party with no part here: M');
    expect(problems).toContain('"kanske"');
    expect(problems).toContain('starts with a digit');
    expect(problems).toContain('figure 4,5');
  });

  it('passes a plain paragraph', () => {
    expect(
      sectionProblems({
        ...base,
        text: 'Beslutet hänger på Liberalernas 12 ja-röster.',
        allowedParties: new Set(['L']),
        sources: ['12'],
      }),
    ).toEqual([]);
  });
});

describe('sectionProblems, dating', () => {
  it('refuses words that date the text to when it was written', () => {
    for (const text of ['Partiet vill behålla dagens inblandning.', 'Det gäller innevarande år.']) {
      const out = sectionProblems({ kind: 'opposition', text, decision: d });
      expect(out.join(' '), text).toContain('dates itself');
    }
  });
});

describe('sectionProblems, AI', () => {
  const text = 'Sverige får beräkningskraft från AI-gigafabriker.';
  const banned = (decision: Decision) =>
    sectionProblems({ kind: 'meaning', text, decision }).filter((p) => p.includes('"AI"'));

  it('allows the word only when the decision is about AI', () => {
    expect(banned(d)).toHaveLength(1);
    expect(banned({ ...d, summary: ['En satsning på AI-infrastruktur.'] })).toEqual([]);
  });
});
