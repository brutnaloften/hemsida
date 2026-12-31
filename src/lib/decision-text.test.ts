import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DECISION_OUTCOMES, type Decision, type DecisionPoint } from '@/schema/decision';
import {
  mainPointNote,
  moreVotesSummary,
  otherVoteSentence,
  quotedSummary,
  resultOf,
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
    expect(mainPointNote(mju5, undefined)).toContain('Rösterna finns längre ned');
  });

  it('says when a reservation wins', () => {
    expect(winnerNote({ ...mju5.points[0]!, winner: 'reservation', reservation: 2 })).toContain(
      'reservation 2',
    );
    expect(winnerNote(mju5.points[0])).toBeUndefined();
  });
});

describe('other votes', () => {
  it('names the counter-proposal and the abstentions', () => {
    expect(otherVoteSentence(mju5.points[1]!)).toBe(
      'Utskottets förslag vinner över motförslaget från Socialdemokraterna med 183 röster mot 92. Dessutom avstår 20 ledamöter.',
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
