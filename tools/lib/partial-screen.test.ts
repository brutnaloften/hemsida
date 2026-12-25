import { describe, expect, it } from 'vitest';
import { evalFileSchema } from '../../src/schema/eval.ts';
import { flaggedPairs, partialEvidencePairs } from './partial-screen.ts';
import { promiseSchema } from './schema.ts';

const doc = (kind: string, dok_id: string, relevance: 'full' | 'partial' | 'contradicts') => ({
  kind,
  dok_id,
  designation: `D ${dok_id}`,
  title: `T ${dok_id}`,
  date: '2024-03-01',
  url: `https://data.riksdagen.se/dokument/${dok_id}.html`,
  relevance,
  note: null,
});
const promise = promiseSchema.parse({
  id: 'val2022-m-x',
  term: '2022-2026',
  title: 'X',
  description: 'Beskrivning',
  source: { id: 'valmanifest-2022-m', quote: 'citat' },
  parties: ['M'],
  roles: { M: 'government' },
  type: 'other_action',
  area: 'Skola och utbildning',
  evidence: [
    doc('prop', 'P1', 'partial'),
    doc('bet', 'B1', 'partial'),
    doc('bet', 'B2', 'full'),
    doc('sou', 'S1', 'contradicts'),
    doc('mot', 'M1', 'partial'),
    doc('prop', 'P2', 'partial'),
  ],
  verdict: { value: 'in_progress', assessedBy: 'ai', reasoning: 'Text.', date: '2026-01-01' },
});

describe('partialEvidencePairs', () => {
  it('keeps only partial entries of the chosen kinds with cached text', () => {
    const { file, noText } = partialEvidencePairs(
      '2022-2026',
      [promise],
      new Set(['prop', 'bet', 'sou']),
      (id) => id !== 'P2',
    );
    expect(evalFileSchema.parse(file).pairs.map((p) => p.id)).toEqual([
      'val2022-m-x::P1',
      'val2022-m-x::B1',
    ]);
    expect(noText).toEqual(['val2022-m-x::P2']);
    expect(file.pairs[0]).toMatchObject({
      promise_title: 'X',
      promise_quote: 'citat',
      document_type: 'prop',
      label: null,
    });
  });
});

describe('flaggedPairs', () => {
  it('keeps the pairs the screen judged no_match', () => {
    const { file } = partialEvidencePairs('2022-2026', [promise], new Set(['prop', 'bet']));
    const out = flaggedPairs(file, [
      { pair_id: 'val2022-m-x::P1', judgement: { label: 'partial' } },
      { pair_id: 'val2022-m-x::B1', judgement: { label: 'no_match' } },
    ]);
    expect(out.pairs.map((p) => p.id)).toEqual(['val2022-m-x::B1']);
  });
});
