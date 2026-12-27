import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { promiseSchema, type PromiseRecord, type RiksdagEvidence } from '@/schema/promise';
import type { Analysis } from '@/schema/analysis';
import {
  analysisSections,
  analysisState,
  effectsLead,
  firstSentence,
  ideologyReadings,
  unconnectedLine,
  linkCardSummary,
  perspectivePairs,
} from '@/lib/analysis-view';
import { analysisTitle } from '@/lib/seo';
import { analysisPath } from '@/lib/timeline';

const elskatt = (): PromiseRecord =>
  promiseSchema.parse(
    JSON.parse(
      readFileSync(new URL('./fixtures/progress-analysis-promise.json', import.meta.url), 'utf8'),
    ),
  );

describe('analysisState', () => {
  it('tells current, stale and missing apart', () => {
    const p = elskatt();
    expect(analysisState(p)).toBe('current');
    expect(analysisState({ ...p, verdict: { ...p.verdict, value: 'broken' } })).toBe('stale');
    const { analysis: _, ...none } = p;
    expect(analysisState(none as PromiseRecord)).toBe('none');
  });
});

describe('link card and sections', () => {
  const a = elskatt().analysis!;
  it('lists the sections in page order', () => {
    expect(analysisSections(a)).toEqual(['meaning', 'perspectives', 'effects', 'ideology']);
  });
  it('names only the sections the page has', () => {
    expect(linkCardSummary(a)).toBe(
      'Vad det betyder, perspektiv, kostnad och effekter samt ideologiska perspektiv.',
    );
    const { effects: _, ...noEffects } = a;
    expect(linkCardSummary(noEffects as Analysis)).toBe(
      'Vad det betyder, perspektiv och ideologiska perspektiv.',
    );
    const { ideology: _n, ...noIdeology } = a;
    expect(linkCardSummary(noIdeology as Analysis)).toBe(
      'Vad det betyder, perspektiv samt kostnad och effekter.',
    );
    const { perspectives: _p, effects: _e, ideology: _i, ...meaningOnly } = a;
    expect(linkCardSummary(meaningOnly as Analysis)).toBe('Vad det betyder.');
  });
});

describe('perspectivePairs', () => {
  it('keeps the pair order and marks a missing execution side', () => {
    const pairs = perspectivePairs(elskatt().analysis!.perspectives!, (id) => ({ label: id }));
    expect(pairs.map((p) => p.title)).toEqual(['Om löftet', 'Om genomförandet']);
    expect(pairs[1]!.sides.map((s) => s.key)).toEqual(['negative']);
    expect(pairs[1]!.missing).toEqual([
      'Dokumenten ger inget underlag för ett positivt perspektiv.',
    ]);
    expect(pairs[0]!.sides[1]!.quote?.label).toBe('HE0334');
  });
});

describe('small helpers', () => {
  it('names who made the impact assessment', () => {
    const doc = (kind: string, designation: string) => ({ kind, designation }) as RiksdagEvidence;
    expect(effectsLead(doc('prop', 'Prop. 2026/27:17'))).toBe(
      'Ur regeringens konsekvensanalys i prop. 2026/27:17.',
    );
    expect(effectsLead(doc('sou', 'SOU 2026:62'))).toBe(
      'Ur utredningens konsekvensanalys i SOU 2026:62.',
    );
    expect(effectsLead(doc('ds', 'Ds 2026:5'))).toBe(
      'Ur promemorians konsekvensanalys i Ds 2026:5.',
    );
    expect(effectsLead(undefined)).toBeUndefined();
  });
  it('takes the first sentence', () => {
    expect(firstSentence('Löftet gäller elskatten. Regeringen föreslår 36,0 öre.')).toBe(
      'Löftet gäller elskatten.',
    );
  });
  it('builds the path and title', () => {
    expect(analysisPath('x')).toBe('lofte/x/analys/');
    expect(analysisTitle(['Centerpartiet'], 'Sänk elskatten')).toBe(
      'Analys: Sänk elskatten – Centerpartiet – Brutna Löften',
    );
  });
});

describe('ideologyReadings', () => {
  it('shows only the readings that exist, in the fixed order', () => {
    const text = 'En läsning som är tillräckligt lång för att klara schemat och visas på sidan.';
    expect(
      ideologyReadings({ by: 'ai', ecologism: text, liberalism: text }).map((r) => r.label),
    ).toEqual(['Liberalism', 'Ekologism']);
  });

  it('marks a divided note, and names the rest in one line', () => {
    const text = 'En läsning som är tillräckligt lång för att klara schemat och visas på sidan.';
    const note = 'Liberalismen ger inget entydigt svar här, eftersom två värden drar isär.';
    const ideology = { by: 'ai' as const, ecologism: text, divided: { liberalism: note } };
    expect(ideologyReadings(ideology).map((r) => [r.label, r.divided])).toEqual([
      ['Liberalism', true],
      ['Ekologism', false],
    ]);
    expect(unconnectedLine(ideology)).toBe(
      'Ingen tydlig koppling till löftet: konservatism och socialism.',
    );
    expect(unconnectedLine({ by: 'ai', liberalism: text })).toBe(
      'Ingen tydlig koppling till löftet: konservatism, socialism och ekologism.',
    );
    const all = { conservatism: text, socialism: text, ecologism: text };
    expect(unconnectedLine({ by: 'ai', ...all })).toBe(
      'Ingen tydlig koppling till löftet: liberalism.',
    );
    expect(unconnectedLine({ by: 'ai', liberalism: text, ...all })).toBeUndefined();
  });
});
