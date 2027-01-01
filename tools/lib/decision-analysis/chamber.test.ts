import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Decision } from '../schema.ts';
import { voteNumberProblems } from './checks.ts';
import { selectDecisions, type AnalysisData } from './data.ts';
import { decisionMaterial } from './material.ts';
import { CHAMBER_WRITE_INSTRUCTIONS, writeRequest } from './prompt.ts';

const vote: Decision = JSON.parse(
  readFileSync(
    new URL(
      '../../../src/data/2026-2030/decisions/2026-27-statsminister1130.json',
      import.meta.url,
    ),
    'utf8',
  ),
);

describe('the Analys of a chamber vote', () => {
  it('is selected without a linked promise', () => {
    const data: AnalysisData = {
      decisions: [vote],
      linked: new Map(),
      texts: new Map(),
      governing: new Map(),
    };
    expect(selectDecisions(data, {})).toEqual([vote]);
  });

  it('is written from the protocol item, and skipped without one', async () => {
    const none = async () => null;
    const m = await decisionMaterial(vote, [], none, new Set(), async () => [
      'Talmannen konstaterade att riksdagen utsett statsministern.',
    ]);
    if ('missing' in m) throw new Error('no protocol');
    expect(m.documents).toMatchObject([{ id: vote.dok_id, kind: 'prot' }]);
    expect(m.prompt).toContain('riksdagen säger ja till förslaget');
    expect(writeRequest(m, 'x').instructions).toBe(CHAMBER_WRITE_INSTRUCTIONS);
    expect(await decisionMaterial(vote, [], none, new Set(), async () => undefined)).toEqual({
      missing: [vote.dok_id],
    });
  });
});

describe('the figures of a chamber vote', () => {
  it('lets the text state the 175 rule, and still refuses a count no vote has', () => {
    expect(voteNumberProblems('Förslaget faller bara om 175 röstar nej.', vote)).toEqual([]);
    expect(voteNumberProblems('Förslaget får 180 nej.', vote)).toEqual(['no vote row has 180 nej']);
  });
});
