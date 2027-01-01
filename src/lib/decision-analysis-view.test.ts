import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analysisView } from './decision-analysis-view';
import type { touchedPromises } from './decision-page';
import { decisionAnalysisBasis } from '@/schema/basis';
import { decisionSchema } from '@/schema/decision';
import type { DecisionAnalysis } from '@/schema/decision-text';

/** A decision as committed; the texts and promises are fixed, so a data run cannot break this. */
const mju5 = decisionSchema.parse(
  JSON.parse(readFileSync('src/data/2022-2026/decisions/2023-24-mju5.json', 'utf8')),
);
const promise = (id: string) => ({ promise: { id }, relevance: 'partial' });
const touched = {
  same: [promise('a')],
  against: [promise('b')],
} as unknown as ReturnType<typeof touchedPromises>;
const current: DecisionAnalysis = {
  meaning: { paragraphs: ['Ett.'], cites: ['HB0328', 'HB01MJU5'] },
  votes: { text: 'Två.' },
  opposition: { text: 'Tre.', cites: ['HB01MJU5'] },
  model: 'test',
  basis: decisionAnalysisBasis(mju5, [
    { id: 'a', relevance: 'partial', against: false },
    { id: 'b', relevance: 'partial', against: true },
  ]),
};

describe('analysisView', () => {
  it('shows a current Analys with its sections and cited documents', () => {
    const view = analysisView(mju5, { analysis: current }, touched)!;
    expect(view.sections.map((s) => s.title)).toEqual([
      'Vad beslutet betyder',
      'Löftena och rösterna',
      'Vad oppositionen vill i stället',
    ]);
    expect(view.sources).toEqual([
      {
        label: 'Proposition 2023/24:28',
        href: 'https://data.riksdagen.se/dokument/HB0328.html',
      },
      { label: 'Bet. 2023/24:MJU5', href: 'https://data.riksdagen.se/dokument/HB01MJU5.html' },
    ]);
  });

  it('names the betänkande when no section cites anything', () => {
    const analysis = { votes: current.votes, model: 'test', basis: current.basis };
    expect(analysisView(mju5, { analysis }, touched)!.sources.map((s) => s.label)).toEqual([
      'Bet. 2023/24:MJU5',
    ]);
  });

  it('titles the card with the first section that is there', () => {
    const view = analysisView(mju5, { analysis: { ...current, meaning: undefined } }, touched)!;
    expect(view.sections[0]!.title).toBe('Löftena och rösterna');
  });

  it('is absent without a record, an Analys or a section', () => {
    expect(analysisView(mju5, undefined, touched)).toBeUndefined();
    expect(analysisView(mju5, {}, touched)).toBeUndefined();
    const empty = { basis: current.basis, model: current.model };
    expect(analysisView(mju5, { analysis: empty }, touched)).toBeUndefined();
  });

  it('is hidden when the decision or its promises have changed', () => {
    const record = { analysis: current };
    expect(analysisView({ ...mju5, title: 'Annan' }, record, touched)).toBeUndefined();
    expect(analysisView(mju5, record, { same: touched.same, against: [] })).toBeUndefined();
  });
});
