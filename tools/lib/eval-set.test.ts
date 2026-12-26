import { describe, expect, it } from 'vitest';
import {
  buildPool,
  mergeLabels,
  stageAgreement,
  Navigator,
  droppedLabelled,
  samplePairs,
  stratumOf,
  toEvalPair,
  type EvalPromise,
} from './eval-set.ts';
import type { CandidateDocument, CandidateFile } from './riksdag-candidates.ts';

const types = ['dir', 'sou', 'ds', 'prop', 'bet'];

function doc(i: number, doktyp: string, score: number): CandidateDocument {
  return {
    dok_id: `D${i}`,
    doktyp,
    rm: '2023/24',
    beteckning: `${i}`,
    datum: '2024-01-01',
    titel: `Titel ${i}`,
    organ: 'JuU',
    url: `https://data.riksdagen.se/dokument/D${i}.html`,
    found_by: ['all-keywords'],
    score,
  };
}

const promises = new Map<string, EvalPromise>();
const files: CandidateFile[] = [];
let n = 0;
for (let p = 0; p < 20; p++) {
  promises.set(`p${p}`, {
    id: `p${p}`,
    title: `Löfte ${p}`,
    description: 'Beskrivning',
    area: `area${p % 5}`,
    source: { quote: 'citat' },
  });
  const candidates: CandidateDocument[] = [];
  for (const t of ['dir', 'sou', 'prop', 'bet']) {
    for (const s of [1, 2, 5]) candidates.push(doc(n++, t, s));
  }
  files.push({
    promise_id: `p${p}`,
    searched_at: '2026-01-01',
    window: { from: 'a', tom: 'b' },
    queries: [],
    candidates,
  });
}

describe('samplePairs', () => {
  const pool = buildPool(promises, files, types);
  it('is deterministic for a seed and differs across seeds', () => {
    const a = samplePairs(pool, 24, 1).map((p) => p.doc.dok_id);
    expect(samplePairs([...pool].reverse(), 24, 1).map((p) => p.doc.dok_id)).toEqual(a);
    expect(samplePairs(pool, 24, 2).map((p) => p.doc.dok_id)).not.toEqual(a);
  });
  it('covers every stratum, including low-score negatives, without repeating a document', () => {
    const picked = samplePairs(pool, 24, 1);
    expect(new Set(picked.map((p) => stratumOf(p.doc))).size).toBe(12);
    expect(new Set(picked.map((p) => p.doc.dok_id)).size).toBe(24);
    expect(picked.filter((p) => p.doc.score === 1).length).toBeGreaterThanOrEqual(6);
  });
  it('prefers distinct promises', () => {
    const picked = samplePairs(pool, 20, 3);
    expect(new Set(picked.map((p) => p.promise.id)).size).toBe(20);
  });
  it('returns fewer pairs when the pool is small', () => {
    expect(samplePairs(pool.slice(0, 3), 10, 1)).toHaveLength(3);
  });
});

describe('score-only candidates', () => {
  const scoreOnly = { ...doc(1000, 'prop', 1), found_by: ['score:run-a', 'score:run-b'] };

  it('get their own stratum, apart from weak keyword hits', () => {
    expect(stratumOf(scoreOnly)).toBe('prop|score-only');
    expect(stratumOf(doc(1001, 'prop', 1))).toBe('prop|low');
    expect(stratumOf({ ...scoreOnly, doktyp: 'ds' })).toBe('sou|score-only');
  });
  it('keep their score band when something else also found them', () => {
    const both = { ...doc(1002, 'prop', 2), found_by: ['all-keywords', 'score:run-a'] };
    expect(stratumOf(both)).toBe('prop|mid');
  });
  it('are sampled alongside the low band', () => {
    const file: CandidateFile = {
      ...files[0]!,
      candidates: [scoreOnly, doc(1003, 'prop', 1), doc(1004, 'prop', 1)],
    };
    const picked = samplePairs(buildPool(promises, [file], types), 2, 1);
    expect(picked.map((p) => stratumOf(p.doc)).sort()).toEqual(['prop|low', 'prop|score-only']);
  });
});

describe('Navigator', () => {
  const mk = (labels: (string | null)[]) => labels.map((label) => ({ label }));
  it('skips labelled pairs and goes back to the previous one even if labelled', () => {
    const nav = new Navigator(mk(['match', null, 'match', null, null]), false);
    expect(nav.current).toBe(1);
    nav.advance();
    expect(nav.current).toBe(3);
    expect(nav.back()).toBe(true);
    expect(nav.current).toBe(1);
    expect(nav.back()).toBe(false);
    nav.advance();
    nav.advance();
    nav.advance();
    expect(nav.current).toBeNull();
  });
  it('goes back across a labelled pair that was just answered', () => {
    const pairs = mk([null, null]);
    const nav = new Navigator(pairs, false);
    pairs[0]!.label = 'match';
    nav.advance();
    expect(nav.current).toBe(1);
    expect(nav.back()).toBe(true);
    expect(nav.current).toBe(0);
  });
  it('visits every pair with redo', () => {
    const nav = new Navigator(mk(['match', null]), true);
    expect(nav.current).toBe(0);
    nav.advance();
    expect(nav.current).toBe(1);
  });
  it('only visits the selected indexes', () => {
    const nav = new Navigator(mk(['match', 'match', null, 'match']), true, new Set([1, 3]));
    expect(nav.current).toBe(1);
    nav.advance();
    expect(nav.current).toBe(3);
    nav.advance();
    expect(nav.current).toBeNull();
  });
});

describe('droppedLabelled', () => {
  it('lists labelled existing pairs missing from the fresh set', () => {
    const base = toEvalPair(samplePairs(buildPool(promises, files, types), 2, 1)[0]!);
    const other = { ...base, id: 'x::y' };
    expect(
      droppedLabelled([base], [{ ...base, label: 'match' }, { ...other, label: 'partial' }, other]),
    ).toEqual(['x::y']);
  });
});

describe('toEvalPair / mergeLabels', () => {
  const pair = toEvalPair(samplePairs(buildPool(promises, files, types), 1, 1)[0]!);
  it('builds an unlabelled pair', () => {
    expect(pair.label).toBeNull();
    expect(pair.id).toBe(`${pair.promise_id}::${pair.document_id}`);
    expect(pair.snippet).toContain('JuU');
  });
  it('keeps the model review with the label', () => {
    const review = { by: 'model', date: '2026-12-25', confidence: 'low' as const, reason: 'r' };
    const merged = mergeLabels([pair], [{ ...pair, label: 'match', review }]);
    expect(merged[0]!.review).toEqual(review);
  });

  it('keeps existing labels on regeneration', () => {
    const merged = mergeLabels([pair], [{ ...pair, label: 'match', note: 'ok' }]);
    expect(merged[0]).toMatchObject({ label: 'match', note: 'ok' });
  });
  it('keeps existing stages on regeneration', () => {
    const merged = mergeLabels([pair], [{ ...pair, label: 'match', stage: 'preparatory' }]);
    expect(merged[0]?.stage).toBe('preparatory');
  });
});

describe('stageAgreement', () => {
  it('compares hand stages with a model and lists confusions', () => {
    const pairs = [
      { id: 'a', stage: 'definitive' as const },
      { id: 'b', stage: 'preparatory' as const },
      { id: 'c', stage: 'background' as const },
      { id: 'd' },
    ];
    const labels = {
      a: { opus: { stage: 'definitive' as const } },
      b: { opus: { stage: 'definitive' as const } },
      c: { sonnet: {} },
      d: { opus: { stage: 'background' as const } },
    };
    expect(stageAgreement(pairs, labels, 'opus')).toEqual({
      compared: 2,
      agree: 1,
      confusions: { 'preparatory -> definitive': 1 },
    });
  });
});
