import { describe, expect, it } from 'vitest';
import {
  renderReport,
  runRules,
  similarity,
  titleTokens,
  type InvariantInput,
} from './invariants.ts';
import type { Decision, PromiseRecord } from './schema.ts';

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

const bet = (dok_id: string, over: Record<string, unknown> = {}) => ({
  kind: 'bet',
  dok_id,
  designation: 'Bet. 2024/25:JuU1',
  relevance: 'full',
  ...over,
});
const sfsEntry = { kind: 'sfs', dok_id: 'sfs-2025-9', designation: 'SFS 2025:9' };

function decision(over: Record<string, unknown> = {}) {
  return {
    id: '2024-25-juu1',
    term: '2022-2026',
    dok_id: 'B1',
    laws: [{ sfs: '2025:9' }],
    points: [{ punkt: 1, rubrik: 'Lagförslaget', method: 'acclamation' }],
    ...over,
  } as unknown as Decision;
}

const withDecisions = (promises: PromiseRecord[], list: Decision[]) =>
  input(promises, { decisions: { decisions: list, promises } });

describe('decision-missing', () => {
  it('flags a cited betänkande without a file, in a term that has files', () => {
    const p = [promise('a', { evidence: [bet('B2')] })];
    expect(ids(withDecisions(p, [decision()]), 'decision-missing')).toEqual(['B2']);
    expect(ids(withDecisions(p, [decision({ dok_id: 'B2' })]), 'decision-missing')).toEqual([]);
    expect(ids(withDecisions(p, [decision({ term: '2026-2030' })]), 'decision-missing')).toEqual(
      [],
    );
  });

  it('does not count a chamber vote as the files of a term', () => {
    const p = [promise('a', { evidence: [bet('B2')] })];
    const vote = decision({ chamber_vote: {} as Decision['chamber_vote'] });
    expect(ids(withDecisions(p, [vote]), 'decision-missing')).toEqual([]);
  });

  it('flags a designation it cannot read a riksmöte from', () => {
    const p = [promise('a', { evidence: [bet('B2', { designation: 'JuU1' })] })];
    expect(ids(withDecisions(p, [decision()]), 'decision-missing')).toEqual(['B2']);
  });
});

describe('decision-law-missing', () => {
  it('flags a law linked with a decision that no decision lists', () => {
    const p = [promise('a', { evidence: [bet('B1'), sfsEntry] })];
    const none = withDecisions(p, [decision({ laws: [] })]);
    expect(ids(none, 'decision-law-missing')).toEqual(['sfs-2025-9']);
    expect(ids(withDecisions(p, [decision()]), 'decision-law-missing')).toEqual([]);
    const elsewhere = [decision({ laws: [] }), decision({ id: 'x', dok_id: 'B9' })];
    expect(ids(withDecisions(p, elsewhere), 'decision-law-missing')).toEqual([]);
  });
});

describe('decision-vote-missing', () => {
  it('flags a point without a tally unless it was decided by acclamation', () => {
    const points = [
      { punkt: 1, rubrik: 'a', method: 'vote' },
      { punkt: 2, rubrik: 'b', method: 'unknown' },
      { punkt: 3, rubrik: 'c', method: 'vote', vote: {} },
    ];
    expect(ids(withDecisions([], [decision({ points })]), 'decision-vote-missing')).toEqual([
      '2024-25-juu1#1',
      '2024-25-juu1#2',
    ]);
    expect(ids(withDecisions([], [decision()]), 'decision-vote-missing')).toEqual([]);
  });
});

describe('decision-votes-disagree', () => {
  const vote = { id: 'abc', about: 'decision', parties: { L: [10, 0, 0, 2] } };
  const list = [decision({ points: [{ punkt: 1, rubrik: 'a', method: 'vote', vote }] })];
  const cites = (votes: Record<string, string>, punkt = '1') => [
    promise('a', {
      evidence: [bet('B1', { votes, vote_point: { punkt, rubrik: 'a', votering_id: 'ABC' } })],
    }),
  ];

  it('accepts the same votes', () => {
    expect(ids(withDecisions(cites({ L: 'yes' }), list), 'decision-votes-disagree')).toEqual([]);
  });

  it('flags another votering_id and a file with only the motivfråga', () => {
    const reason = (over: Record<string, unknown>) => {
      const points = [{ punkt: 1, rubrik: 'a', method: 'vote', vote: { ...vote, ...over } }];
      const report = runRules([withDecisions(cites({ L: 'yes' }), [decision({ points })])]);
      return report.rules.find((r) => r.id === 'decision-votes-disagree')!.findings[0]?.reason;
    };
    expect(reason({ id: 'def' })).toBe('2024-25-juu1 point 1: another votering_id');
    expect(reason({ about: 'reasoning' })).toBe(
      '2024-25-juu1 point 1: the file has only the motivfråga',
    );
  });

  it('flags another stance, a party without a row and a point without a vote', () => {
    for (const p of [cites({ L: 'no' }), cites({ S: 'yes' }), cites({ L: 'yes' }, '2')]) {
      expect(ids(withDecisions(p, list), 'decision-votes-disagree')).toEqual(['a']);
    }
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

describe('decision-repeal-unsupported', () => {
  const law = (over: Record<string, unknown> = {}) => ({
    sfs: '2025:9',
    base_sfs: '2000:1',
    title: 'Lag',
    in_force: '2025-01-01',
    ...over,
  });

  it('flags decision files that disagree on the repeal of an act', () => {
    const list = [
      decision({ laws: [law({ repealed: '2026-01-01' })] }),
      decision({ id: 'x', dok_id: 'B9', laws: [law()] }),
    ];
    expect(ids(withDecisions([], list), 'decision-repeal-unsupported')).toEqual(['sfs-2000-1']);
    expect(ids(withDecisions([], [list[0]!]), 'decision-repeal-unsupported')).toEqual([]);
  });
});

describe('motion-yrkanden-unmatched', () => {
  const motions = (matched: number, unmatched: number) =>
    [
      {
        yrkanden: Array.from({ length: matched + unmatched }, (_, i) => ({
          chamber: 'Avslag',
          report: '2024/25:JuU1',
          ...(i < matched ? { points: [{ punkt: 1, proposed: 'avslag' }] } : {}),
        })),
      },
    ] as unknown as InvariantInput['motions'];
  const flagged = (matched: number, unmatched: number) =>
    ids(input([], { motions: motions(matched, unmatched) }), 'motion-yrkanden-unmatched');

  it('reports a riksmöte only when the share is under the floor', () => {
    expect(flagged(96, 4)).toEqual([]);
    expect(flagged(94, 6)).toEqual(['2024/25']);
    expect(flagged(5, 5)).toEqual([]);
  });
});
