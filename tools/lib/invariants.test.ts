import { describe, expect, it } from 'vitest';
import {
  renderReport,
  runRules,
  similarity,
  titleTokens,
  type InvariantInput,
} from './invariants.ts';
import type { PromiseRecord } from './schema.ts';

const prop = { kind: 'prop', dok_id: 'P1', designation: 'Prop. 2024/25:1a', relevance: 'full' };

function promise(id: string, over: Record<string, unknown> = {}, verdict = 'in_progress') {
  return {
    id,
    title: 'Avskaffa mängdrabatten på brott',
    type: 'legislative',
    parties: ['L'],
    roles: { L: 'government' },
    verdict: { value: verdict, reasoning: 'Dokumenten täcker en del av löftet.' },
    evidence: [prop],
    ...over,
  } as unknown as PromiseRecord;
}

const law = (sfs: string, rskr: string) => ({ sfs, rskr: [rskr], bets: [] });

const input = (promises: PromiseRecord[], over: Partial<InvariantInput> = {}): InvariantInput => ({
  term: '2022-2026',
  today: '2026-12-01',
  promises,
  sfs: {
    laws: { 'sfs-2026-1': law('2026:1', '2025/26:1') },
    byProp: { P1: ['sfs-2026-1'] },
  } as unknown as InvariantInput['sfs'],
  ...over,
});

const ids = (i: InvariantInput, rule: string) =>
  runRules([i])
    .rules.find((r) => r.id === rule)!
    .findings.map((f) => f.ids.join('+'));

describe('stuck-in-progress', () => {
  it('flags a finished term only, and accepts a stated reason', () => {
    const p = [
      promise('a'),
      promise('b', {
        verdict: { value: 'in_progress', reasoning: 'Lagen har inte trätt i kraft.' },
      }),
    ];
    expect(ids(input(p), 'stuck-in-progress')).toEqual(['a']);
    expect(ids(input(p, { today: '2026-06-01' }), 'stuck-in-progress')).toEqual([]);
  });
});

describe('missing-law', () => {
  it('flags a linked bill whose law is not on the promise', () => {
    const report = runRules([input([promise('a')])]);
    const f = report.rules.find((r) => r.id === 'missing-law')!.findings[0]!;
    expect(f.reason).toContain('SFS 2026:1');
    expect(f.pairs).toEqual(['a::sfs-2026-1']);
  });

  it('is quiet when the law is carried, ruled out, late, or the verdict is fulfilled', () => {
    const carried = promise('a', { evidence: [prop, { kind: 'sfs', dok_id: 'sfs-2026-1' }] });
    expect(ids(input([carried]), 'missing-law')).toEqual([]);
    expect(
      ids(input([promise('a')], { ruledOut: new Set(['a::sfs-2026-1']) }), 'missing-law'),
    ).toEqual([]);
    expect(ids(input([promise('a', {}, 'fulfilled')]), 'missing-law')).toEqual([]);
    const late = {
      laws: { 'sfs-2026-1': law('2026:1', '2026/27:1') },
      byProp: { P1: ['sfs-2026-1'] },
    } as unknown as InvariantInput['sfs'];
    expect(ids(input([promise('a')], { sfs: late }), 'missing-law')).toEqual([]);
  });

  it('says it did not run without an SFS store', () => {
    const r = runRules([input([promise('a')], { sfs: undefined })]);
    expect(r.rules.find((x) => x.id === 'missing-law')!.skipped).toHaveLength(1);
  });
});

describe('unassessed-with-documents', () => {
  it('ignores agreement entries', () => {
    const p = [
      promise('a', {}, 'unassessed'),
      promise('b', { evidence: [{ kind: 'agreement' }] }, 'unassessed'),
    ];
    expect(ids(input(p), 'unassessed-with-documents')).toEqual(['a']);
  });
});

describe('twin-verdicts', () => {
  it('pairs near-identical titles with different verdicts and comparable actors', () => {
    const gov = promise('a');
    const twin = promise('b', { title: 'Avskaffa mängdrabatten för brott' }, 'fulfilled');
    expect(ids(input([gov, twin]), 'twin-verdicts')).toEqual(['a+b']);
    const opposition = promise('c', { parties: ['S'], roles: { S: 'opposition' } }, 'fulfilled');
    expect(ids(input([gov, opposition]), 'twin-verdicts')).toEqual([]);
    expect(similarity(titleTokens('Bygg fler bostäder'), titleTokens('Sänk skatten'))).toBe(0);
  });
});

describe('withdrawn-bill', () => {
  it('flags a withdrawn bill whose note does not name the withdrawal', () => {
    const withdrawn = { 'Prop. 2024/25:1a': { skr: 'Skr. 2024/25:2' } };
    const marked = promise('b', {
      evidence: [{ ...prop, note: 'Regeringen drog tillbaka den (Skr. 2024/25:2).' }],
    });
    expect(ids(input([promise('a'), marked], { withdrawn }), 'withdrawn-bill')).toEqual(['a']);
  });
});

describe('report', () => {
  it('drops excepted findings and caps the list', () => {
    const report = runRules([input([promise('a'), promise('b')])], {
      'stuck-in-progress:a': 'checked',
    });
    const stuck = report.rules.find((r) => r.id === 'stuck-in-progress')!;
    expect(stuck.excepted).toBe(1);
    expect(stuck.findings).toHaveLength(1);
    expect(renderReport(report, 0)).toContain('and 1 more');
  });
});
