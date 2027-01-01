import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Decision, DecisionPoint, VoteRow } from '@/schema/decision';
import { decisionRow } from './decision-list';
import {
  listCountSentence,
  listDescription,
  resultOf,
  touchedLine,
  YES_MEANS,
  chamberStatement,
} from './decision-text';
import { orderedParties } from './decision-page';

const vote = (rows: { M: VoteRow; S: VoteRow }, about: 'decision' | 'reasoning' = 'decision') => ({
  about,
  against: [],
  parties: rows,
  totals: [0, 1, 2, 3].map((i) => rows.M[i]! + rows.S[i]!) as VoteRow,
});

const point = (patch: Partial<DecisionPoint>): DecisionPoint => ({
  punkt: 1,
  rubrik: 'Lagförslaget',
  kind: 'proposal',
  winner: 'committee',
  method: 'acclamation',
  ...patch,
});

const decision = (patch: Partial<Decision>): Decision => ({
  id: '2023-24-juu1',
  term: '2022-2026',
  dok_id: 'HB01JuU1',
  rm: '2023/24',
  beteckning: 'JuU1',
  title: 'Titel',
  committee: 'JuU',
  date: '2023-11-30',
  published: '2023-11-23',
  outcome: 'adopted',
  summary: [],
  proposals: [],
  laws: [],
  points: [point({})],
  main_point: 1,
  motions: [],
  ...patch,
});

const parties = orderedParties(undefined);
const row = (d: Decision) => decisionRow(d, parties, new Map(), new Map());

describe('decisionRow', () => {
  it('is quiet when every point is decided without a vote', () => {
    expect(row(decision({}))).toMatchObject({ quiet: true, votes: 0, promises: 0 });
    expect(row(decision({ points: [point({ method: 'unknown' })] })).quiet).toBeUndefined();
  });

  it('has the main vote with its sides', () => {
    const points = [point({ method: 'vote', vote: vote({ M: [10, 0, 0, 0], S: [0, 8, 0, 1] }) })];
    const r = row(decision({ points }));
    expect(r).toMatchObject({ totals: [10, 8, 0, 1], votes: 1, split: true });
    expect(r.sides).toEqual([['M'], ['S'], []]);
    expect(r.note).toBeUndefined();
  });

  it('does not promote another vote to the main one', () => {
    const points = [
      point({}),
      point({
        punkt: 2,
        method: 'vote',
        vote: vote({ M: [10, 0, 0, 0], S: [9, 0, 0, 0] }),
      }),
    ];
    const r = row(decision({ points }));
    expect(r.totals).toBeUndefined();
    expect(r.votes).toBe(1);
    expect(r.quiet).toBeUndefined();
    expect(r.split).toBeUndefined();
  });

  it('says what a yes means when it is not the result', () => {
    const points = [point({ method: 'vote', vote: vote({ M: [10, 0, 0, 0], S: [0, 8, 0, 0] }) })];
    expect(row(decision({ points, outcome: 'rejected' })).note).toContain('Utskottet föreslår nej');
    const reasoning = [
      point({
        method: 'vote',
        vote: vote({ M: [10, 0, 0, 0], S: [0, 8, 0, 0] }, 'reasoning'),
      }),
    ];
    expect(row(decision({ points: reasoning })).note).toBe('Omröstningen gäller motiveringen.');
  });

  it('says that a yes is to the committee on a part yes', () => {
    const points = [point({ method: 'vote', vote: vote({ M: [10, 0, 0, 0], S: [0, 8, 0, 0] }) })];
    expect(row(decision({ points, outcome: 'partly' })).note).toBe(YES_MEANS);
    const lost = [{ ...points[0]!, winner: 'reservation' as const }];
    const note = row(decision({ points: lost, outcome: 'partly' })).note;
    expect(note).toContain(YES_MEANS);
    expect(note).toContain('går emot utskottet');
  });

  it('counts the promises that cite the betänkande', () => {
    const promise = {
      id: 'p',
      title: 'P',
      parties: ['M' as const],
      roles: {},
      verdict: { value: 'unassessed' as const, reasoning: '', date: '2023-01-01', history: [] },
      evidence: [],
    };
    const index = new Map([
      ['HB01JuU1', [{ promise, kind: 'bet' as const, relevance: 'contradicts' as const }]],
    ]);
    expect(decisionRow(decision({}), parties, index, new Map()).promises).toBe(1);
  });
});

describe('list texts', () => {
  it('is true for every count', () => {
    expect(listCountSentence({ total: 1, withPromises: 0 })).toBe(
      'Beslutet har inget kopplat löfte.',
    );
    expect(listCountSentence({ total: 1, withPromises: 1 })).toBe('Beslutet rör minst ett löfte.');
    expect(listCountSentence({ total: 8, withPromises: 0 })).toBe(
      'Inget av de 8 besluten har ett kopplat löfte.',
    );
    expect(listCountSentence({ total: 8, withPromises: 1 })).toBe(
      'Ett av 8 beslut rör minst ett löfte.',
    );
    expect(listCountSentence({ total: 8, withPromises: 3 })).toBe(
      'Av 8 beslut rör 3 minst ett löfte.',
    );
    expect(listDescription('2018–2022', { total: 0, withPromises: 0 })).toBe(
      'Vi har inte lagt in besluten från mandatperioden 2018–2022 ännu.',
    );
    expect(listDescription('2026–2030', { total: 8, withPromises: 0 })).toBe(
      'Se vad riksdagen beslutar 2026–2030 och hur partierna röstar.',
    );
    expect(touchedLine(0)).toBeUndefined();
    expect(touchedLine(1)).toBe('Rör 1 löfte');
    expect(touchedLine(2)).toBe('Rör 2 löften');
  });
});

describe('decisionRow on a chamber vote', () => {
  const chamber = (id: string, term: string): Decision =>
    JSON.parse(
      readFileSync(new URL(`../data/${term}/decisions/${id}.json`, import.meta.url), 'utf8'),
    );
  const row = (d: Decision) => decisionRow(d, orderedParties(undefined), new Map(), new Map());

  it('says the 175 rule where more vote against what is carried', () => {
    const r = row(chamber('2026-27-statsminister1130', '2026-2030'));
    expect(r.note).toContain('175');
    expect(r.designation).toBe('prot. 2026/27:25');
    expect(resultOf(r).label).toBe('Riksdagen säger ja till förslaget');
  });

  it('leaves the rule out where the tally says the result', () => {
    expect(row(chamber('2022-23-statsminister1017', '2022-2026')).note).toBeUndefined();
  });
});

describe('chamberStatement', () => {
  const vote = (term: string, id: string): Decision =>
    JSON.parse(
      readFileSync(new URL(`../data/${term}/decisions/${id}.json`, import.meta.url), 'utf8'),
    );

  it('is written in the present tense from the figures', () => {
    expect(chamberStatement(vote('2026-2030', '2026-27-statsminister1015'))).toBe(
      'Riksdagen säger nej till talmannens förslag att Magdalena Andersson (S) ska bli statsminister. I omröstningen röstar 248 ledamöter nej, och det räcker med 175 för att stoppa förslaget.',
    );
    expect(chamberStatement(vote('2018-2022', '2020-21-misstroende0621'))).toContain(
      'entledigar talmannen statsministern',
    );
  });
});
