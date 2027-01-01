import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decisionTextBasis } from '@/schema/basis';
import { DECISION_OUTCOMES, type Decision, type DecisionPoint } from '@/schema/decision';
import {
  decisionHeadline,
  decisionStep,
  mainPointNote,
  metaDescription,
  moreVotesSummary,
  otherVoteSentence,
  quotedSummary,
  resultOf,
  stanceLines,
  tableCaption,
  tallyNote,
  winnerNote,
} from './decision-text';

const load = (id: string): Decision =>
  JSON.parse(readFileSync(`src/data/2022-2026/decisions/${id}.json`, 'utf8'));
const mju5 = load('2023-24-mju5');
const ufou1 = load('2023-24-ufou1');

describe('result line', () => {
  it('has a present-tense label for every outcome', () => {
    for (const outcome of DECISION_OUTCOMES) {
      expect(resultOf({ outcome }).label).toMatch(/^Riksdagen (säger|ger|avslutar|avgör) /);
    }
  });

  it('says when the chamber decides without a vote', () => {
    const point: DecisionPoint = {
      punkt: 1,
      rubrik: 'X',
      kind: 'proposal',
      winner: 'committee',
      method: 'acclamation',
    };
    expect(mainPointNote(mju5, point)).toContain('utan omröstning');
  });

  it('points to the protocol for a missing special-rule vote, without a tally', () => {
    const note = mainPointNote(ufou1, ufou1.points[0]);
    expect(note).toContain('kammarens protokoll från den 18 juni 2024');
    expect(note).not.toMatch(/\d+ (ja|nej|mot)\b/);
  });

  it('says which points are voted on when no point decides a proposal', () => {
    expect(mainPointNote(mju5, undefined)).toBe('Partiernas röster i ärendet finns längre ned.');
  });

  it('says when a reservation wins', () => {
    expect(winnerNote({ ...mju5.points[0]!, winner: 'reservation', reservation: 2 })).toContain(
      'reservation 2',
    );
    expect(winnerNote(mju5.points[0])).toBeUndefined();
  });
});

describe('tallies', () => {
  const main = (d: Decision) => d.points.find((p) => p.punkt === d.main_point)!;

  it('give the numbers with the result when they are the result', () => {
    expect(decisionStep(mju5, main(mju5))).toBe('Riksdagen säger ja, 148 mot 147');
    expect(tallyNote(mju5, main(mju5))).toBeUndefined();
  });

  it('do not present a vote on the reasoning as a vote on the bill', () => {
    const sku22 = load('2022-23-sku22');
    const point = main(sku22);
    expect(point.vote!.about).toBe('reasoning');
    expect(decisionStep(sku22, point)).toBe('Riksdagen säger ja');
    expect(tallyNote(sku22, point)).toBeUndefined();
    expect(mainPointNote(sku22, point)).toContain('motiveringen');
    expect(tableCaption(point)).toContain(', motiveringen.');
  });

  it('explain a proposal that falls with more yes than no', () => {
    const sfu31 = JSON.parse(
      readFileSync('src/data/2022-2026/decisions/2025-26-sfu31.json', 'utf8'),
    ) as Decision;
    const point = main(sfu31);
    expect(decisionStep(sfu31, point)).toBe('Riksdagen avgör ärendet');
    const note = winnerNote(point, true)!;
    expect(note).toContain('kräver en särskild majoritet');
    expect(note).toContain('Andra delar av ärendet blir lag.');
    expect(note).not.toContain('säger nej');
  });

  it('say what a yes means when the committee proposes rejection', () => {
    const sku2 = load('2022-23-sku2');
    expect(tallyNote(sku2, main(sku2))).toContain('ett nej till förslaget');
  });
});

describe('metaDescription', () => {
  const withVotes = mju5;
  const without = { ...mju5, points: mju5.points.map((p) => ({ ...p, vote: undefined })) };
  const title = `”${mju5.title}”`;

  it.each([
    [withVotes, true, `Se hur partierna röstar om ${title} och vilka löften beslutet rör.`],
    [withVotes, false, `Se hur partierna röstar om ${title}.`],
    [without, true, `Se vilka löften beslutet om ${title} rör.`],
    [without, false, `Beslutet gäller ${title}.`],
  ])('promises only what the page shows (%#)', (d, promises, second) => {
    expect(metaDescription(d, undefined, promises)).toBe(`Riksdagen säger ja. ${second}`);
  });
});

describe('other votes', () => {
  it('names the counter-proposal and the abstentions', () => {
    expect(otherVoteSentence(mju5.points[1]!)).toBe(
      'Utskottets förslag vinner över motförslaget från Socialdemokraterna med 183 röster mot 92. Dessutom avstår 20 ledamöter.',
    );
  });

  it('says the counts in a sentence when no side can be named', () => {
    const point = { ...mju5.points[0]!, winner: 'other' as const };
    expect(otherVoteSentence(point)).toBe(
      'Ett annat förslag vinner över utskottets. Av ledamöterna röstar 148 ja till utskottets förslag och 147 nej.',
    );
  });

  it('never opens with a digit', () => {
    expect(moreVotesSummary(2, true)).toBe('Två omröstningar till i ärendet');
    expect(moreVotesSummary(30, true)).toBe('Fler omröstningar i ärendet (30)');
  });
});

describe('quotedSummary', () => {
  it('leaves out the sentence that only says yes to the proposal', () => {
    const { paragraphs, omitted } = quotedSummary(mju5);
    expect(omitted).toBe(true);
    expect(paragraphs).toEqual(mju5.summary.slice(1));
  });

  it('keeps the rest of the first paragraph and drops the page text around the summary', () => {
    const { paragraphs, omitted } = quotedSummary(ufou1);
    expect(omitted).toBe(true);
    expect(paragraphs[0]).toMatch(/^Avtalet är ett så kallat/);
    expect(paragraphs.join(' ')).not.toContain('Så röstade partierna');
  });

  const summary = (first: string, outcome: Decision['outcome'] = 'adopted') =>
    quotedSummary({ summary: [first, 'Mer.'], outcome });

  it.each([
    'Riksdagen sa ja till regeringens förslag om att uppgifter ska samlas in.',
    'Riksdagen sa ja till ett mer omfattande utreseförbud för barn och unga.',
    'Riksdagen sa nej till cirka 80 förslag i motioner om kultur.',
    'Regeringen har lämnat en skrivelse.',
  ])('keeps a sentence that says more: %s', (first) => {
    expect(summary(first).omitted).toBe(false);
  });

  it('keeps a sentence the result line does not say', () => {
    expect(summary('Riksdagen sa ja till regeringens förslag.', 'partly').omitted).toBe(false);
    expect(summary('Riksdagen sa nej till regeringens förslag.', 'rejected').omitted).toBe(true);
  });

  it('never empties a summary', () => {
    const d = {
      summary: ['Riksdagen sa ja till regeringens förslag.'],
      outcome: 'adopted',
    } as const;
    expect(quotedSummary({ ...d, summary: [...d.summary] }).omitted).toBe(false);
  });

  it('does not split at an abbreviation', () => {
    const { paragraphs, omitted } = summary(
      'Riksdagen sa ja till regeringens förslag om ändringar i bl.a. Polislagen. Sedan.',
    );
    expect(omitted).toBe(true);
    expect(paragraphs[0]).toBe('Sedan.');
  });
});

describe('stanceLines', () => {
  const votes = (stances: [string, 'yes' | 'no' | 'abstain'][]) =>
    stances.map(([party, stance]) => ({ party, stance }));

  it('says "Löftets partier" when all of several are on one side', () => {
    const all = votes([
      ['M', 'yes'],
      ['L', 'yes'],
    ]);
    expect(stanceLines(all, 2, true)).toEqual(['Löftets partier röstar ja']);
  });

  it("names the parties on another promise's card", () => {
    const all = votes([
      ['M', 'yes'],
      ['L', 'yes'],
    ]);
    expect(stanceLines(all, 2, false)).toEqual(['Moderaterna och Liberalerna röstar ja']);
  });

  it('names a single party, parties with a recorded vote, and each side when they differ', () => {
    expect(stanceLines(votes([['M', 'no']]), 1, true)).toEqual(['Moderaterna röstar nej']);
    expect(stanceLines(votes([['M', 'yes']]), 2, true)).toEqual(['Moderaterna röstar ja']);
    const split = votes([
      ['M', 'yes'],
      ['L', 'abstain'],
    ]);
    expect(stanceLines(split, 2, true)).toEqual([
      'Moderaterna röstar ja',
      'Liberalerna avstår från att rösta',
    ]);
    expect(stanceLines([], 2, true)).toEqual([]);
  });
});

describe('the headline accessor', () => {
  const record = {
    headline: {
      present: 'Riksdagen sänker',
      past: 'Riksdagen sänkte',
      basis: decisionTextBasis(mju5),
      model: 'm',
    },
  };

  it('is present until the decision has ended', () => {
    expect(decisionHeadline(mju5, record, 'current')).toBe('Riksdagen sänker');
    expect(decisionHeadline(mju5, record, 'amended')).toBe('Riksdagen sänker');
    expect(decisionHeadline(mju5, record, 'ended')).toBe('Riksdagen sänkte');
  });

  it('is nothing without a text written from the decision as it is', () => {
    expect(decisionHeadline(mju5, undefined, 'current')).toBeUndefined();
    const changed = { ...mju5, summary: [...mju5.summary, 'Mer.'] };
    expect(decisionHeadline(changed, record, 'current')).toBeUndefined();
  });
});
