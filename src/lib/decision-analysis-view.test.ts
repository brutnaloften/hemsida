import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analysisView } from './decision-analysis-view';
import {
  buildPromiseIndex,
  countHandlers,
  touchedPromises,
  type LinkedPromiseData,
} from './decision-page';
import { decisionAnalysisBasis } from '@/schema/basis';
import { decisionSchema } from '@/schema/decision';
import { decisionTextSchema, type DecisionAnalysis } from '@/schema/decision-text';

const dir = 'src/data/2022-2026';
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const decisions = readdirSync(`${dir}/decisions`).map((f) =>
  decisionSchema.parse(json(`${dir}/decisions/${f}`)),
);
const index = buildPromiseIndex(
  readdirSync(`${dir}/promises`).map((f) => ({
    evidence: [],
    ...(json(`${dir}/promises/${f}`) as Omit<LinkedPromiseData, 'evidence'>),
  })),
);
const mju5 = decisions.find((d) => d.id === '2023-24-mju5')!;
const touched = touchedPromises(mju5, index, countHandlers(decisions));
const record = decisionTextSchema.parse(json(`${dir}/decision-texts/2023-24-mju5.json`));
const stored = record.analysis!;
/** The stored text with the basis of the data as it is today, so the test outlives new evidence. */
const current: DecisionAnalysis = {
  ...stored,
  basis: decisionAnalysisBasis(mju5, [
    ...touched.same.map((t) => ({ id: t.promise.id, relevance: t.relevance, against: false })),
    ...touched.against.map((t) => ({ id: t.promise.id, relevance: t.relevance, against: true })),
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
