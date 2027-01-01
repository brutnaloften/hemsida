import { describe, expect, it } from 'vitest';
import type { DecisionMaterial } from './material.ts';
import { writeAnalysisFor, type Send } from './write.ts';

const m = {
  decision: {
    title: 'Beslut',
    date: '2023-11-30',
    dok_id: 'B1',
    summary: [],
    laws: [],
    points: [],
    proposals: [],
    motions: [],
    main_point: null,
  },
  linked: [],
  documents: [{ id: 'B1', kind: 'bet', label: 'Bet.', fullText: 'text' }],
  opposing: [],
  prompt: '',
} as unknown as DecisionMaterial;

describe('writeAnalysisFor', () => {
  it('drops the second meaning paragraph with the first', async () => {
    const outputs: unknown[] = [
      {
        meaning_1: 'Reglerna ändras.',
        meaning_2: 'Ärendena blir få.',
        meaning_cites: ['B1'],
        votes: '',
        opposition: '',
        opposition_cites: [],
      },
      {
        results: ['meaning_1', 'meaning_2'].map((key) => ({
          key,
          reason: 'r',
          unsupported: key === 'meaning_1' ? 'yes' : 'no',
          omission: 'no',
          unrelated: 'no',
          obvious: 'no',
          verdict: key === 'meaning_1' ? 'drop' : 'keep',
        })),
      },
    ];
    const send: Send = async (_, parse) => parse(outputs.shift());
    const out = await writeAnalysisFor(m, send, { write: 'w', check: 'c' });
    expect(out?.analysis.meaning).toBeUndefined();
    expect(out?.dropped).toHaveLength(2);
  });

  it("keeps the second paragraph of a chamber vote, the parties' reasons", async () => {
    const chamber = {
      ...m,
      decision: { ...m.decision, chamber_vote: { kind: 'no_confidence' } },
    } as unknown as DecisionMaterial;
    const outputs: unknown[] = [
      {
        meaning_1: 'Förslaget faller.',
        meaning_2: 'Partiet vill ha en ny regering.',
        meaning_cites: ['B1'],
        votes: '',
        opposition: '',
        opposition_cites: [],
      },
      {
        results: ['meaning_1', 'meaning_2'].map((key) => ({
          key,
          reason: 'r',
          unsupported: key === 'meaning_1' ? 'yes' : 'no',
          omission: 'no',
          unrelated: 'no',
          obvious: 'no',
          verdict: key === 'meaning_1' ? 'drop' : 'keep',
        })),
      },
    ];
    const send: Send = async (_, parse) => parse(outputs.shift());
    const out = await writeAnalysisFor(chamber, send, { write: 'w', check: 'c' });
    expect(out?.analysis.meaning?.paragraphs).toEqual(['Partiet vill ha en ny regering.']);
    expect(out?.dropped).toHaveLength(1);
  });
});
