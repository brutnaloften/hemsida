import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evidenceBasis } from '@/schema/basis';
import { promiseSchema, type Evidence, type PromiseRecord } from '@/schema/promise';
import {
  anchoredEvidence,
  evidenceAnchor,
  inForceSentence,
  progressView,
} from '@/lib/progress-view';

const load = (id: string): PromiseRecord =>
  promiseSchema.parse(
    JSON.parse(
      readFileSync(new URL(`../data/2026-2030/promises/${id}.json`, import.meta.url), 'utf8'),
    ),
  );
/** A frozen copy of an in_progress promise with current progress and analysis, so the tests do not
 * follow later changes to the live data (hemsida-z90k moved the original to no_evidence). */
const elskatt = (): PromiseRecord =>
  promiseSchema.parse(
    JSON.parse(
      readFileSync(new URL('./fixtures/progress-analysis-promise.json', import.meta.url), 'utf8'),
    ),
  );
const grundlag = () => load('val2026-m-gora-det-svarare-att-andra-grundlag');
const running = { ended: false, today: '2026-12-26' };

/** A copy with a changed verdict and a progress basis that matches it. */
function withVerdict(p: PromiseRecord, value: PromiseRecord['verdict']['value']): PromiseRecord {
  const q = { ...p, verdict: { ...p.verdict, value } };
  return { ...q, progress: { ...p.progress!, basis: evidenceBasis(q) } };
}

describe('progressView', () => {
  it('is undefined without progress, so the box renders as before', () => {
    const { progress: _, ...p } = elskatt();
    expect(progressView(p as PromiseRecord, running)).toBeUndefined();
  });

  it('is undefined when the progress is stale', () => {
    const p = elskatt();
    const stale = {
      ...p,
      verdict: { ...p.verdict, reasoning: `${p.verdict.reasoning} Ny mening.` },
    };
    expect(progressView(stale, running)).toBeUndefined();
  });

  it('is undefined when the lists are omitted on purpose, so the box renders as before', () => {
    const p = elskatt();
    const omitted = {
      ...p,
      progress: { ...p.progress!, done: [], remaining: [], against: [], omitted: true as const },
    };
    expect(progressView(omitted, running)).toBeUndefined();
  });

  it('is undefined for verdicts without lists', () => {
    expect(progressView(withVerdict(elskatt(), 'unassessed'), running)).toBeUndefined();
  });

  it('shows the empty Klart line and Återstår while the term runs', () => {
    const v = progressView(elskatt(), running)!;
    expect(v.columns.map((c) => c.heading)).toEqual(['Klart', 'Återstår']);
    expect(v.columns[0]!.lines).toEqual([]);
    expect(v.columns[0]!.empty).toBe('Dokumenten visar inget som är genomfört ännu.');
    expect(v.columns[1]!.lines[0]!.cites).toEqual([
      { label: 'Prop. 2026/27:34', href: '#belagg-HE0334' },
    ]);
    expect(v.against).toBeUndefined();
  });

  it('heads the remaining list Inte genomfört and drops "ännu" once the term has ended', () => {
    const v = progressView(elskatt(), { ...running, ended: true })!;
    expect(v.columns[1]!.heading).toBe('Inte genomfört');
    expect(v.columns[0]!.empty).toBe('Dokumenten visar inget som genomfördes.');
  });

  it('shows "Inget." and the in-force sentence for a fulfilled promise', () => {
    const v = progressView(grundlag(), running)!;
    expect(v.columns[1]!.empty).toBe('Inget.');
    expect(v.columns[1]!.after).toBe('Lagen börjar gälla den 1 april 2027.');
    expect(progressView(grundlag(), { ...running, today: '2027-05-01' })!.columns[1]!.after).toBe(
      undefined,
    );
  });

  it('hides Återstår and an empty Klart for a broken promise', () => {
    const p = elskatt();
    const broken = withVerdict(
      { ...p, progress: { ...p.progress!, remaining: [], against: p.progress!.remaining } },
      'broken',
    );
    const v = progressView(broken, running)!;
    expect(v.columns).toEqual([]);
    expect(v.against?.heading).toBe('Motverkar');
  });
});

describe('evidence anchors', () => {
  it('names Riksdag, budget and statistic entries and skips agreements', () => {
    const doc = { kind: 'prop', dok_id: 'HE0334' } as Evidence;
    const budget = { kind: 'budget', anslag: { kod: '1:1 UO6', namn: 'x' } } as Evidence;
    const stat = { kind: 'statistic', series: 'scb-x' } as Evidence;
    const agreement = { kind: 'agreement', source: 's' } as Evidence;
    expect(evidenceAnchor(doc)).toBe('belagg-HE0334');
    expect(evidenceAnchor(budget)).toBe('belagg-budget-1-1-UO6');
    expect(evidenceAnchor(stat)).toBe('belagg-statistik-scb-x');
    expect(evidenceAnchor(agreement)).toBeUndefined();
  });

  it('anchors only the first entry for a document', () => {
    const a = { kind: 'prop', dok_id: 'X1' } as Evidence;
    const b = { kind: 'prop', dok_id: 'X1' } as Evidence;
    expect([...anchoredEvidence([a, b]).values()]).toEqual(['belagg-X1']);
  });

  it('gives no in-force sentence without a full law dated ahead', () => {
    expect(inForceSentence(elskatt().evidence, '2026-12-26')).toBeUndefined();
  });
});
