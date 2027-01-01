import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkedPath,
  contestedUnlinked,
  loadChecked,
  pruneChecked,
  rankPromises,
  updateChecked,
} from './reverse-check.ts';
import { writeJsonAtomic } from './json.ts';
import type { Decision } from './schema.ts';

const decision = (id: string, over: Partial<Decision> = {}): Decision => ({
  id,
  term: '2022-2026',
  dok_id: `DOK-${id}`,
  rm: '2025/26',
  beteckning: id,
  title: 'Sveriges utrikes underrättelsetjänst',
  committee: 'UU',
  date: '2026-08-11',
  published: '2026-08-01',
  outcome: 'adopted',
  summary: [],
  proposals: [{ dok_id: 'P', designation: '2025/26:1', title: 'Lag', kind: 'proposition' }],
  laws: [],
  points: [
    { punkt: 1, rubrik: 'Lagförslaget', kind: 'proposal', winner: 'committee', method: 'vote' },
  ],
  main_point: 1,
  motions: [],
  ...over,
});

describe('contestedUnlinked', () => {
  it('keeps bills voted on at the main point that have no linked promise', () => {
    const point = decision('x').points[0]!;
    const all = [
      decision('b'),
      decision('a'),
      decision('linked'),
      decision('unanimous', { points: [{ ...point, method: 'acclamation' }] }),
      decision('motions', { proposals: [], main_point: null }),
      decision('other-term', { term: '2026-2030' }),
    ];
    expect(
      contestedUnlinked(all, new Set(['linked']), new Set(['2022-2026'])).map((d) => d.id),
    ).toEqual(['a', 'b']);
  });
});

describe('rankPromises', () => {
  const target = decision('uu24');
  const corpus = [
    target,
    decision('skatt', { title: 'Skatt på arbete', summary: ['Lägre skatt.'] }),
    decision('skola', { title: 'Skolan', summary: ['Underrättelse till hemmet.'] }),
  ];
  const promises = [
    { id: 'spaning', title: 'Stärk underrättelseförmågan', keywords: ['underrättelsetjänst'] },
    { id: 'tax', title: 'Sänk skatten', keywords: ['skatt'] },
    { id: 'none', title: 'Bygg järnväg', keywords: ['järnväg'] },
  ];

  it('proposes only promises whose words the decision has, best first', () => {
    const ranked = rankPromises([target], corpus, promises, { per: 8 });
    expect(ranked.get('uu24')).toEqual(['spaning']);
  });

  it('respects skipped pairs', () => {
    const skip = new Set(['spaning::DOK-uu24']);
    expect(rankPromises([target], corpus, promises, { per: 8, skip }).get('uu24')).toEqual([]);
  });

  it('prefers the promise of the decision committee and cuts at per', () => {
    const two = [
      { id: 'a', title: '', keywords: ['underrättelsetjänst'] },
      { id: 'b', title: '', keywords: ['underrättelsetjänst'], committee: 'UU' },
    ];
    expect(rankPromises([target], corpus, two, { per: 1 }).get('uu24')).toEqual(['b']);
  });
});

describe('the record', () => {
  const entry = (id: string) => ({ id, checked: '2027-01-01', promises: ['p'] });
  const roots: string[] = [];
  afterEach(() => {
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  });

  it('replaces entries by id, sorts and drops linked ones', () => {
    const record = [entry('b'), entry('c')];
    const next = updateChecked(
      record,
      [{ ...entry('b'), related: ['p'] }, entry('a')],
      new Set(['c']),
    );
    expect(next).toEqual([entry('a'), { ...entry('b'), related: ['p'] }]);
  });

  it('is pruned on disk only where something is linked', () => {
    const root = mkdtempSync(resolve(tmpdir(), 'reverse-check-'));
    roots.push(root);
    mkdirSync(resolve(root, 'src/data/2022-2026'), { recursive: true });
    writeJsonAtomic(checkedPath(root, '2022-2026'), [entry('a'), entry('b')]);
    expect(pruneChecked(root, new Set())).toEqual([]);
    expect(pruneChecked(root, new Set(['a']))).toEqual([
      'src/data/2022-2026/decisions-checked-unlinked.json',
    ]);
    expect(loadChecked(root, '2022-2026')).toEqual([entry('b')]);
  });
});
