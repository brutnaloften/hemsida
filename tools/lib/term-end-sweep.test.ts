import { describe, expect, it } from 'vitest';
import { promiseSchema } from './schema.ts';
import type { PromiseRecord } from './schema.ts';
import {
  applyVerdict,
  inKeyOrder,
  buildReport,
  classify,
  EXPIRED_FALLBACK,
  resolveBaseVerdict,
  failureImplying,
  isExpiring,
  propStatusFrom,
  withIdPrefix,
  type BetDecision,
  type PropStatus,
} from './term-end-sweep.ts';

const ev = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind,
  dok_id: kind === 'sfs' ? 'sfs-2025-1' : `${kind}-1`,
  designation: kind === 'sfs' ? 'SFS 2025:1' : `${kind} 2023/24:1`,
  date: '2024-01-01',
  title: 'T',
  url: 'https://data.riksdagen.se/x',
  relevance: 'full',
  note: 'n',
  ...extra,
});

function promise(
  value: string,
  evidence: unknown[] = [],
  over: Record<string, unknown> = {},
  reasoning = 'Löftet har ännu inte prövats mot dokument.',
): PromiseRecord {
  return promiseSchema.parse({
    id: 'p1',
    term: '2022-2026',
    title: 't',
    description: 'd',
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Ekonomi och skatter',
    keywords: [],
    verdict: {
      value,
      assessedBy: 'ai',
      reasoning,
      date: '2026-01-01',
      history: [],
    },
    evidence,
    ...over,
  });
}

describe('classify', () => {
  it('expires every unassessed promise', () => {
    const c = classify(promise('unassessed'));
    expect(c?.action).toBe('expire');
    expect(c?.proposedVerdict).toBe('expired');
  });

  it('leaves other verdicts alone', () => {
    expect(classify(promise('not_assessable'))).toBeNull();
    expect(classify(promise('partially_fulfilled', [ev('sfs')]))).toBeNull();
  });

  it('flags in_progress with a law for the rule check', () => {
    const c = classify(promise('in_progress', [ev('prop'), ev('sfs')]));
    expect(c?.action).toBe('rule_check');
    expect(c?.group).toBe('law (sfs)');
  });

  it('expires in_progress with only dir/sou/ds', () => {
    const c = classify(promise('in_progress', [ev('dir'), ev('sou')]));
    expect(c?.action).toBe('expire_inquiry_only');
  });

  it('flags an inquiry promise with a directive for the rule check', () => {
    const c = classify(promise('in_progress', [ev('dir')], { type: 'inquiry' }));
    expect(c?.action).toBe('rule_check');
  });

  it('keeps prop-only and bet-only in_progress for a decision', () => {
    expect(classify(promise('in_progress', [ev('prop')]))?.action).toBe('keep_needs_decision');
    expect(classify(promise('in_progress', [ev('bet'), ev('dir')]))?.action).toBe(
      'keep_needs_decision',
    );
  });

  it('does not let a contradicts law qualify', () => {
    const c = classify(
      promise('in_progress', [ev('prop'), ev('sfs', { relevance: 'contradicts' })]),
    );
    expect(c?.action).toBe('keep_needs_decision');
  });
});

describe('term-end finalisation (hemsida-7lus)', () => {
  const ctx = (
    status: Record<string, PropStatus>,
    decisions: Record<string, Partial<BetDecision>> = {},
  ) => ({
    propStatus: (id: string) => status[id] ?? 'no_law',
    betDecision: (id: string): BetDecision | undefined =>
      decisions[id] ? { props: [], decided: true, vilande: false, ...decisions[id] } : undefined,
  });
  const prop = (id: string, date = '2024-01-01') =>
    ev('prop', { dok_id: id, designation: `Prop. 2023/24:${id}`, date });
  const bet = (rm = '2023/24', date = '2024-06-01') =>
    ev('bet', { dok_id: `bet-${rm}`, designation: `Bet. ${rm}:SkU1`, date, relevance: 'partial' });

  it('without store data nothing new expires', () => {
    expect(classify(promise('in_progress', [ev('bet'), ev('dir')]))?.action).toBe(
      'keep_needs_decision',
    );
  });

  it('expires a betänkande plus planning documents with no linked bill', () => {
    const c = classify(promise('in_progress', [bet(), ev('dir'), ev('sou')]), ctx({}));
    expect(c?.action).toBe('expire_not_delivered');
    expect(c?.proposedVerdict).toBe('expired');
    expect(isExpiring(c!.action)).toBe(true);
  });

  it('expires a legislative promise whose linked bill was enacted without a delivering law', () => {
    const c = classify(promise('in_progress', [prop('P1'), bet()]), ctx({ P1: 'enacted' }));
    expect(c?.action).toBe('expire_not_delivered');
  });

  it('does not count a withdrawn bill as pending (hemsida-bffo)', () => {
    const evidence = [prop('P1'), ev('sou')];
    const withdrawn = new Set(['Prop. 2023/24:P1']);
    const c = classify(promise('in_progress', evidence), { ...ctx({}), withdrawn });
    expect(c?.action).toBe('expire_not_delivered');
    expect(c?.why).toContain('Withdrawn');
    // The bill that replaced it still decides.
    const both = classify(promise('in_progress', [...evidence, prop('P2')]), {
      ...ctx({ P2: 'late' }),
      withdrawn,
    });
    expect(both?.action).toBe('keep_needs_decision');
  });

  it('keeps a bill decided after the term or vilande', () => {
    const c = classify(promise('in_progress', [prop('P1'), ev('sou')]), ctx({ P1: 'late' }));
    expect(c?.action).toBe('keep_needs_decision');
    expect(c?.group).toBe('bill decided after the term, vilande or undetermined');
  });

  it('a bill with no law counts as decided only by a recorded betänkande of the term that handles it', () => {
    const decides = { 'bet-2023/24': { props: ['P1'] } };
    // A partial bill: a full one that changes no law is a retype candidate (below).
    const p1 = { ...prop('P1'), relevance: 'partial' };
    expect(classify(promise('in_progress', [p1, bet()]), ctx({}, decides))?.action).toBe(
      'expire_not_delivered',
    );
    // No betänkande, or one whose XML is not there: still open.
    expect(classify(promise('in_progress', [p1]), ctx({}, decides))?.action).toBe(
      'keep_needs_decision',
    );
    expect(classify(promise('in_progress', [p1, bet()]), ctx({}))?.action).toBe(
      'keep_needs_decision',
    );
    // A betänkande of the term that handles another bill did not decide this one, whatever its date.
    expect(
      classify(promise('in_progress', [p1, bet()]), ctx({}, { 'bet-2023/24': { props: ['P2'] } }))
        ?.action,
    ).toBe('keep_needs_decision');
    // Only planned, not decided.
    expect(
      classify(
        promise('in_progress', [p1, bet()]),
        ctx({}, { 'bet-2023/24': { props: ['P1'], decided: false } }),
      )?.action,
    ).toBe('keep_needs_decision');
    // Decided by the riksmöte after the term.
    expect(
      classify(
        promise('in_progress', [p1, bet('2026/27', '2026-11-01')]),
        ctx({}, { 'bet-2026/27': { props: ['P1'] } }),
      )?.action,
    ).toBe('keep_needs_decision');
  });

  it('keeps a constitutional bill adopted as vilande in the term (KU first reading)', () => {
    const ku = ev('bet', {
      dok_id: 'KU34',
      designation: 'Bet. 2025/26:KU34',
      date: '2026-03-01',
      relevance: 'full',
    });
    const p = promise('in_progress', [prop('P78', '2025-11-01'), ku]);
    const c = classify(p, ctx({}, { KU34: { props: ['P78'], vilande: true } }));
    expect(c?.action).toBe('keep_needs_decision');
    expect(c?.group).toBe('bill decided after the term, vilande or undetermined');
    // Also when the bill is not linked and only the vilande betänkande is evidence.
    expect(
      classify(
        promise('in_progress', [ku, ev('sou')]),
        ctx({}, { KU34: { props: ['P78'], vilande: true } }),
      )?.action,
    ).toBe('keep_needs_decision');
  });

  it('keeps a promise delivered by a bill that changes no law (retype candidate)', () => {
    const decided = { 'bet-2023/24': { props: ['P1'] } };
    const group = 'delivered by a bill that changes no law (retype or rule-check candidate)';
    // The linked bill judged full.
    const c = classify(promise('in_progress', [prop('P1'), bet()]), ctx({}, decided));
    expect(c?.action).toBe('keep_needs_decision');
    expect(c?.group).toBe(group);
    // A full betänkande deciding a lawless bill that is not linked.
    const fullBet = ev('bet', { dok_id: 'bet-2023/24', designation: 'Bet. 2023/24:NU14' });
    expect(classify(promise('in_progress', [fullBet, ev('sou')]), ctx({}, decided))?.group).toBe(
      group,
    );
    // A partial bill with a partial betänkande still expires.
    expect(
      classify(
        promise(
          'in_progress',
          [prop('P1', '2024-01-01'), bet()].map((e) => ({ ...e, relevance: 'partial' })),
        ),
        ctx({}, decided),
      )?.action,
    ).toBe('expire_not_delivered');
  });

  it('a budget-bill chapter is never an open bill', () => {
    const chapter = ev('prop', {
      dok_id: 'B1',
      designation: 'Prop. 2023/24:1',
      date: '2023-09-20',
    });
    const c = classify(promise('in_progress', [chapter, ev('dir'), bet()]), ctx({}));
    expect(c?.action).toBe('expire_not_delivered');
  });

  it('keeps an other_action promise with an enacted bill as a retype candidate', () => {
    const c = classify(
      promise('in_progress', [prop('P1'), bet()], { type: 'other_action' }),
      ctx({ P1: 'enacted' }),
    );
    expect(c?.action).toBe('keep_needs_decision');
    expect(c?.group).toBe('other_action with an enacted bill (retype candidate)');
    expect(
      classify(promise('in_progress', [ev('sou'), bet()], { type: 'other_action' }), ctx({}))
        ?.action,
    ).toBe('expire_not_delivered');
  });

  it('leaves inquiry promises and statistic or budget evidence to the other steps', () => {
    expect(
      classify(promise('in_progress', [ev('prop'), bet()], { type: 'inquiry' }), ctx({}))?.action,
    ).toBe('keep_needs_decision');
  });

  it('propStatusFrom tells enacted, late and lawless bills apart', () => {
    const status = propStatusFrom(
      {
        laws: {
          a: { ikraft: '2024-07-01', rskr: ['2023/24:200'] },
          b: { ikraft: '2027-01-01', rskr: ['2026/27:10'] },
          c: { ikraft: null, bets: ['2025/26:KU1'] },
        },
        byProp: { P1: ['a', 'b'], P2: ['b'], P3: ['c'] },
      },
      '2022-2026',
      true,
    );
    expect(status('P1')).toBe('enacted');
    expect(status('P2')).toBe('late');
    expect(status('P3')).toBe('late');
    expect(status('P9')).toBe('no_law');
  });

  it('propStatusFrom counts an undated law issued within the term as enacted (hemsida-29jr)', () => {
    const status = propStatusFrom(
      {
        laws: {
          a: { ikraft: null, rskr: ['2025/26:437'], issued: '2026-08-20' },
          b: { ikraft: null, rskr: ['2025/26:437'] },
          c: {
            ikraft: null,
            rskr: ['2025/26:437'],
            issued: '2026-08-20',
            omfattning: 'utgår genom 2027:1',
          },
          d: {
            ikraft: null,
            rskr: ['2025/26:437'],
            issued: '2026-08-20',
            start_set_by: ['2026:2001'],
          },
        },
        byProp: { P1: ['a'], P2: ['b'], P3: ['c'], P4: ['d'] },
      },
      '2022-2026',
      true,
    );
    expect(status('P1')).toBe('enacted');
    expect(status('P2')).toBe('late');
    expect(status('P3')).toBe('late');
    // The government has set its start by an ikraftträdandeförordning the register gives no date.
    expect(status('P4')).toBe('late');
  });

  it('propStatusFrom does not count an undated law while the term is running', () => {
    const status = propStatusFrom(
      {
        laws: { a: { ikraft: null, rskr: ['2025/26:437'], issued: '2026-08-20' } },
        byProp: { P1: ['a'] },
      },
      '2022-2026',
      false,
    );
    expect(status('P1')).toBe('late');
  });

  it('applyVerdict writes expired for the new action', () => {
    const p = promise('in_progress', [bet(), ev('dir')], {}, 'Ett direktiv finns.');
    const item = classify(p, ctx({}))!;
    expect(applyVerdict(p.verdict, p.verdict, item, '2026-12-26')?.value).toBe('expired');
  });
});

describe('failureImplying', () => {
  it('flags failure and absence wording', () => {
    expect(failureImplying('Åtgärden genomfördes inte.')).toBe(true);
    expect(failureImplying('Detta nämns inte i dokumenten.')).toBe(true);
    expect(failureImplying('Löftet är inte prövat mot dokument.')).toBe(false);
  });
});

describe('buildReport', () => {
  it('counts the groups and writes no unfulfilled candidates', () => {
    const r = buildReport(
      '2022-2026',
      [
        promise('unassessed'),
        promise('in_progress', [ev('dir')]),
        promise('in_progress', [ev('prop'), ev('sfs')]),
        promise('in_progress', [ev('bet'), ev('prop')]),
        promise('fulfilled', [ev('sfs')]),
      ],
      '2026-11-25',
    );
    expect(r.counts).toMatchObject({
      expire: 1,
      expireInquiryOnly: 1,
      ruleCheck: 1,
      keepNeedsDecision: 1,
      unfulfilledCandidates: 0,
    });
    expect(r.items).toHaveLength(4);
  });
});

describe('applyVerdict', () => {
  it('keeps the reasoning, appends the previous verdict to the history and validates', () => {
    const p = promise('unassessed');
    p.verdict.history = [
      { value: 'unassessed', assessedBy: 'ai', reasoning: 'older', date: '2025-01-01' },
    ];
    const v = applyVerdict(p.verdict, p.verdict, classify(p)!, '2026-11-26')!;
    expect(v.value).toBe('expired');
    expect(v.assessedBy).toBe('ai');
    expect(v.reasoning).toBe(p.verdict.reasoning);
    expect(v.history).toHaveLength(2);
    expect(v.history[1]).toMatchObject({ value: 'unassessed', date: '2026-01-01' });
    expect(promiseSchema.safeParse({ ...p, verdict: v }).success).toBe(true);
  });

  it('leaves the reasoning untouched and fills an empty one', () => {
    const bad = promise('unassessed', [], {}, 'Åtgärden genomfördes inte.');
    expect(applyVerdict(bad.verdict, bad.verdict, classify(bad)!, 'd', true)!.reasoning).toBe(
      'Åtgärden genomfördes inte.',
    );
    const empty = promise('unassessed', [], {}, '');
    expect(applyVerdict(empty.verdict, empty.verdict, classify(empty)!, 'd')!.reasoning).toBe(
      EXPIRED_FALLBACK,
    );
  });

  it('does nothing for a flagged or kept promise', () => {
    const p = promise('in_progress', [ev('prop')]);
    expect(applyVerdict(p.verdict, p.verdict, classify(p)!, 'd')).toBeNull();
  });
});

describe('resolveBaseVerdict', () => {
  const current = promise('unassessed').verdict;
  it('uses the base file, not the working tree', () => {
    const base = promise('unassessed', [], {}, 'på basen');
    const warnings: string[] = [];
    const v = resolveBaseVerdict(JSON.stringify(base), current, (m) => warnings.push(m), 'p1');
    expect(v.reasoning).toBe('på basen');
    expect(warnings).toEqual([]);
  });
  it('falls back with a warning only when the file is missing on the base', () => {
    const warnings: string[] = [];
    expect(resolveBaseVerdict(null, current, (m) => warnings.push(m), 'p1')).toBe(current);
    expect(warnings).toHaveLength(1);
  });
  it('throws on a base file that does not parse', () => {
    expect(() => resolveBaseVerdict('{}', current, () => {})).toThrow();
  });
});

describe('fulfilled-only qualification', () => {
  it('flags an other_action promise with a bet that passes fulfilled but not partially_fulfilled', () => {
    const c = classify(promise('in_progress', [ev('prop'), ev('bet')], { type: 'other_action' }));
    expect(c?.action).toBe('rule_check');
    expect(c?.proposedVerdict).toBe('fulfilled');
  });
});

describe('contradicting and unicode cases', () => {
  it('flags an expired-group promise that carries a contradicts bet', () => {
    const c = classify(
      promise('in_progress', [ev('dir'), ev('bet', { relevance: 'contradicts' })]),
    );
    expect(c?.action).toBe('expire_inquiry_only');
    expect(c?.contradicts).toBe(true);
    expect(classify(promise('unassessed', [ev('bet')]))?.contradicts).toBe(false);
  });
  it('matches failure wording next to Swedish letters', () => {
    expect(failureImplying('Det misslyckades.')).toBe(true);
    expect(failureImplying('Åtgärden är övergiven.')).toBe(true);
    expect(failureImplying('Förbrutit är ett annat ord.')).toBe(false);
  });
});

describe('apply with a rewritten working tree', () => {
  const base = promise('unassessed', [], {}, 'Åtgärden genomfördes inte.');
  const current = promise('unassessed', [], {}, 'Löftet har inte prövats mot något dokument.');
  it('writes the working-tree reasoning and the base verdict into the history', () => {
    const v = applyVerdict(base.verdict, current.verdict, classify(current)!, 'd')!;
    expect(v.reasoning).toBe(current.verdict.reasoning);
    expect(v.history.at(-1)?.reasoning).toBe('Åtgärden genomfördes inte.');
  });
  it('refuses a failure-implying reasoning that would be written', () => {
    expect(() => applyVerdict(current.verdict, base.verdict, classify(base)!, 'd')).toThrow(
      /failure-implying/,
    );
  });
});

describe('inKeyOrder', () => {
  it('keeps existing key order and places a new key after its canonical predecessor', () => {
    const existing = { value: 'unassessed', date: 'x', reasoning: 'r', history: [] };
    const next = { value: 'expired', assessedBy: 'ai', reasoning: 'r', date: 'd', history: [1] };
    expect(Object.keys(inKeyOrder(existing, next))).toEqual([
      'value',
      'assessedBy',
      'date',
      'reasoning',
      'history',
    ]);
  });
});

describe('withIdPrefix', () => {
  const items = [{ id: 'tido-a' }, { id: 'val2022-l-b' }];
  it('keeps only matching ids, and everything without a prefix', () => {
    expect(withIdPrefix(items, 'tido-')).toEqual([{ id: 'tido-a' }]);
    expect(withIdPrefix(items, undefined)).toEqual(items);
  });
});
