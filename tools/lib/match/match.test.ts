import { describe, expect, it } from 'vitest';
import { buildBlocks, createSimilarity, stem, type ManifestoPromise } from './candidates.ts';
import { confirmRequest, parseConfirm, parseScreen, promiseLine } from './model.ts';
import { buildCandidates, buildThreads, type ConfirmedPair } from './threads.ts';

const promise = (id: string, year: number, over: Partial<ManifestoPromise> = {}) => ({
  id,
  term: '',
  year,
  party: 'M',
  area: 'Energi',
  type: 'legislative',
  title: id,
  description: '',
  keywords: [],
  verdict: 'expired',
  negative: false,
  agreementPromises: [],
  ...over,
});
const pair = (
  earlier: string,
  later: string,
  over: Partial<ConfirmedPair> = {},
): ConfirmedPair => ({
  earlier,
  later,
  relation: 'same',
  maybe_delivered: false,
  note: '',
  ...over,
});
const map = (list: ManifestoPromise[]) => new Map(list.map((p) => [p.id, p]));

describe('buildBlocks', () => {
  const all = [
    promise('a18', 2018, { title: 'Bygg nya kärnkraftsreaktorer' }),
    promise('b18', 2018, { area: 'Skola', title: 'Kärnkraftsutbildning för reaktorer' }),
    promise('c18', 2018, { area: 'Skola', title: 'Mobilförbud i klassrummet' }),
    promise('d18', 2018, { party: 'S' }),
    promise('a22', 2022, { title: 'Ny kärnkraft med reaktorer' }),
  ];
  it('shows earlier promises of the party: the same area and similar wording from others', () => {
    const blocks = buildBlocks(all, createSimilarity(all), {
      chunk: 10,
      crossTop: 3,
      crossMin: 0.05,
    });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.later.map((p) => p.id)).toEqual(['a22']);
    expect(blocks[0]!.earlier.map((p) => p.id)).toEqual(['a18', 'b18']);
  });
  it('stems compounds and inflections to one term', () => {
    expect(stem('reaktorerna')).toBe(stem('reaktorer'));
    expect(stem('kärnkraftverk')).toBe(stem('kärnkraft'));
  });
});

describe('model answers', () => {
  const block = {
    party: 'M',
    area: 'Energi',
    laterYear: 2022,
    later: [promise('l', 2022)],
    earlier: [promise('e', 2018)],
  };
  it('maps screen refs to ids and drops unknown ones', () => {
    const out = {
      pairs: [
        { later: 'L1', earlier: 'E1 (2018)' },
        { later: 'L1', earlier: 'E9' },
      ],
    };
    expect(parseScreen(block, out)).toEqual([{ earlier: 'e', later: 'l' }]);
  });
  it('requires an answer for every confirmed pair', () => {
    const pairs = [{ earlier: 'e', later: 'l' }];
    expect(confirmRequest(pairs, map([...block.earlier, ...block.later]), 'm').prompt).toContain(
      promiseLine('EARLIER', block.earlier[0]!),
    );
    expect(() => parseConfirm(pairs, { results: [] })).toThrow('no answer for pair 1');
  });
});

describe('threads and candidates', () => {
  it('joins same and variant pairs only', () => {
    const pairs = [
      pair('a', 'b'),
      pair('b', 'c', { relation: 'variant' }),
      pair('d', 'e', { relation: 'opposite' }),
    ];
    expect(buildThreads(pairs)).toEqual([['a', 'b', 'c']]);
  });

  const candidatesFor = (earlier: Partial<ManifestoPromise>, delivered = false) =>
    buildCandidates(
      [['e', 'l']],
      [pair('e', 'l')],
      map([promise('e', 2018, earlier), promise('l', 2022, { verdict: 'unassessed' })]),
      () => delivered,
    );

  it('cites an earlier promise that expired', () => {
    expect(candidatesFor({})).toEqual([
      { promise: 'l', party: 'M', year: 2022, earlier: ['e'], tier: 'strong', check: [] },
    ]);
  });
  it.each([
    'unassessed',
    'no_evidence',
    'not_assessable',
    'in_progress',
    'fulfilled',
    'partially_fulfilled',
  ])('makes no candidate from an earlier %s verdict', (verdict) =>
    expect(candidatesFor({ verdict })).toEqual([]),
  );
  it('makes no candidate when any earlier one in the thread was delivered', () => {
    const list = [
      promise('a', 2018),
      promise('b', 2022, { verdict: 'partially_fulfilled' }),
      promise('c', 2026),
    ];
    const out = buildCandidates(
      [['a', 'b', 'c']],
      [pair('a', 'b'), pair('b', 'c')],
      map(list),
      () => false,
    );
    expect(out.map((c) => c.promise)).toEqual(['b']);
  });
  it('flags what may have been delivered without a Riksdag document', () => {
    expect(candidatesFor({ type: 'other_action' })[0]!.check).toEqual(['type_without_document']);
    expect(candidatesFor({ agreementPromises: ['t'] }, true)[0]!.check).toEqual([
      'agreement_promise_delivered',
    ]);
  });
  it('counts a negative promise as failed only on a positive finding, never when expired', () => {
    expect(candidatesFor({ negative: true })).toEqual([]);
    expect(candidatesFor({ negative: true, verdict: 'broken' })).toHaveLength(1);
  });
  it('moves a reviewed doubtful candidate out of the strong tier', () => {
    const list = map([promise('e', 2018), promise('l', 2022)]);
    const out = buildCandidates([['e', 'l']], [pair('e', 'l')], list, () => false, new Set(['l']));
    expect(out[0]).toMatchObject({ tier: 'check', check: ['reviewed_doubtful'] });
  });
  it('cites only directly compared promises and flags changed versions', () => {
    const list = [
      promise('a', 2018),
      promise('b', 2022),
      promise('c', 2026, { verdict: 'unassessed' }),
    ];
    const pairs = [pair('a', 'b'), pair('b', 'c', { relation: 'variant' })];
    const out = buildCandidates([['a', 'b', 'c']], pairs, map(list), () => false);
    expect(out[1]).toMatchObject({ promise: 'c', earlier: ['b'], check: ['variant_only'] });
  });
});
