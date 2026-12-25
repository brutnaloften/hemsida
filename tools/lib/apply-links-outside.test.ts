import { describe, expect, it } from 'vitest';
import { promiseSchema } from './schema.ts';
import {
  applyLinksIncremental,
  outsidePropsForJudging,
  preExpiryVerdict,
  REOPENS_EXPIRED,
  sfsJudgements,
  withOutsideLawPairs,
  type JudgedPair,
  type OutsideUnjudgedProp,
  type SfsJudgement,
  type StoreDocument,
} from './apply-links.ts';

const pair = (document_id: string, label: JudgedPair['label'], proposed = true): JudgedPair => ({
  promise_id: 'p',
  document_id,
  label,
  stage: 'preparatory',
  confidence: 'high',
  proposed,
});
const j = (label: SfsJudgement['label'], confidence: SfsJudgement['confidence'] = 'high') => ({
  label,
  confidence,
  missing_sv: '',
});

describe('withOutsideLawPairs', () => {
  const outside = [{ id: 'p::sfs-2024-1', promise_id: 'p', sfs: '2024:1', prop_ids: ['HC031'] }];
  it('links the law proposition when the law delivers', () => {
    const out = withOutsideLawPairs(new Map(), outside, new Map([['p::sfs-2024-1', j('full')]]));
    expect(out.get('p')).toEqual([
      expect.objectContaining({ document_id: 'HC031', label: 'match', proposed: true }),
    ]);
    const partial = withOutsideLawPairs(
      new Map(),
      outside,
      new Map([['p::sfs-2024-1', j('weaker', 'medium')]]),
    );
    expect(partial.get('p')![0]).toMatchObject({ label: 'partial', confidence: 'medium' });
  });
  it('adds nothing for none, low confidence or a missing judgement', () => {
    for (const judgements of [
      new Map([['p::sfs-2024-1', j('none')]]),
      new Map([['p::sfs-2024-1', j('full', 'low')]]),
      new Map<string, SfsJudgement>(),
    ]) {
      expect(withOutsideLawPairs(new Map(), outside, judgements).get('p')).toBeUndefined();
    }
  });
  it('keeps a proposed pair, replaces a no_match one, and leaves the input alone', () => {
    const judgements = new Map([['p::sfs-2024-1', j('full')]]);
    const kept = new Map([['p', [pair('HC031', 'partial')]]]);
    expect(withOutsideLawPairs(kept, outside, judgements).get('p')).toEqual([
      pair('HC031', 'partial'),
    ]);
    const noMatch = new Map([['p', [pair('HC031', 'no_match', false), pair('X', 'match')]]]);
    const out = withOutsideLawPairs(noMatch, outside, judgements);
    expect(out.get('p')!.map((p) => `${p.document_id}:${p.label}`)).toEqual([
      'X:match',
      'HC031:match',
    ]);
    expect(noMatch.get('p')).toHaveLength(2);
  });
});

describe('withOutsideLawPairs on a law that cites several propositions (hemsida-iliq)', () => {
  const doc = (dok_id: string, beteckning: string, titel: string): StoreDocument => ({
    dok_id,
    doktyp: 'prop',
    rm: '2025/26',
    beteckning,
    titel,
    datum: '2026-03-01',
    url: `https://data.riksdagen.se/dokument/${dok_id}.html`,
  });
  const docs = new Map([
    ['HD03194', doc('HD03194', '194', 'Nya läroplaner')],
    ['HD03196', doc('HD03196', '196', 'Tid för undervisningsuppdraget')],
    ['HD03198', doc('HD03198', '198', 'Bättre förutsättningar för yrkesutbildning')],
    ['HD031', doc('HD031', '1', 'Budgetpropositionen för 2026')],
    ['HD0399', doc('HD0399', '99', 'Vårändringsbudget för 2026')],
  ]);
  const law = (prop_ids: string[]) => [
    { id: 'p::sfs-2026-1243', promise_id: 'p', sfs: '2026:1243', prop_ids },
  ];
  const judgements = new Map([['p::sfs-2026-1243', j('partial')]]);
  const linked = (m: Map<string, JudgedPair[]>) =>
    (m.get('p') ?? []).map((x) => `${x.document_id}:${x.label}:${x.proposed}`);

  it('links no unjudged proposition and reports each one once', () => {
    const unjudged: OutsideUnjudgedProp[] = [];
    const out = withOutsideLawPairs(
      new Map(),
      [...law(['HD03194', 'HD03196', 'HD03198']), ...law(['HD03198', 'HD03194'])],
      judgements,
      { docs, unjudged },
    );
    expect(out.get('p')).toBeUndefined();
    expect(unjudged.map((u) => u.document_id)).toEqual(['HD03194', 'HD03196', 'HD03198']);
    expect(unjudged[0]).toEqual({
      promise_id: 'p',
      document_id: 'HD03194',
      sfs_id: 'p::sfs-2026-1243',
    });
  });

  it('keeps judged on-topic pairs and keeps a judged no_match out, unreported', () => {
    const unjudged: OutsideUnjudgedProp[] = [];
    const pairs = new Map([
      ['p', [pair('HD03194', 'partial'), pair('HD03198', 'no_match', false)]],
    ]);
    const out = withOutsideLawPairs(pairs, law(['HD03194', 'HD03196', 'HD03198']), judgements, {
      docs,
      unjudged,
    });
    expect(linked(out)).toEqual(['HD03194:partial:true', 'HD03198:no_match:false']);
    expect(unjudged.map((u) => u.document_id)).toEqual(['HD03196']);
  });

  it('still links the budget bills of such a law from the law side', () => {
    const unjudged: OutsideUnjudgedProp[] = [];
    const out = withOutsideLawPairs(
      new Map([['p', [pair('HD031', 'no_match', false)]]]),
      law(['HD031', 'HD0399', 'HD03198']),
      judgements,
      { docs, unjudged },
    );
    expect(linked(out)).toEqual(['HD031:partial:true', 'HD0399:partial:true']);
    expect(unjudged.map((u) => u.document_id)).toEqual(['HD03198']);
  });

  it('links the only proposition of a single-proposition law as before', () => {
    const out = withOutsideLawPairs(new Map(), law(['HD03198', 'HD03198']), judgements, { docs });
    expect(linked(out)).toEqual(['HD03198:partial:true']);
  });

  it('writes the unjudged propositions as an eval-pairs file for link-pairs', () => {
    const promise = { title: 'Minska dokumentationskraven', description: 'D', source: { id: 's' } };
    const file = outsidePropsForJudging(
      '2022-2026',
      [
        { promise_id: 'p', document_id: 'HD03198', sfs_id: 'p::sfs-2026-1243' },
        { promise_id: 'p', document_id: 'HD03194', sfs_id: 'p::sfs-2026-1243' },
        { promise_id: 'gone', document_id: 'HD03194', sfs_id: 'gone::sfs-2026-1243' },
      ],
      new Map([['p', promise]]),
      docs,
    );
    expect(file.pairs.map((x) => x.id)).toEqual(['p::HD03194', 'p::HD03198']);
    expect(file.pairs[1]).toMatchObject({
      promise_title: 'Minska dokumentationskraven',
      document_title: 'Bättre förutsättningar för yrkesutbildning',
      document_type: 'prop',
      label: null,
    });
    expect(file.pairs[1]!.snippet).toContain('Prop. 2025/26:198');
  });
});

describe('applyLinksIncremental and sfs notes (hemsida-iliq)', () => {
  const docs = new Map<string, StoreDocument>([
    [
      'P1',
      {
        dok_id: 'P1',
        doktyp: 'prop',
        rm: '2025/26',
        beteckning: '207',
        titel: 'T',
        datum: '2026-03-17',
        url: 'https://x/P1',
      },
    ],
  ]);
  const committed = promiseSchema.parse({
    id: 'p',
    term: '2022-2026',
    title: 'X',
    description: 'X',
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Arbetsmarknad',
    evidence: [
      {
        kind: 'prop',
        dok_id: 'P1',
        designation: 'Prop. 2025/26:207',
        title: 'T',
        date: '2026-03-17',
        url: 'https://x/P1',
        relevance: 'partial',
        note: null,
      },
      {
        kind: 'sfs',
        dok_id: 'sfs-2026-100',
        designation: 'SFS 2026:100',
        title: 'Lag (2026:100) om X',
        date: '2026-07-01',
        url: 'https://x',
        relevance: 'partial',
        note: 'Gammal felaktig text.',
      },
    ],
    verdict: {
      value: 'partially_fulfilled',
      assessedBy: 'ai',
      reasoning: 'r',
      date: '2026-10-01',
      history: [],
    },
  });
  const sfs = (
    overrides: Record<string, { label: 'partial'; reason: string; missing_sv?: string }>,
  ) => ({
    laws: {
      'sfs-2026-100': { sfs: '2026:100', title: 'Lag (2026:100) om X', ikraft: '2026-07-01' },
    },
    byProp: { P1: ['sfs-2026-100'] },
    judgements: sfsJudgements([], overrides),
  });
  const run = (s: ReturnType<typeof sfs>, refreshSfsNotes = true) =>
    applyLinksIncremental(
      committed,
      [pair('P1', 'partial')],
      docs,
      '2026-12-25',
      new Map(),
      s,
      new Set(),
      [],
      'medium',
      undefined,
      { refreshSfsNotes },
    );
  const corrected = sfs({
    'p::sfs-2026-100': { label: 'partial', reason: 'r', missing_sv: 'Ny text.' },
  });
  const note = (r: ReturnType<typeof run>) =>
    r?.evidence.find((e) => 'dok_id' in e && e.dok_id === 'sfs-2026-100')?.note;

  it('keeps a hand-edited note by default, whatever the override or a re-judgement says', () => {
    // The committed note differs from both the override's gap text and the run's own judgement.
    expect(run(corrected, false)).toBeNull();
    const rejudged = {
      ...sfs({}),
      judgements: sfsJudgements([
        {
          id: 'p::sfs-2026-100',
          label: 'partial',
          confidence: 'high',
          missing_sv: 'Domarens text.',
        },
      ]),
    };
    expect(run(rejudged, false)).toBeNull();
  });

  it('with refreshSfsNotes takes a corrected override note and is idempotent afterwards', () => {
    const r = run(corrected);
    expect(note(r)).toBe('Ny text.');
    expect(r!.verdict.value).toBe('partially_fulfilled');
    const again = applyLinksIncremental(
      promiseSchema.parse({ ...committed, ...r! }),
      [pair('P1', 'partial')],
      docs,
      '2026-12-26',
      new Map(),
      corrected,
      new Set(),
      [],
      'medium',
      undefined,
      { refreshSfsNotes: true },
    );
    expect(again).toBeNull();
  });

  it('with refreshSfsNotes keeps the committed note when nothing new replaces it', () => {
    expect(run(sfs({}))).toBeNull();
    // An override without its own gap text never wipes the committed one.
    expect(run(sfs({ 'p::sfs-2026-100': { label: 'partial', reason: 'r' } }))).toBeNull();
  });
});

describe('preExpiryVerdict', () => {
  const expired = {
    value: 'expired' as const,
    assessedBy: 'ai' as const,
    reasoning: 'r',
    date: '2026-11-25',
    history: [
      { value: 'unassessed' as const, reasoning: '', date: '2022-10-14' },
      {
        value: 'in_progress' as const,
        assessedBy: 'ai' as const,
        reasoning: 'r',
        date: '2026-11-11',
      },
    ],
  };
  it('returns the verdict the sweep replaced', () => {
    expect(preExpiryVerdict(expired)).toEqual({
      value: 'in_progress',
      assessedBy: 'ai',
      reasoning: 'r',
      date: '2026-11-11',
      history: [{ value: 'unassessed', reasoning: '', date: '2022-10-14' }],
    });
  });
  it('is unassessed for an empty history and a no-op for other verdicts', () => {
    expect(preExpiryVerdict({ ...expired, history: [] }).value).toBe('unassessed');
    const ip = { ...expired, value: 'in_progress' as const };
    expect(preExpiryVerdict(ip)).toBe(ip);
  });
  it('only a delivered law reopens', () => {
    expect([...REOPENS_EXPIRED].sort()).toEqual(['fulfilled', 'partially_fulfilled']);
  });
});
