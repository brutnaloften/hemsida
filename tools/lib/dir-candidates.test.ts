import { describe, expect, it } from 'vitest';
import { dirCandidates, directiveText, markDirCandidates, type DirDoc } from './dir-candidates.ts';
import type { CandidateFile } from './riksdag-candidates.ts';

const filler = (n: number): DirDoc[] =>
  Array.from({ length: n }, (_, i) => ({
    dok_id: `F${i}`,
    titel: `Övrigt direktiv ${i}`,
    datum: '2023-01-01',
    text: 'En utredning om tillsyn och ersättning.',
  }));

describe('dirCandidates', () => {
  const dirs: DirDoc[] = [
    {
      dok_id: 'A',
      titel: 'Kommunala läkare',
      datum: '2023-05-01',
      text: 'Utredaren ska föreslå hur kommuner kan anställa läkare i hemsjukvården.',
    },
    {
      dok_id: 'B',
      titel: 'Tilläggsdirektiv',
      datum: '2024-02-01',
      text: 'Hemsjukvården och kommunala läkare ska ses över igen.',
    },
    {
      dok_id: 'C',
      titel: 'Gammalt direktiv om hemsjukvård',
      datum: '2022-01-01',
      text: 'Hemsjukvård och kommunala läkare.',
    },
    ...filler(40),
  ];
  const promise = {
    id: 'p',
    keywords: ['kommunala läkare', 'hemsjukvård', 'tillsyn'],
    from: '2022-09-01',
  };

  it('ranks by hits, then title hits, then date, and drops directives before the window', () => {
    const out = dirCandidates([promise], dirs);
    expect(out.map((c) => c.dok_id)).toEqual(['A', 'B']);
    expect(out[0]).toEqual({
      promise_id: 'p',
      dok_id: 'A',
      hits: ['kommunala läkare', 'hemsjukvård'],
      title_hits: ['kommunala läkare'],
    });
  });

  it('never counts a keyword that most directives contain', () => {
    expect(dirCandidates([{ id: 'q', keywords: ['tillsyn'], from: '2022-09-01' }], dirs)).toEqual(
      [],
    );
  });

  it('honours skip, per and minHits', () => {
    expect(
      dirCandidates([promise], dirs, { skip: new Set(['p::A']) }).map((c) => c.dok_id),
    ).toEqual(['B']);
    expect(dirCandidates([promise], dirs, { per: 1 }).map((c) => c.dok_id)).toEqual(['A']);
    expect(dirCandidates([promise], dirs, { minHits: 3 })).toEqual([]);
  });
});

describe('directiveText', () => {
  it('joins the paragraphs of a cached document', () => {
    const raw = '<html><body><h2>Sammanfattning</h2><p>Utredaren ska föreslå.</p></body></html>';
    expect(directiveText(raw)).toContain('Utredaren ska föreslå.');
  });
});

describe('markDirCandidates', () => {
  const doc = (dok_id: string) => ({
    dok_id,
    doktyp: 'dir',
    rm: '2023',
    beteckning: '98',
    datum: '2023-05-01',
    titel: 'T',
    organ: 'S',
    url: 'u',
  });
  const file: CandidateFile = {
    promise_id: 'p',
    searched_at: '2026-01-01',
    window: { from: '2022-09-01', tom: '2026-09-30' },
    queries: ['keyword:x'],
    candidates: [{ ...doc('OLD'), found_by: ['keyword:x'], score: 2 }],
  };

  it('labels existing candidates and puts new ones first', () => {
    const next = markDirCandidates(file, [doc('OLD'), doc('NEW')], 'dir-pass');
    expect(next.queries).toEqual(['keyword:x', 'dir-pass']);
    expect(next.candidates.map((c) => [c.dok_id, c.found_by, c.score])).toEqual([
      ['NEW', ['dir-pass'], 10],
      ['OLD', ['keyword:x', 'dir-pass'], 2],
    ]);
    expect(markDirCandidates(next, [doc('OLD'), doc('NEW')], 'dir-pass')).toBe(next);
  });
});
