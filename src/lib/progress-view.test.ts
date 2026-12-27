import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evidenceBasis } from '@/schema/basis';
import { promiseSchema, type Evidence, type PromiseRecord } from '@/schema/promise';
import { anchoredEvidence, evidenceAnchor, progressView } from '@/lib/progress-view';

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
const running = { ended: false };

/** The betänkande a decided Klart line cites in the tests. */
const BET = {
  kind: 'bet',
  dok_id: 'HE01SkU1',
  designation: 'Bet. 2026/27:SkU1',
  title: 'Utgiftsområde 3 Skatt, tull och exekution',
  date: '2026-12-10',
  url: 'https://data.riksdagen.se/dokument/HE01SkU1',
  relevance: 'partial',
  note: null,
} as unknown as Evidence;

/** A copy with `patch` applied and a progress basis that matches the result. */
function current(p: PromiseRecord, patch: Partial<PromiseRecord>): PromiseRecord {
  const q = { ...p, ...patch };
  return { ...q, progress: { ...(patch.progress ?? p.progress!), basis: evidenceBasis(q) } };
}

/** A fulfilled promise with a current Klart list written under the earlier rules. The record is
 * frozen here: the live file no longer carries one, since the writer now removes lists a fulfilled
 * promise cannot show. */
const grundlag = () =>
  current(load('val2026-m-gora-det-svarare-att-andra-grundlag'), {
    progress: {
      basis: '',
      date: '2026-12-26',
      by: 'ai',
      model: 'claude-sonnet-5-5',
      done: [
        {
          text: 'Lag (2026:1895) om ändring i regeringsformen är beslutad. Ändringen gör det svårare att ändra grundlag och träder i kraft den 1 april 2027.',
          cites: ['sfs-2026-1895', 'HE01KU4'],
        },
      ],
      remaining: [],
      against: [],
    },
  });

/** A copy with a changed verdict and a progress basis that matches it. */
const withVerdict = (p: PromiseRecord, value: PromiseRecord['verdict']['value']) =>
  current(p, { verdict: { ...p.verdict, value } });

/** The frozen in_progress promise with a decided part: a betänkande and a Klart line citing it. */
function decided(): PromiseRecord {
  const p = elskatt();
  return current(p, {
    evidence: [...p.evidence, BET],
    progress: {
      ...p.progress!,
      done: [
        {
          text: 'Riksdagen har beslutat om en del av sänkningen av elskatten.',
          cites: ['HE01SkU1'],
        },
        {
          text: 'Propositionen föreslår att elskatten ska vara 36,0 öre per kilowattimme.',
          cites: ['HE0334'],
        },
      ],
    },
  });
}

describe('progressView', () => {
  it('is undefined without progress, so the box renders as before', () => {
    const { progress: _, ...p } = decided();
    expect(progressView(p as PromiseRecord, running)).toBeUndefined();
  });

  it('is undefined when the progress is stale', () => {
    const p = decided();
    const stale = {
      ...p,
      verdict: { ...p.verdict, reasoning: `${p.verdict.reasoning} Ny mening.` },
    };
    expect(progressView(stale, running)).toBeUndefined();
  });

  it('is undefined when the lists are omitted on purpose, so the box renders as before', () => {
    const p = decided();
    const omitted = current(p, {
      progress: { ...p.progress!, done: [], remaining: [], against: [], omitted: true as const },
    });
    expect(progressView(omitted, running)).toBeUndefined();
  });

  it('shows decided Klart lines, drops proposal-only ones and shows Återstår', () => {
    const v = progressView(decided(), running)!;
    expect(v.columns.map((c) => c.heading)).toEqual(['Klart', 'Återstår']);
    expect(v.columns[0]!.lines.map((l) => l.cites)).toEqual([
      [{ label: 'Bet. 2026/27:SkU1', href: '#belagg-HE01SkU1' }],
    ]);
    expect(v.columns[1]!.lines[0]!.cites).toEqual([
      { label: 'Prop. 2026/27:34', href: '#belagg-HE0334' },
    ]);
    expect(v.against).toBeUndefined();
  });

  it('shows the lists for a partially fulfilled promise too', () => {
    expect(progressView(withVerdict(decided(), 'partially_fulfilled'), running)).toBeDefined();
  });

  it('heads the remaining list Inte genomfört once the term has ended', () => {
    const v = progressView(decided(), { ended: true })!;
    expect(v.columns[1]!.heading).toBe('Inte genomfört');
  });

  it('is undefined for an in_progress promise with nothing decided under Klart', () => {
    // The frozen record: nothing done, three remaining lines.
    expect(progressView(elskatt(), running)).toBeUndefined();
    // Klart cites only a proposal: an inquiry or proposal is never Klart.
    const p = elskatt();
    const proposalOnly = current(p, {
      progress: {
        ...p.progress!,
        done: [
          { text: 'Propositionen föreslår en ny skattesats för elskatten.', cites: ['HE0334'] },
        ],
      },
    });
    expect(progressView(proposalOnly, running)).toBeUndefined();
  });

  it('is undefined without a remaining line', () => {
    const p = decided();
    expect(progressView(current(p, { progress: { ...p.progress!, remaining: [] } }), running)).toBe(
      undefined,
    );
  });

  it('is undefined for every other verdict, a valid fulfilled record included', () => {
    for (const v of ['unassessed', 'no_evidence', 'broken', 'unfulfilled', 'expired'] as const) {
      expect(progressView(withVerdict(decided(), v), running)).toBeUndefined();
    }
    // Written under the earlier rules: still valid data, no lists on the page.
    expect(grundlag().progress?.done.length).toBeGreaterThan(0);
    expect(progressView(grundlag(), running)).toBeUndefined();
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
});
