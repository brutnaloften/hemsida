import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildDecisionIndex,
  buildMotionIndex,
  cardRelevance,
  cardVotes,
  documentTrail,
  trailParts,
  groupEvidence,
  groupSteps,
  motionCard,
  ruledOutPairs,
  trailMark,
  type GroupedStep,
} from '@/lib/decision-group';
import { buildPromiseIndex, touchedPromises } from '@/lib/decision-page';
import { buildTimelineSteps, uniqueDocuments } from '@/lib/promise-page';
import { decisionSchema, type Decision } from '@/schema/decision';
import { motionSchema, type Motion } from '@/schema/motion';
import {
  isRiksdagEvidence,
  promiseSchema,
  type PromiseRecord,
  type RiksdagEvidence,
} from '@/schema/promise';

const data = new URL('../data/', import.meta.url);
const read = <T>(dir: string, parse: (value: unknown) => T): T[] =>
  readdirSync(data).flatMap((term) => {
    let files: string[];
    try {
      files = readdirSync(new URL(`${term}/${dir}/`, data));
    } catch {
      return [];
    }
    return files
      .filter((f) => f.endsWith('.json'))
      .map((f) =>
        parse(JSON.parse(readFileSync(new URL(`${term}/${dir}/${f}`, data), 'utf8')) as unknown),
      );
  });

const decisions = read<Decision>('decisions', (v) => decisionSchema.parse(v));
const promises = read<PromiseRecord>('promises', (v) => promiseSchema.parse(v));
const index = buildDecisionIndex(decisions);
const byId = new Map(promises.map((p) => [p.id, p]));
const L = byId.get('val2022-l-fortsatt-inblandning-av-fossilfria-branslen')!;

const documentsIn = (steps: readonly GroupedStep[]): RiksdagEvidence[] =>
  steps.flatMap((s) =>
    s.type === 'decision' ? s.group.entries : s.type === 'document' ? [s.evidence] : [],
  );
const ids = (docs: readonly RiksdagEvidence[]) => docs.map((d) => d.dok_id).sort();

const entry = (
  kind: RiksdagEvidence['kind'],
  dok_id: string,
  relevance: RiksdagEvidence['relevance'] = 'full',
): RiksdagEvidence => ({
  kind,
  dok_id,
  designation: dok_id,
  title: dok_id,
  date: '2023-01-01',
  url: 'https://data.riksdagen.se/',
  relevance,
  note: null,
});

const decision = (id: string, over: Partial<Decision> = {}): Decision => ({
  id,
  term: '2022-2026',
  dok_id: id,
  rm: '2023/24',
  beteckning: id,
  title: id,
  committee: 'MJU',
  date: '2023-11-30',
  published: '2023-11-23',
  outcome: 'adopted',
  summary: [],
  proposals: [{ dok_id: `prop-${id}`, designation: '2023/24:28', title: '', kind: 'proposition' }],
  laws: [],
  points: [],
  main_point: null,
  motions: [],
  ...over,
});

describe('groupEvidence', () => {
  it('folds prop, bet and sfs of one decision, in pipeline order', () => {
    const laws = [{ sfs: '2023:823', title: '', base_sfs: '2017:1201', in_force: null }];
    const i = buildDecisionIndex([decision('a', { laws })]);
    const out = groupEvidence(
      [entry('sfs', 'sfs-2023-823'), entry('dir', 'x'), entry('bet', 'a'), entry('prop', 'prop-a')],
      i,
    );
    expect(out.map((g) => g.type)).toEqual(['decision', 'document']);
    expect(out[0]!.type === 'decision' && out[0]!.group.entries.map((e) => e.kind)).toEqual([
      'prop',
      'bet',
      'sfs',
    ]);
  });

  it('leaves a proposal or a law that several decisions share as its own entry', () => {
    const shared = {
      proposals: [
        { dok_id: 'p', designation: '2023/24:28', title: '', kind: 'proposition' as const },
      ],
      laws: [{ sfs: '2023:1', title: '', base_sfs: '2000:1', in_force: null }],
    };
    const i = buildDecisionIndex([decision('a', shared), decision('b', shared)]);
    const out = groupEvidence([entry('prop', 'p'), entry('sfs', 'sfs-2023-1')], i);
    expect(out.map((g) => g.type)).toEqual(['document', 'document']);
  });

  it('keeps the proposal of a rejected or budget decision apart', () => {
    const budget = decision('b', {
      proposals: [{ dok_id: 'p1', designation: '2023/24:1', title: '', kind: 'proposition' }],
    });
    const i = buildDecisionIndex([decision('a', { outcome: 'rejected' }), budget]);
    const out = groupEvidence([entry('prop', 'prop-a'), entry('prop', 'p1')], i);
    expect(out.map((g) => g.type)).toEqual(['document', 'document']);
  });
});

describe('documentTrail', () => {
  const laws = [{ sfs: '2023:823', title: '', base_sfs: '2017:1201', in_force: null }];
  const trail = (d: Decision) =>
    documentTrail({ decision: d, entries: [entry('bet', 'a')] }, buildDecisionIndex([d]), {
      id: 'p',
    }).map((t) => t.kind);

  it('lists an uncited law only where a proposal identifies the decision', () => {
    expect(trail(decision('a', { laws }))).toEqual(['prop', 'bet', 'sfs']);
    expect(trail(decision('a', { laws, proposals: [] }))).toEqual(['bet']);
  });

  const d = decision('a', { laws });
  const group = { decision: d, entries: [entry('bet', 'a')] };

  it('tells an uncited document from a cited full one', () => {
    const marks = documentTrail(group, buildDecisionIndex([d]), { id: 'p' }).map((t) => [
      t.kind,
      trailMark(t, false),
      trailMark(t, true),
    ]);
    expect(marks).toEqual([
      ['prop', 'unlinked', 'unlinked'],
      ['bet', undefined, undefined],
      ['sfs', 'unlinked', 'unlinked'],
    ]);
  });

  it('does not call a document cited elsewhere on the page unlinked', () => {
    const cited = [entry('prop', 'prop-a')];
    const [prop] = documentTrail(group, buildDecisionIndex([d]), { id: 'p', cited });
    expect(trailMark(prop!, false)).toBeUndefined();
  });

  it('leaves out a law judged not to deliver the promise, but never a cited one', () => {
    const ruledOut = ruledOutPairs(['p::sfs-2023-823'], {});
    const index = buildDecisionIndex([d], ruledOut);
    const kinds = (entries: RiksdagEvidence[], id = 'p') =>
      documentTrail({ decision: d, entries }, index, { id }).map((t) => t.kind);
    expect(kinds(group.entries)).toEqual(['prop', 'bet']);
    expect(kinds(group.entries, 'q')).toEqual(['prop', 'bet', 'sfs']);
    expect(kinds([entry('sfs', 'sfs-2023-823')])).toContain('sfs');
  });

  it('lets an override decide over the judge', () => {
    const out = ruledOutPairs(['a::x', 'b::y'], {
      'a::x': { label: 'full' },
      'c::z': { label: 'none' },
    });
    expect([...out].sort()).toEqual(['b::y', 'c::z']);
  });
});

describe('cardRelevance', () => {
  it('marks the card when the bet entry works against the promise', () => {
    expect(cardRelevance([entry('bet', 'a', 'contradicts'), entry('sfs', 's', 'partial')])).toEqual(
      {
        mark: 'contradicts',
        mixed: true,
      },
    );
    expect(cardRelevance([entry('prop', 'p', 'contradicts'), entry('bet', 'a')])).toEqual({
      mark: 'full',
      mixed: true,
    });
    expect(cardRelevance([entry('bet', 'a', 'partial')])).toEqual({
      mark: 'partial',
      mixed: false,
    });
  });
});

describe('cardVotes', () => {
  it('gives one line per party with a recorded stance', () => {
    const bet = { ...entry('bet', 'a'), votes: { L: 'yes' as const } };
    expect(cardVotes({ decision: decision('a'), entries: [bet] }, ['M', 'L'])).toEqual([
      { party: 'L', stance: 'yes' },
    ]);
  });
});

describe('the Liberalerna reduktionsplikt promise', () => {
  const before = buildTimelineSteps(L, undefined);
  const after = groupSteps(before, index);
  const shown = (steps: readonly GroupedStep[]) => steps.filter((s) => s.type !== 'missing');

  it('goes from eight entries to five, at the decision dates', () => {
    expect(shown(before)).toHaveLength(8);
    expect(shown(after).map((s) => s.type)).toEqual([
      'promise',
      'agreement',
      'decision',
      'document',
      'decision',
    ]);
    const cards = after.flatMap((s) => (s.type === 'decision' ? [s.group] : []));
    expect(cards.map((g) => g.decision.date)).toEqual(['2023-11-30', '2025-05-22']);
    expect(cardVotes(cards[0]!, L.parties)).toEqual([{ party: 'L', stance: 'yes' }]);
    expect(documentTrail(cards[0]!, index, L).map((t) => t.label)).toEqual([
      'Prop. 2023/24:28',
      'Bet. 2023/24:MJU5',
      'SFS 2023:823',
    ]);
  });
});

describe('every promise', () => {
  const linkIndex = buildPromiseIndex(promises);

  it('keeps every evidence entry after grouping', () => {
    let cards = 0;
    for (const p of promises) {
      const before = buildTimelineSteps(p, undefined);
      const after = groupSteps(before, index);
      const expected = uniqueDocuments(p.evidence.filter(isRiksdagEvidence));
      const got = documentsIn(after);
      expect(ids(got), p.id).toEqual(ids(expected));
      expect(new Set(got).size, p.id).toBe(got.length);
      const rest = (steps: readonly GroupedStep[]) =>
        steps.filter((s) => s.type !== 'document' && s.type !== 'decision');
      expect(rest(after), p.id).toEqual(rest(before));

      for (const s of after) {
        if (s.type !== 'decision') continue;
        cards++;
        // The card shows each of its entries in the trail, and the decision page lists the promise.
        const trail = documentTrail(s.group, index, p).flatMap((t) => (t.entry ? [t.entry] : []));
        expect(ids(trail), p.id).toEqual(ids(s.group.entries));
        const touched = touchedPromises(s.group.decision, linkIndex, index.handlers);
        expect(
          [...touched.same, ...touched.against].map((t) => t.promise.id),
          p.id,
        ).toContain(p.id);
      }
    }
    expect(cards).toBeGreaterThan(0);
  });
});

it('splits a trail document into a label and a value', () => {
  const d = decision('a', {
    laws: [{ sfs: '2023:823', title: '', base_sfs: '2017:1201', in_force: null }],
  });
  const trail = documentTrail({ decision: d, entries: [] }, buildDecisionIndex([d]), { id: 'p' });
  expect(trail.map((t) => trailParts(t, d))).toEqual([
    { term: 'Proposition', value: '2023/24:28' },
    { term: 'Betänkande', value: '2023/24:a' },
    { term: 'Lag', value: 'SFS 2023:823' },
  ]);
});

describe('motionCard', () => {
  const motions = read<Motion>('motions', (v) => motionSchema.parse(v));
  const motionIndex = buildMotionIndex(motions, decisions);
  const byDokId = new Map(motions.map((m) => [m.dok_id, m]));
  const entries = promises.flatMap((p) =>
    p.evidence.filter(isRiksdagEvidence).filter((e) => e.kind === 'mot'),
  );
  const card = (id: string) =>
    motionCard(entry('mot', motions.find((m) => m.id === id)!.dok_id), motionIndex, '2027-01-01')!;

  it('makes a card of every mot entry whose motion has a page, and of no other', () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      expect(motionCard(e, motionIndex)?.motion).toBe(byDokId.get(e.dok_id));
    }
    expect(motionCard(entry('mot', 'none'), motionIndex)).toBeUndefined();
    expect(motionCard(entry('bet', motions[0]!.dok_id), motionIndex)).toBeUndefined();
  });

  it('shows a vote only when it is about every yrkande', () => {
    for (const m of motions) {
      const { votes } = motionCard(entry('mot', m.dok_id), motionIndex, '2027-01-01')!;
      if (votes) expect(votes.yrkanden).toHaveLength(m.yrkanden.length);
    }
  });

  it('says that the badge covers the whole motion when the answers differ', () => {
    // The promise's own yrkande 4 is rejected, another yrkande of the motion is adopted.
    const mixed = card('2022-23-2112');
    expect(mixed).toMatchObject({
      scope: 'Hela motionen, elva yrkanden',
      answer: 'Riksdagen avslår tio yrkanden och bifaller ett yrkande',
      tone: 'mixed',
      rest: undefined,
      countNote: undefined,
      votes: undefined,
    });
    expect(card('2024-25-2151')).toMatchObject({ scope: undefined, countNote: undefined });
  });

  it('keeps one sentence in the badge and the open yrkanden below it', () => {
    const base = motions.find((m) => m.yrkanden.length > 1)!;
    const of = (chambers: (string | null)[]) => {
      const motion: Motion = {
        ...base,
        term: '2026-2030',
        yrkanden: chambers.map((chamber, i) => ({
          number: String(i + 1),
          text: 'x',
          committee: null,
          chamber,
          report: null,
        })),
      };
      const index = buildMotionIndex([motion], []);
      return motionCard(entry('mot', motion.dok_id), index, '2027-01-01')!;
    };
    expect(of(['Avslag', null])).toMatchObject({
      scope: 'Hela motionen, två yrkanden',
      answer: 'Riksdagen avslår ett yrkande',
      rest: 'Ett yrkande är inte avgjort.',
      tone: 'neutral',
    });
    expect(of(['Avslag', 'Avslag'])).toMatchObject({ tone: 'no', rest: undefined });
    expect(of(['Bifall', 'Bifall'])).toMatchObject({ tone: 'yes', rest: undefined });
  });

  it('says how many yrkanden there are when the answer to all of them is not in', () => {
    const base = motions.find((m) => m.yrkanden.length > 1)!;
    const unanswered = (count: number) => {
      const motion: Motion = {
        ...base,
        term: '2026-2030',
        yrkanden: Array.from({ length: count }, (_, i) => ({
          number: String(i + 1),
          text: 'x',
          committee: null,
          chamber: null,
          report: null,
        })),
      };
      return (today: string) =>
        motionCard(entry('mot', motion.dok_id), buildMotionIndex([motion], []), today)!;
    };
    // Pending during the term, missing from the data once it is over.
    for (const today of ['2027-01-01', '2031-01-01']) {
      expect(unanswered(5)(today).countNote).toBe('Motionen har fem yrkanden.');
      expect(unanswered(1)(today).countNote).toBeUndefined();
    }
  });
});
