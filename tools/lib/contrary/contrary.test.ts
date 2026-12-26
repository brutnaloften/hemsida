import { describe, expect, it } from 'vitest';
import { promiseSchema } from '../schema.ts';
import type { PromiseRecord } from '../schema.ts';
import {
  findContraryCandidates,
  isOpenTarget,
  newDecisions,
  sharedKeywords,
  topicOverlap,
} from './candidates.ts';
import { betMaterial, lawMaterial, quoteInText } from './material.ts';
import type { DecisionMaterial, DecisionPoint } from './material.ts';
import {
  acceptJudgement,
  buildContraryPrompt,
  ContraryJudgeError,
  createFakeContraryJudge,
  parseApiContrary,
  type ContraryJudgement,
} from './judge.ts';
import { applyBroken } from './apply.ts';
import {
  KU9,
  KU9_POINTS,
  KU9_TEXT,
  M_ABORTION,
  OTHER_CONSTITUTIONAL,
  PROTECT,
  SFS1894,
  SFS1894_TEXT,
  SOU3,
  TEAR_UP,
} from './contrary.fixtures.ts';

const ALL = [PROTECT, TEAR_UP, OTHER_CONSTITUTIONAL, M_ABORTION];
const with_ = (p: PromiseRecord, over: Record<string, unknown>) =>
  promiseSchema.parse({ ...p, ...over });
const points = KU9_POINTS as unknown as DecisionPoint[];

describe('contrary candidates', () => {
  it("flags C's tear-up promise from the decisions linked to its protect promise (the KU9 case)", () => {
    const targets = findContraryCandidates(ALL, newDecisions([PROTECT]));
    expect(targets.map((t) => t.promise.id)).toEqual([TEAR_UP.id]);
    const [t] = targets;
    expect(t!.decisions.map((d) => d.entry.designation)).toEqual([
      'SFS 2026:1894',
      'Bet. 2026/27:KU9',
    ]);
    expect(t!.decisions[1]!.overlap).toEqual([
      'keyword abort',
      'keyword aborträtt',
      'shared document HE01SoU3',
    ]);
    expect(t!.decisions[1]!.sourceIds).toEqual([PROTECT.id]);
  });

  it('only counts decisions new against the base', () => {
    const base = new Map([
      [
        PROTECT.id,
        with_(PROTECT, {
          verdict: { value: 'unassessed', reasoning: '', date: '2026-11-25', history: [] },
          evidence: [SOU3, KU9],
        }),
      ],
    ]);
    expect(newDecisions([PROTECT], base).map((d) => d.entry.dok_id)).toEqual(['sfs-2026-1894']);
    expect(newDecisions([PROTECT], new Map([[PROTECT.id, undefined]]))).toHaveLength(3);
    expect(newDecisions([PROTECT], new Map([[PROTECT.id, PROTECT]]))).toHaveLength(0);
  });

  it('needs a shared document or two shared keywords', () => {
    expect(sharedKeywords(['Abort', 'EU'], ['aborträtt', 'eu'])).toEqual(['abort']);
    expect(topicOverlap(PROTECT, OTHER_CONSTITUTIONAL)).toEqual([]);
    expect(topicOverlap(PROTECT, TEAR_UP, 'HE01SoU3')).toEqual([
      'keyword abort',
      'keyword aborträtt',
    ]);
  });

  it('skips closed, hand-set, budget and other-party promises', () => {
    expect(isOpenTarget(TEAR_UP)).toBe(true);
    expect(isOpenTarget(PROTECT)).toBe(false);
    const prop = { ...SOU3, kind: 'prop', dok_id: 'HD0378', designation: 'Prop. 2025/26:78' };
    const handSet = with_(TEAR_UP, {
      verdict: { value: 'in_progress', reasoning: 'Pågår.', date: '2026-12-01', history: [] },
      evidence: [SOU3, prop],
    });
    expect(isOpenTarget(handSet)).toBe(false);
    expect(
      isOpenTarget(with_(handSet, { verdict: { ...handSet.verdict, assessedBy: 'ai' } })),
    ).toBe(true);
    expect(findContraryCandidates([PROTECT, handSet, M_ABORTION], newDecisions([PROTECT]))).toEqual(
      [],
    );
  });

  it('never tests a law against an opposition-only promise, only a betänkande', () => {
    const opp = with_(TEAR_UP, { roles: { C: 'opposition' } });
    const protect = with_(PROTECT, { roles: { C: 'opposition' } });
    const [t] = findContraryCandidates([protect, opp], newDecisions([protect]));
    expect(t!.decisions.map((d) => d.entry.kind)).toEqual(['bet']);
  });

  it('tests a decision already tagged contradicts on the same promise', () => {
    const tagged = with_(TEAR_UP, { evidence: [SOU3, { ...KU9, relevance: 'contradicts' }] });
    const [t] = findContraryCandidates([tagged], newDecisions([tagged]));
    expect(t!.promise.id).toBe(TEAR_UP.id);
    expect(t!.decisions.map((d) => [d.entry.dok_id, d.overlap])).toEqual([
      ['HE01KU9', ['tagged contradicts']],
    ]);
  });
});

describe('contrary material', () => {
  it("shows the committee's proposal, the keyword passages and each party's special statement", () => {
    const m = betMaterial(KU9, [PROTECT.id], KU9_TEXT, TEAR_UP.keywords, points);
    expect(m.excerpt).toContain('Riksdagen antar det vilande förslaget');
    expect(m.excerpt).toContain('begränsningar av aborträtten');
    expect(m.excerpt).not.toContain('invändningar');
    expect(m.dissents).toEqual([
      expect.objectContaining({
        kind: 'special_statement',
        parties: ['C'],
        text: expect.stringContaining('kan endast antas eller förkastas i sin helhet'),
      }),
    ]);
  });

  it('takes windows around keyword hits of a law', () => {
    const m = lawMaterial(SFS1894, [PROTECT.id], SFS1894_TEXT, ['graviditet']);
    expect(m.excerpt).toContain('rätten att avbryta en graviditet');
    expect(m.points).toEqual([]);
  });

  it('checks quotes verbatim, ignoring whitespace, and refuses short ones', () => {
    expect(quoteInText('får särskilda  begränsningar\ngöras genom lag', SFS1894_TEXT)).toBe(true);
    expect(quoteInText('får särskilda begränsningar göras i lag', SFS1894_TEXT)).toBe(false);
    expect(quoteInText('graviditet', SFS1894_TEXT)).toBe(false);
  });
});

describe('contrary judge gate', () => {
  const ku9 = (): DecisionMaterial =>
    betMaterial(KU9, [PROTECT.id], KU9_TEXT, TEAR_UP.keywords, points);
  const law = (): DecisionMaterial =>
    lawMaterial(SFS1894, [PROTECT.id], SFS1894_TEXT, ['graviditet']);
  const QUOTE_KU9 =
    'särskilda begränsningar av aborträtten får göras genom lag för andra än svenska medborgare';
  const QUOTE_LAW = 'För andra än svenska medborgare här i riket får särskilda begränsningar göras';
  const REASONING =
    'Centerpartiet röstade för grundlagsändringen i Bet. 2026/27:KU9, som låter riksdagen begränsa aborträtten för andra än svenska medborgare. Partiet lovade att riva upp den möjligheten.';
  const judgement = (over: Partial<ContraryJudgement> = {}, d: object = {}): ContraryJudgement => ({
    decisions: [
      {
        dok_id: 'HE01KU9',
        label: 'contrary_act',
        confidence: 'high',
        quote: QUOTE_KU9,
        vote_punkt: '1',
        party_vote: 'yes',
        party_act_en: 'C voted yes',
        ...d,
      },
    ],
    broken: true,
    reasoning_sv: REASONING,
    reason_en: 'r',
    ...over,
  });
  const madeOn = '2026-06-01';

  it('accepts the party’s recorded vote on a contrary decision', () => {
    const a = acceptJudgement(TEAR_UP, [ku9()], judgement(), madeOn);
    expect(a.accepted).toBe(true);
    if (a.accepted) expect(a.acts[0]!.point?.punkt).toBe('1');
  });

  it.each([
    ['not broken', judgement({ broken: false }), /not broken/],
    ['medium confidence', judgement({}, { confidence: 'medium' }), /no contrary act/],
    [
      'a paraphrased quote',
      judgement(
        {},
        { quote: 'Centerpartiet röstade för att begränsa aborträtten för utlänningar' },
      ),
      /verbatim/,
    ],
    [
      'a point without the party’s vote',
      judgement({}, { vote_punkt: '2' }),
      /no recorded decision vote/,
    ],
    [
      'reasoning without the designation',
      judgement({ reasoning_sv: REASONING.replace('Bet. 2026/27:KU9', 'betänkandet') }),
      /cites no accepted/,
    ],
    [
      'a leaning first sentence',
      judgement({ reasoning_sv: `Detta visar att ${REASONING}` }),
      /stand on its own/,
    ],
  ])('rejects %s', (_, j, why) => {
    const a = acceptJudgement(TEAR_UP, [ku9()], j, madeOn);
    expect(a.accepted).toBe(false);
    if (!a.accepted) expect(a.why.join(' | ')).toMatch(why);
  });

  it('rejects a decision taken before the promise was made', () => {
    const a = acceptJudgement(TEAR_UP, [ku9()], judgement(), '2026-12-01');
    expect(a.accepted).toBe(false);
    if (!a.accepted) expect(a.why.join(' ')).toMatch(/before the promise was made/);
  });

  it('accepts a law only for a promise with a government or support party', () => {
    const j = judgement(
      { reasoning_sv: REASONING.replace('Bet. 2026/27:KU9', 'SFS 2026:1894') },
      {
        dok_id: 'sfs-2026-1894',
        quote: QUOTE_LAW,
        vote_punkt: '',
        party_vote: '',
      },
    );
    expect(acceptJudgement(TEAR_UP, [law()], j, madeOn).accepted).toBe(true);
    const opp = with_(TEAR_UP, { roles: { C: 'opposition' } });
    expect(acceptJudgement(opp, [law()], j, madeOn).accepted).toBe(false);
    // A joint promise with an opposition party is not broken by the government's law.
    const joint = with_(TEAR_UP, {
      parties: ['C', 'S'],
      roles: { C: 'government', S: 'opposition' },
    });
    expect(acceptJudgement(joint, [law()], j, madeOn).accepted).toBe(false);
  });

  it("uses a law's issue date, not its in-force date, and fails closed without one", () => {
    const j = judgement(
      { reasoning_sv: REASONING.replace('Bet. 2026/27:KU9', 'SFS 2026:1894') },
      { dok_id: 'sfs-2026-1894', quote: QUOTE_LAW, vote_punkt: '', party_vote: '' },
    );
    expect(law().issued).toBe('2026-11-19');
    // Issued 19 Nov 2026, in force 1 Jan 2027: a promise made 1 Dec 2026 came after the decision.
    const late = acceptJudgement(TEAR_UP, [law()], j, '2026-12-01');
    expect(late.accepted).toBe(false);
    if (!late.accepted) expect(late.why.join(' ')).toMatch(/decided 2026-11-19, before/);
    const undated = lawMaterial(
      SFS1894,
      [PROTECT.id],
      SFS1894_TEXT.replace('Utfärdad den 19 november 2026. ', ''),
      ['graviditet'],
    );
    const r = acceptJudgement(TEAR_UP, [undated], j, madeOn);
    expect(r.accepted).toBe(false);
    if (!r.accepted) expect(r.why.join(' ')).toMatch(/no issue date/);
    const unknown = acceptJudgement(TEAR_UP, [ku9()], judgement(), undefined);
    expect(unknown.accepted).toBe(false);
    if (!unknown.accepted) expect(unknown.why.join(' ')).toMatch(/promise was made is unknown/);
  });

  it('needs the vote the judge named, cast by the party', () => {
    // C voted yes on point 1; a judge that calls a no the act is wrong about the record.
    const r = acceptJudgement(TEAR_UP, [ku9()], judgement({}, { party_vote: 'no' }), madeOn);
    expect(r.accepted).toBe(false);
    if (!r.accepted) expect(r.why.join(' ')).toMatch(/C did not vote no on point 1 \(C: yes\)/);
    const noVote = acceptJudgement(TEAR_UP, [ku9()], judgement({}, { party_vote: '' }), madeOn);
    expect(noVote.accepted).toBe(false);
    const cNo = [{ ...points[0]!, votes: { ...points[0]!.votes, C: 'no' } }] as DecisionPoint[];
    const m = betMaterial(KU9, [PROTECT.id], KU9_TEXT, TEAR_UP.keywords, cNo);
    expect(acceptJudgement(TEAR_UP, [m], judgement(), madeOn).accepted).toBe(false);
  });

  it('breaks a joint promise only when every party cast the act vote', () => {
    const joint = with_(TEAR_UP, {
      parties: ['C', 'L'],
      roles: { C: 'government', L: 'government' },
    });
    const pts = (votes: object) => [{ ...points[0]!, votes }] as unknown as DecisionPoint[];
    const m = (votes: object) =>
      betMaterial(KU9, [PROTECT.id], KU9_TEXT, TEAR_UP.keywords, pts(votes));
    expect(acceptJudgement(joint, [m({ C: 'yes', L: 'yes' })], judgement(), madeOn).accepted).toBe(
      true,
    );
    const split = acceptJudgement(joint, [m({ C: 'yes', L: 'no' })], judgement(), madeOn);
    expect(split.accepted).toBe(false);
    if (!split.accepted) expect(split.why.join(' ')).toMatch(/L did not vote yes/);
    // No recorded vote for one party: no broken.
    expect(acceptJudgement(joint, [m({ C: 'yes' })], judgement(), madeOn).accepted).toBe(false);
    expect(
      acceptJudgement(joint, [m({ C: 'yes', L: 'absent' })], judgement(), madeOn).accepted,
    ).toBe(false);
  });

  it('rejects a yes on a point the party reserved itself against', () => {
    const withReservation = (heading: string) =>
      KU9_TEXT.replace(
        '&lt;p class="Avsnittsrubrik"&gt;&lt;span&gt;Särskilda yttranden',
        `&lt;p class="Avsnittsrubrik"&gt;&lt;span&gt;Reservationer&lt;/span&gt;&lt;/p&gt;
&lt;p class="Reservationsrubrik"&gt;&lt;span&gt;${heading}&lt;/span&gt;&lt;/p&gt;
&lt;p&gt;&lt;span&gt;Riksdagen borde ha avslagit förslaget i denna del.&lt;/span&gt;&lt;/p&gt;
&lt;p class="Avsnittsrubrik"&gt;&lt;span&gt;Särskilda yttranden`,
      );
    const material = (heading: string) =>
      betMaterial(KU9, [PROTECT.id], withReservation(heading), TEAR_UP.keywords, points);
    const onPoint = material('1.\tVilande förslag, punkt 1 (C)');
    expect(onPoint.dissents.some((d) => d.kind === 'reservation' && d.parties.includes('C'))).toBe(
      true,
    );
    const r = acceptJudgement(TEAR_UP, [onPoint], judgement(), madeOn);
    expect(r.accepted).toBe(false);
    if (!r.accepted) expect(r.why.join(' ')).toMatch(/C reserved against point 1/);
    // A reservation on another point does not count; the special statement never does.
    expect(
      acceptJudgement(TEAR_UP, [material('2.\tAnnat, punkt 2 (C)')], judgement(), madeOn).accepted,
    ).toBe(true);
  });

  it('keeps a medium contrary act as "works against", and never lets the reasoning cite a dropped one', () => {
    const both: ContraryJudgement = {
      ...judgement(),
      decisions: [
        judgement().decisions[0]!,
        {
          dok_id: 'sfs-2026-1894',
          label: 'contrary_act',
          confidence: 'medium',
          quote: QUOTE_LAW,
          vote_punkt: '',
          party_vote: '',
          party_act_en: 'x',
        },
      ],
      reasoning_sv: `${REASONING} Lagen SFS 2026:1894 träder i kraft den 1 januari 2027.`,
    };
    const a = acceptJudgement(TEAR_UP, [ku9(), law()], both, madeOn);
    expect(a.accepted).toBe(true);
    if (a.accepted)
      expect(a.against.map((x) => x.material.entry.dok_id)).toEqual(['sfs-2026-1894']);
    const dropped = {
      ...both,
      decisions: [
        both.decisions[0]!,
        { ...both.decisions[1]!, quote: 'inte i texten alls, ett påhittat citat som inte finns' },
      ],
    };
    const r = acceptJudgement(TEAR_UP, [ku9(), law()], dropped, madeOn);
    expect(r.accepted).toBe(false);
    if (!r.accepted) expect(r.why[0]).toMatch(/SFS 2026:1894, which did not pass/);
  });

  it('runs the fake judge end to end on the KU9 case', async () => {
    const materials = [ku9()];
    const prompt = buildContraryPrompt(TEAR_UP, materials, madeOn, '2026-12-26');
    expect(prompt).toContain('Punkt 1 (Vilande förslag)');
    expect(prompt).toContain('C: yes');
    expect(prompt).toContain('Särskilt yttrande Vilande förslag (C) [C]');
    const { judgement: j } = await createFakeContraryJudge().judge(prompt);
    expect(j.broken).toBe(true);
    expect(acceptJudgement(TEAR_UP, materials, j, madeOn).accepted).toBe(true);
    // A promise that does not ask to undo anything is never broken by the fake judge.
    const { judgement: none } = await createFakeContraryJudge().judge(
      buildContraryPrompt(M_ABORTION, materials, madeOn, '2026-12-26'),
    );
    expect(none.broken).toBe(false);
  });
});

describe('parseApiContrary', () => {
  it('records the cost of a paid answer that does not parse', () => {
    const usage = { input_tokens: 1_000_000, output_tokens: 0 };
    let err: unknown;
    try {
      parseApiContrary({ content: [{ type: 'text' }], usage }, 'claude-opus-5-5');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ContraryJudgeError);
    expect((err as ContraryJudgeError).cost_usd).toBeGreaterThan(0);
    expect(() =>
      parseApiContrary(
        { content: [{ type: 'tool_use', name: 'contrary', input: { broken: true } }], usage },
        'claude-opus-5-5',
      ),
    ).toThrow(ContraryJudgeError);
  });
});

describe('applyBroken', () => {
  const accepted = (promise: PromiseRecord) => {
    const m = betMaterial(KU9, [PROTECT.id], KU9_TEXT, promise.keywords, points);
    const a = acceptJudgement(
      promise,
      [m],
      {
        decisions: [
          {
            dok_id: 'HE01KU9',
            label: 'contrary_act',
            confidence: 'high',
            quote: 'särskilda begränsningar av aborträtten får göras genom lag',
            vote_punkt: '1',
            party_vote: 'yes',
            party_act_en: 'C voted yes',
          },
        ],
        broken: true,
        reasoning_sv:
          'Centerpartiet röstade för grundlagsändringen i Bet. 2026/27:KU9, som låter riksdagen begränsa aborträtten för andra än svenska medborgare.',
        reason_en: 'r',
      },
      '2026-06-01',
    );
    if (!a.accepted) throw new Error(a.why.join('; '));
    return a;
  };

  it('writes the vote as contradicts evidence and a broken verdict that passes the schema', () => {
    const r = applyBroken(TEAR_UP, accepted(TEAR_UP), '2026-12-26');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.promise.verdict).toMatchObject({
      value: 'broken',
      assessedBy: 'ai',
      date: '2026-12-26',
    });
    expect(r.promise.verdict.history.at(-1)).toMatchObject({
      value: 'unassessed',
      date: '2026-11-25',
    });
    const entry = r.promise.evidence.find((e) => 'dok_id' in e && e.dok_id === 'HE01KU9');
    expect(entry).toMatchObject({
      relevance: 'contradicts',
      votes: { C: 'yes' },
      vote_point: { punkt: '1', rubrik: 'Vilande förslag' },
    });
    // The betänkande the promise already had stays.
    expect(r.promise.evidence.some((e) => 'dok_id' in e && e.dok_id === 'HE01SoU3')).toBe(true);
  });

  it('drops stale Klart / Återstår lists', () => {
    const withProgress = {
      ...TEAR_UP,
      progress: { done: [], remaining: [], against: [] },
    } as unknown as PromiseRecord;
    const r = applyBroken(withProgress, accepted(TEAR_UP), '2026-12-26');
    expect(r.ok && 'progress' in r.promise).toBe(false);
  });
});
