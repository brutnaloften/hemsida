import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isRiksdagEvidence, promiseSchema, type PromiseRecord } from './schema.ts';
import {
  applyLinks,
  applyLinksIncremental,
  decidedAfterTerm,
  termHasEnded,
  countsUndated,
  type SfsLawInfo,
  designationOf,
  evidenceFor,
  explainApplyLinksNoChange,
  mergeRunPairs,
  mergeUnderKeptVerdict,
  applyLinksIneligibility,
  HELD_PROMISES,
  applySfsPropCaps,
  sfsPropCapsSchema,
  mergeSfsJudgementsNeverLower,
  orphanedBetCandidates,
  isDowngrade,
  keptReasoningRemovals,
  rebaseVerdict,
  selectedId,
  sfsJudgements,
  synthesizeBaselinePairs,
  synthesizeBaselineSfs,
  type JudgedPair,
  type SfsInput,
  type SfsLabel,
  type StoreDocument,
  noEvidenceReasoning,
} from './apply-links.ts';

const base = promiseSchema.parse({
  id: 'tido-x',
  term: '2022-2026',
  title: 'X',
  description: 'X',
  source: { id: 'tidoavtalet' },
  parties: ['M'],
  roles: { M: 'government' },
  type: 'legislative',
  area: 'Arbetsmarknad',
  verdict: { value: 'unassessed', reasoning: '', date: '2022-10-14' },
});

describe('betänkanden decided after the term (hemsida-rk7x)', () => {
  const lateDocs = new Map([...docs, ['B9', { ...doc('B9', 'bet', '2026-11-25'), rm: '2026/27' }]]);
  const decidedBy = new Map([['P1', ['B9']]]);
  const ids = (r: { evidence: unknown[] }) =>
    r.evidence.map((e) => (e as { dok_id: string }).dok_id).sort();

  it('adds neither a judged nor a deciding late betänkande as evidence', () => {
    const judged = applyLinks(
      base,
      [pair('P1'), pair('B9', { stage: 'definitive' })],
      lateDocs,
      '2026-12-01',
    )!;
    expect(ids(judged)).toEqual(['P1']);
    const deciding = applyLinks(base, [pair('P1')], lateDocs, '2026-12-01', decidedBy)!;
    expect(ids(deciding)).toEqual(['P1']);
    expect(deciding.verdict.value).toBe('in_progress');
  });

  it('drops a committed late betänkande in applyLinksIncremental', () => {
    const before = applyLinks(base, [pair('P1'), pair('B1')], docs, '2026-12-01')!;
    const promise = promiseSchema.parse({
      ...base,
      ...before,
      evidence: before.evidence.map((e) =>
        e.kind === 'bet' ? { ...e, dok_id: 'B9', designation: 'Bet. 2026/27:SoU3' } : e,
      ),
    });
    const after = applyLinksIncremental(promise, [], lateDocs, '2026-12-02')!;
    expect(ids(after)).toEqual(['P1']);
  });
});

const doc = (dok_id: string, doktyp: string, datum: string, beteckning = '1'): StoreDocument => ({
  dok_id,
  doktyp,
  rm: '2025/26',
  beteckning,
  titel: `Titel ${dok_id}`,
  datum,
  url: `https://data.riksdagen.se/dokument/${dok_id}.html`,
});
const docs = new Map([
  ['P1', doc('P1', 'prop', '2026-03-17', '207')],
  ['B1', doc('B1', 'bet', '2026-05-01', 'SoU18')],
  ['S1', doc('S1', 'sou', '2025-01-10', '1')],
  ['S2', doc('S2', 'sou', '2026-06-01', '2')],
]);
const pair = (document_id: string, over: Partial<JudgedPair> = {}): JudgedPair => ({
  promise_id: 'tido-x',
  document_id,
  label: 'match',
  stage: 'preparatory',
  confidence: 'high',
  proposed: true,
  ...over,
});

describe('mergeRunPairs', () => {
  const pair = (
    promise_id: string,
    document_id: string,
    label: JudgedPair['label'],
  ): JudgedPair => ({
    promise_id,
    document_id,
    label,
    stage: 'definitive',
    confidence: 'medium',
    proposed: label === 'match',
  });

  it('lets a later run replace an earlier one per promise, keeping the rest', () => {
    const main = [pair('a', 'D1', 'match'), pair('a', 'D2', 'partial'), pair('b', 'D3', 'match')];
    const split = [pair('a', 'D1', 'partial'), pair('c', 'D4', 'match')];
    const merged = mergeRunPairs([main, split]);
    expect(merged.get('a')?.map((p) => `${p.document_id}:${p.label}`)).toEqual(['D1:partial']);
    expect(merged.get('b')?.length).toBe(1);
    expect(merged.get('c')?.length).toBe(1);
  });

  it('is order dependent: the last run wins', () => {
    const one = [pair('a', 'D1', 'match')];
    const two = [pair('a', 'D1', 'partial')];
    expect(mergeRunPairs([one, two]).get('a')?.[0].label).toBe('partial');
    expect(mergeRunPairs([two, one]).get('a')?.[0].label).toBe('match');
  });
});

describe('applyLinks', () => {
  it('keeps the stored date of a committed betänkande when it rebuilds it (hemsida-x5vz)', () => {
    const promise = promiseSchema.parse({
      ...base,
      evidence: [{ ...evidenceFor(pair('B1'), docs.get('B1')!), date: '2026-05-20' }],
      // Only an AI verdict has its evidence rebuilt; otherwise the committed entry is kept anyway.
      verdict: {
        value: 'no_evidence',
        reasoning: 'Sökt 2026-10-01 i riksdagens dokument, propositioner och betänkanden.',
        date: '2026-10-01',
        assessedBy: 'ai',
      },
    });
    const after = applyLinks(promise, [pair('P1'), pair('B1')], docs, '2026-11-12')!;
    const dates = after.evidence.filter(isRiksdagEvidence).map((e) => [e.dok_id, e.date]);
    expect(dates).toEqual([
      ['P1', '2026-03-17'],
      ['B1', '2026-05-20'],
    ]);
  });

  it('never recomputes an expired verdict, even an AI one', () => {
    const expired = {
      ...base,
      verdict: {
        value: 'expired' as const,
        reasoning: 'Mandatperioden tog slut.',
        date: '2026-11-25',
        assessedBy: 'ai' as const,
        history: [],
      },
    };
    expect(applyLinks(expired, [pair('P1')], docs, '2026-11-26')).toBeNull();
  });

  // An AI `broken` (the contrary check, hemsida-fu6g) is recomputed only toward a delivered verdict:
  // see "a broken verdict set by the contrary check" below. Here a prop alone keeps it.
  it.each(['unfulfilled', 'abandoned'] as const)(
    'never recomputes an individually assessed %s verdict, even an AI one',
    (value) => {
      const assessed = {
        ...base,
        verdict: {
          value,
          reasoning: 'Bedömd för sig utifrån dokumenten.',
          date: '2026-12-23',
          assessedBy: 'ai' as const,
          history: [],
        },
      };
      expect(applyLinks(assessed, [pair('P1')], docs, '2026-12-24')).toBeNull();
      expect(explainApplyLinksNoChange(assessed)).toBe('unreproducible_verdict');
    },
  );

  describe('rejection list', () => {
    const unassessed = base;
    const rejected = new Set(['P1', 'B1']);

    it('never turns a rejected document into evidence, so the promise stays unassessed', () => {
      expect(
        applyLinks(
          unassessed,
          [pair('P1'), pair('B1', { stage: 'definitive' })],
          docs,
          '2026-11-10',
          new Map(),
          undefined,
          rejected,
        ),
      ).toBeNull();
    });

    it('skips the rejected deciding betänkande but keeps other evidence', () => {
      const decided = new Map([['P1', ['B1']]]);
      const r = applyLinks(
        unassessed,
        [pair('P1'), pair('S1')],
        docs,
        '2026-11-10',
        decided,
        undefined,
        new Set(['B1']),
      )!;
      expect(r.evidence.map((e) => (e as { dok_id: string }).dok_id)).toEqual(['S1', 'P1']);
    });

    it('drops rejected evidence that is already on an AI-assessed promise, back to unassessed', () => {
      const first = applyLinks(unassessed, [pair('P1')], docs, '2026-11-10')!;
      const promise = promiseSchema.parse({ ...unassessed, ...first });
      const r = applyLinks(
        promise,
        [pair('P1')],
        docs,
        '2026-11-11',
        new Map(),
        undefined,
        new Set(['P1']),
      )!;
      expect(r.evidence).toHaveLength(0);
      expect(r.verdict.value).toBe('unassessed');
    });

    it('removes rejected evidence from a hand-curated unassessed promise without adding it back', () => {
      const withEvidence = promiseSchema.parse({
        ...unassessed,
        evidence: applyLinks(unassessed, [pair('B1', { stage: 'definitive' })], docs, '2026-11-10')!
          .evidence,
      });
      const r = applyLinks(
        withEvidence,
        [pair('B1', { stage: 'definitive' })],
        docs,
        '2026-11-11',
        new Map(),
        undefined,
        new Set(['B1']),
      )!;
      expect(r.evidence).toHaveLength(0);
    });
  });

  it('formats designations', () => {
    expect(designationOf(docs.get('P1')!)).toBe('Prop. 2025/26:207');
    expect(designationOf(docs.get('B1')!)).toBe('Bet. 2025/26:SoU18');
  });

  it('adds evidence and sets in_progress when a prop is among it, passing the schema', () => {
    const r = applyLinks(
      base,
      [pair('B1', { stage: 'definitive' }), pair('P1')],
      docs,
      '2026-11-10',
    )!;
    expect(r.evidence.map((e) => e.kind)).toEqual(['prop', 'bet']);
    expect(r.verdict.value).toBe('in_progress');
    expect(r.verdict.assessedBy).toBe('ai');
    expect(r.verdict.reasoning).not.toContain('AI-modell');
    expect(r.verdict.history).toHaveLength(1);
    expect(r.verdict.reasoning).toContain('Prop. 2025/26:207');
    expect(r.verdict.reasoning).toContain('Bet. 2025/26:SoU18');
    expect(promiseSchema.safeParse({ ...base, ...r }).success).toBe(true);
  });

  describe('a lone budget-bill chapter (hemsida-1ds7)', () => {
    // Default beteckning is '1' (isBudgetProp): that year's annual budget bill, not a stand-alone
    // proposition. The fixture does not distinguish a continuing from a cut appropriation (neither
    // is new government action); the point is that the judge's topical match/partial label is not
    // enough on its own either way.
    const budgetBill = doc('BB1', 'prop', '2026-09-20');
    const withBudgetBill = new Map(docs).set('BB1', budgetBill);

    it('never promotes an ordinary promise to in_progress on its own, but still becomes evidence', () => {
      const r = applyLinks(base, [pair('BB1')], withBudgetBill, '2026-11-10')!;
      expect(r.evidence.map((e) => e.kind)).toEqual(['prop']);
      expect(r.verdict.value).toBe('unassessed');
      expect(promiseSchema.safeParse({ ...base, ...r }).success).toBe(true);
    });

    it('promotes to in_progress once another supporting planning document is linked alongside it', () => {
      const r = applyLinks(base, [pair('BB1'), pair('S1')], withBudgetBill, '2026-11-10')!;
      expect(r.verdict.value).toBe('in_progress');
      expect(r.evidence.map((e) => e.kind).sort()).toEqual(['prop', 'sou']);
    });

    it('does NOT freeze a promise left unassessed with only the chapter: a later real document still promotes it (code-reviewer round 4)', () => {
      // Run 1: only the budget-bill chapter. applyLinks leaves it unassessed (not AI-tagged, since
      // this path never ran the reasoning/verdict-writing step) with the chapter as evidence.
      const run1 = applyLinks(base, [pair('BB1')], withBudgetBill, '2026-11-10')!;
      expect(run1.verdict.value).toBe('unassessed');
      const committed = promiseSchema.parse({ ...base, ...run1 });
      // Run 2, against the now-committed promise: a real SOU arrives alongside the chapter. Before
      // the round-4 fix, the "unassessed with a dir/sou/ds/prop already attached" guard mistook the
      // chapter for hand-curated evidence and returned null here, freezing the promise forever.
      const run2 = applyLinks(committed, [pair('S1')], withBudgetBill, '2026-11-20');
      expect(run2).not.toBeNull();
      expect(run2!.verdict.value).toBe('in_progress');
      expect(run2!.evidence.map((e) => e.kind).sort()).toEqual(['prop', 'sou']);
    });

    it('never promotes an outcome-type promise to in_progress either, even with a real dir or prop', () => {
      const outcome = { ...base, type: 'outcome' as const };
      const lone = applyLinks(outcome, [pair('BB1')], withBudgetBill, '2026-11-10')!;
      expect(lone.verdict.value).toBe('unassessed');
      // Unlike an ordinary promise, a second, non-budget-bill planning document still does not
      // promote it: outcome promises are judged on a measured result, never on Riksdag documents
      // alone (docs/data-model.md, "Outcome promises").
      const withSou = applyLinks(outcome, [pair('BB1'), pair('S1')], withBudgetBill, '2026-11-10')!;
      expect(withSou.verdict.value).toBe('unassessed');
      expect(withSou.evidence.map((e) => e.kind).sort()).toEqual(['prop', 'sou']);
    });

    it('never promotes on two chapters of the SAME budget bill either (code-reviewer round 1)', () => {
      // Every utgiftsområde chapter of a bill shares designation Prop. <rm>:1 but is its own
      // document/evidence entry; two of them must not add up to "more than a lone chapter".
      const chapter2 = doc('BB2', 'prop', '2026-09-20');
      const withTwoChapters = new Map(withBudgetBill).set('BB2', chapter2);
      const r = applyLinks(base, [pair('BB1'), pair('BB2')], withTwoChapters, '2026-11-10')!;
      expect(r.verdict.value).toBe('unassessed');
      expect(r.evidence.map((e) => e.kind)).toEqual(['prop', 'prop']);
    });

    it('rejects in_progress at the schema level if ever written with only the budget-bill chapter as evidence', () => {
      const invalid = {
        ...base,
        evidence: [evidenceFor(pair('BB1'), budgetBill)],
        verdict: { value: 'in_progress', reasoning: 'Fel.', date: '2026-11-10' },
      };
      expect(promiseSchema.safeParse(invalid).success).toBe(false);
    });
  });

  it('adds the betänkande that decided a linked proposition, with the proposition relevance', () => {
    const r = applyLinks(
      base,
      [pair('P1', { label: 'partial' })],
      docs,
      '2026-11-10',
      new Map([['P1', ['B1', 'MISSING']]]),
    )!;
    expect(r.evidence.map((e) => [e.kind, (e as { relevance: string }).relevance])).toEqual([
      ['prop', 'partial'],
      ['bet', 'partial'],
    ]);
    expect(r.verdict.reasoning).toContain('Riksdagen har även fattat beslut i Bet. 2025/26:SoU18');
    // Not added when the proposition itself is not linked.
    const none = applyLinks(base, [pair('B1')], docs, '2026-11-10', new Map([['P1', ['B1']]]));
    expect(none?.verdict.value ?? 'unassessed').toBe('unassessed');
  });

  it('leaves a betänkande not confirmed as decided out of evidence entirely (hemsida-itie)', () => {
    // A bet with stage "definitive" (e.g. the judge's own classification, or the forced stage on
    // a deciding bet) is excluded from evidence[] altogether -- not merely kept with the
    // "Riksdagen har fattat beslut" sentence withheld -- until `decidedBets` confirms it from the
    // bet's own recorded decision fields. A bet-only sentence gate is not enough: write-reasoning
    // defaults any `bet` evidence item with no judgement this run to stage "definitive" and labels
    // it "(beslut)", so the only way to stop the false claim is to never let the undecided document
    // become evidence (review round 2).
    const notDecided = applyLinks(
      base,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      docs,
      '2026-11-10',
      new Map(),
      undefined,
      new Set(),
      [],
      new Set(), // decidedBets: nothing confirmed decided
    )!;
    expect(notDecided.evidence.map((e) => e.kind)).toEqual(['prop']);
    expect(notDecided.evidence.some((e) => (e as { dok_id?: string }).dok_id === 'B1')).toBe(false);
    expect(notDecided.verdict.reasoning).not.toContain('Riksdagen har');
    expect(notDecided.verdict.reasoning).not.toContain('fattat beslut');
    expect(notDecided.verdict.reasoning).not.toContain('SoU18');

    const decided = applyLinks(
      base,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      docs,
      '2026-11-10',
      new Map(),
      undefined,
      new Set(),
      [],
      new Set(['B1']),
    )!;
    expect(decided.evidence.map((e) => e.kind)).toEqual(['prop', 'bet']);
    expect(decided.verdict.reasoning).toContain(
      'Riksdagen har även fattat beslut i Bet. 2025/26:SoU18',
    );
  });

  it('excludes an undecided bet staged "preparatory" too, not only "definitive" (hemsida-itie round 3)', () => {
    // A `preparatory` stage is the judge's own label for a planned bet with no vote outcome yet,
    // so it is exactly as capable of being undecided as a `definitive` one; the exclusion must not
    // be scoped to `stage === 'definitive'` only.
    const notDecided = applyLinks(
      base,
      [pair('P1'), pair('B1', { stage: 'preparatory' })],
      docs,
      '2026-11-10',
      new Map(),
      undefined,
      new Set(),
      [],
      new Set(), // decidedBets: nothing confirmed decided
    )!;
    expect(notDecided.evidence.map((e) => e.kind)).toEqual(['prop']);
    expect(notDecided.evidence.some((e) => (e as { dok_id?: string }).dok_id === 'B1')).toBe(false);

    const decided = applyLinks(
      base,
      [pair('P1'), pair('B1', { stage: 'preparatory' })],
      docs,
      '2026-11-10',
      new Map(),
      undefined,
      new Set(),
      [],
      new Set(['B1']),
    )!;
    expect(decided.evidence.map((e) => e.kind)).toEqual(['prop', 'bet']);
  });

  it('also excludes an undecided deciding betänkande added via decidedBy', () => {
    const notDecided = applyLinks(
      base,
      [pair('P1', { label: 'partial' })],
      docs,
      '2026-11-10',
      new Map([['P1', ['B1']]]),
      undefined,
      new Set(),
      [],
      new Set(), // decidedBets: B1 not confirmed decided
    )!;
    expect(notDecided.evidence.map((e) => e.kind)).toEqual(['prop']);

    const decided = applyLinks(
      base,
      [pair('P1', { label: 'partial' })],
      docs,
      '2026-11-10',
      new Map([['P1', ['B1']]]),
      undefined,
      new Set(),
      [],
      new Set(['B1']),
    )!;
    expect(decided.evidence.map((e) => e.kind)).toEqual(['prop', 'bet']);
  });

  it('does not add deciding bets for budget propositions or bills with many of them', () => {
    const budget = doc('P0', 'prop', '2024-09-20', '1');
    const all = new Map(docs).set('P0', budget);
    for (const n of ['B2', 'B3', 'B4', 'B5', 'B6']) all.set(n, doc(n, 'bet', '2024-12-01', n));
    const r = applyLinks(base, [pair('P0')], all, '2026-11-10', new Map([['P0', ['B2']]]))!;
    expect(r.evidence.map((e) => e.kind)).toEqual(['prop']);
    const many = applyLinks(
      base,
      [pair('P1')],
      all,
      '2026-11-10',
      new Map([['P1', ['B2', 'B3', 'B4', 'B5', 'B6']]]),
    )!;
    expect(many.evidence.map((e) => e.kind)).toEqual(['prop']);
  });

  it('keeps evidence of an AI verdict that no judgement in the run mentions', () => {
    const first = applyLinks(
      base,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      docs,
      '2026-11-09',
    )!;
    const rerun = applyLinks(
      { ...base, ...first },
      [pair('P1', { label: 'partial' })],
      docs,
      '2026-11-10',
    )!;
    expect(rerun.evidence.map((e) => e.kind)).toEqual(['prop', 'bet']);
  });

  it('drops background pairs and skrivelser', () => {
    const skr = {
      ...doc('S1', 'prop', '2026-01-01', '9'),
      text: 'X Regeringens skrivelse 2025/26:9',
    };
    const d2 = new Map(docs).set('S1', skr);
    expect(
      applyLinks(base, [pair('P1', { stage: 'background' }), pair('S1')], d2, '2026-11-10'),
    ).toBeNull();
  });

  it('uses singular wording for one document', () => {
    const r = applyLinks(base, [pair('P1')], docs, '2026-11-10')!;
    expect(r.verdict.reasoning).toContain('Ett dokument i riksdagens register');
    expect(r.verdict.reasoning).toContain('Dokumentet behandlar hela löftet.');
  });

  it('keeps unassessed when only a betänkande is evidence', () => {
    const r = applyLinks(base, [pair('B1', { label: 'partial' })], docs, '2026-11-10')!;
    expect(r.verdict.value).toBe('unassessed');
    expect(r.evidence).toHaveLength(1);
  });

  it('ignores unproposed and unknown pairs', () => {
    expect(
      applyLinks(base, [pair('P1', { proposed: false }), pair('ZZ')], docs, '2026-11-10'),
    ).toBeNull();
  });

  it('recomputes an AI-set verdict from newer judgements and keeps its history', () => {
    const first = applyLinks(base, [pair('P1')], docs, '2026-11-10')!;
    const earlier = { ...base, ...first } as typeof base;
    const second = applyLinks(
      earlier,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      docs,
      '2026-11-12',
    )!;
    expect(second.evidence.map((e) => e.kind)).toEqual(['prop', 'bet']);
    expect(second.verdict.history).toHaveLength(1);
    expect(second.verdict.date).toBe('2026-11-12');
    const gone = applyLinks(
      earlier,
      [pair('P1', { label: 'no_match', proposed: false }), pair('B1', { label: 'partial' })],
      docs,
      '2026-11-12',
    )!;
    expect(gone.verdict.value).toBe('unassessed');
    expect(gone.verdict.assessedBy).toBeUndefined();
    expect(gone.evidence.map((e) => e.kind)).toEqual(['bet']);
    // The earlier AI verdict is kept in history when the value changes.
    expect(gone.verdict.history).toHaveLength(2);
    expect(gone.verdict.history.at(-1)).toMatchObject({ value: 'in_progress', assessedBy: 'ai' });
  });

  it('falls back to unassessed when an AI verdict has no proposed pairs left', () => {
    const first = applyLinks(base, [pair('P1')], docs, '2026-11-10')!;
    const earlier = { ...base, ...first } as typeof base;
    const gone = applyLinks(
      earlier,
      [pair('P1', { label: 'no_match', proposed: false })],
      docs,
      '2026-11-12',
    )!;
    expect(gone.verdict.value).toBe('unassessed');
    expect(gone.evidence).toHaveLength(0);
    expect(gone.verdict.history.at(-1)).toMatchObject({ value: 'in_progress' });
  });

  it('returns null when a rerun changes nothing', () => {
    const first = applyLinks(base, [pair('P1')], docs, '2026-11-10')!;
    const earlier = { ...base, ...first } as typeof base;
    expect(applyLinks(earlier, [pair('P1')], docs, '2026-11-12')).toBeNull();
  });

  it('merges new planning documents into an unassessed promise that only had a betänkande', () => {
    const betOnly = applyLinks(base, [pair('B1', { label: 'partial' })], docs, '2026-11-10')!;
    const earlier = { ...base, ...betOnly } as typeof base;
    expect(earlier.verdict.value).toBe('unassessed');
    const later = applyLinks(
      earlier,
      [pair('B1', { label: 'partial' }), pair('P1')],
      docs,
      '2026-11-12',
    )!;
    expect(later.evidence.map((e) => e.kind)).toEqual(['prop', 'bet']);
    expect(later.verdict.value).toBe('in_progress');
    expect(later.verdict.history).toHaveLength(1);
  });

  it('keeps agreement evidence on a rerun and leaves a human-set verdict alone', () => {
    const agreement = {
      kind: 'agreement' as const,
      source: 'tidoavtalet',
      date: '2022-10-14',
      promises: ['tido-x'],
      outcome: 'included' as const,
      note: null,
    };
    const first = applyLinks({ ...base, evidence: [agreement] }, [pair('P1')], docs, '2026-11-10')!;
    const earlier = { ...base, ...first } as typeof base;
    const again = applyLinks(
      earlier,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      docs,
      '2026-11-12',
    )!;
    expect(again.evidence.map((e) => e.kind)).toEqual(['agreement', 'prop', 'bet']);
    const human = { ...earlier, verdict: { ...earlier.verdict, assessedBy: 'human' as const } };
    expect(applyLinks(human, [pair('P1')], docs, '2026-11-12')).toBeNull();
  });

  it('leaves promises with an existing verdict or Riksdag evidence alone', () => {
    const decided = { ...base, verdict: { ...base.verdict, value: 'broken' as const } };
    expect(applyLinks(decided, [pair('P1')], docs, '2026-11-10')).toBeNull();
    const first = applyLinks(base, [pair('P1')], docs, '2026-11-10')!;
    const again = { ...base, evidence: first.evidence };
    expect(applyLinks(again, [pair('P1')], docs, '2026-11-10')).toBeNull();
  });

  it('never touches budget promises, whatever their verdict', () => {
    const budget = { ...base, type: 'budget' as const };
    expect(applyLinks(budget, [pair('P1')], docs, '2026-11-10')).toBeNull();
    const ai = {
      ...budget,
      verdict: { ...base.verdict, value: 'in_progress' as const, assessedBy: 'ai' as const },
    };
    expect(applyLinks(ai, [pair('P1')], docs, '2026-11-10')).toBeNull();
  });

  it('keeps a delivered AI verdict on a type whose law or directive evidence it does not read', () => {
    const delivered = {
      ...base,
      type: 'other_action' as const,
      verdict: {
        ...base.verdict,
        value: 'fulfilled' as const,
        assessedBy: 'ai' as const,
        reasoning: 'x',
      },
    };
    const sfs = { laws: {}, byProp: {}, judgements: new Map() } as SfsInput;
    expect(applyLinks(delivered, [pair('P1')], docs, '2026-11-10', new Map(), sfs)).toBeNull();
    expect(applyLinks(delivered, [pair('P1')], docs, '2026-11-10')).toBeNull();
  });

  describe('contradicts', () => {
    const against = (id: string, over: Partial<JudgedPair> = {}) =>
      pair(id, { label: 'contradicts', ...over });

    it('adds a contradicting document next to planning evidence without counting it', () => {
      const r = applyLinks(base, [pair('P1'), against('S1')], docs, '2026-11-10')!;
      expect(r.evidence.map((e) => [e.kind, (e as { relevance: string }).relevance])).toEqual([
        ['sou', 'contradicts'],
        ['prop', 'full'],
      ]);
      expect(r.verdict.value).toBe('in_progress');
      expect(r.verdict.reasoning).toContain('motverkar löftet');
      expect(promiseSchema.safeParse({ ...base, ...r }).success).toBe(true);
    });

    it('placeholder reasoning names a contradicting document kept from an earlier run (hemsida-z5d)', () => {
      // Run 1 writes S1 as contradicts on an AI verdict; run 2 judges only P1.
      const run1 = applyLinks(base, [pair('P1'), against('S1')], docs, '2026-11-10')!;
      const committed = { ...base, ...run1 } as typeof base;
      const run2 = applyLinks(
        { ...committed, verdict: { ...committed.verdict, reasoning: 'x' } },
        [pair('P1', { label: 'partial' })],
        docs,
        '2026-11-20',
      )!;
      expect(run2.evidence.some((e) => (e as { dok_id?: string }).dok_id === 'S1')).toBe(true);
      expect(run2.verdict.reasoning).toContain('motverkar löftet: SOU 2025/26:1 (Titel S1).');
    });

    it('does not use a contradicting dir/sou/ds/prop as the planning that sets in_progress', () => {
      // Only a contradicting document: shown as evidence, the promise stays unassessed.
      const only = applyLinks(base, [against('S1')], docs, '2026-11-10')!;
      expect(only.verdict.value).toBe('unassessed');
      expect(only.evidence.map((e) => [e.kind, (e as { relevance: string }).relevance])).toEqual([
        ['sou', 'contradicts'],
      ]);
      expect(promiseSchema.safeParse({ ...base, ...only }).success).toBe(true);
      // Bet is full evidence but no planning, so there is still no verdict.
      const r = applyLinks(base, [pair('B1'), against('S1')], docs, '2026-11-10')!;
      expect(r.verdict.value).toBe('unassessed');
      expect(r.evidence.map((e) => e.kind)).toEqual(['sou', 'bet']);
    });

    it('skips a betänkande that only rejects motions, keeps one that adopts a measure', () => {
      const rejects = against('B1', {
        stage: 'definitive',
        reason: 'The adopted betänkande rejects motions on VAT rates and keeps VAT uniform.',
      });
      const r1 = applyLinks(base, [pair('P1'), rejects], docs, '2026-11-10')!;
      expect(r1.evidence.map((e) => e.kind)).toEqual(['prop']);
      const adopts = against('B1', {
        stage: 'definitive',
        reason: 'The adopted betänkande approves a bill that cuts the subsidy and rejects motions.',
      });
      const r2 = applyLinks(base, [pair('P1'), adopts], docs, '2026-11-10')!;
      expect(r2.evidence.map((e) => e.kind)).toEqual(['prop', 'bet']);
    });

    it('removes an earlier contradicts entry for a betänkande that only rejects motions', () => {
      const earlier = applyLinks(
        base,
        [pair('S1'), against('B1', { stage: 'definitive' })],
        docs,
        '2026-11-10',
      )!;
      const promise = promiseSchema.parse({ ...base, ...earlier });
      expect(promise.evidence.map((e) => e.kind)).toContain('bet');
      const rejects = against('B1', {
        stage: 'definitive',
        reason: 'The adopted betänkande rejects motions on VAT rates.',
      });
      const r = applyLinks(promise, [pair('S1'), rejects], docs, '2026-11-10')!;
      expect(r.evidence.some((e) => e.kind === 'bet')).toBe(false);
    });

    it('removes the last Riksdag entry instead of returning no change', () => {
      const earlier = applyLinks(
        base,
        [against('B1', { stage: 'definitive' })],
        docs,
        '2026-11-10',
      )!;
      const promise = promiseSchema.parse({ ...base, ...earlier });
      expect(promise.evidence.map((e) => e.kind)).toEqual(['bet']);
      const rejects = against('B1', {
        stage: 'definitive',
        reason: 'The adopted betänkande rejects motions on VAT rates.',
      });
      const r = applyLinks(promise, [rejects], docs, '2026-11-10');
      expect(r).not.toBeNull();
      expect(r!.evidence).toEqual([]);
    });

    it('keeps a passed bill whose summary says the Riksdag said yes, whatever the reason says', () => {
      const nato = {
        ...doc('B1', 'bet', '2026-05-01', 'FöU14'),
        text: 'Förbättrade förutsättningar för operativt militärt samarbete (FöU14) Riksdagen sa ja till regeringens förslag',
      };
      const judged = against('B1', {
        stage: 'definitive',
        reason:
          'The adopted betänkande approves laws deepening military cooperation and rejects the opposing motions, so it works against the promise.',
      });
      const r = applyLinks(base, [judged], new Map([['B1', nato]]), '2026-11-10')!;
      expect(r.evidence.map((e) => (e as { relevance: string }).relevance)).toEqual([
        'contradicts',
      ]);
      // Same reason, but the summary is a plain rejection of motions: dropped.
      const nej = {
        ...nato,
        text: 'Nej till motioner om försvaret (FöU1) Riksdagen sa nej till förslag i motioner',
      };
      expect(applyLinks(base, [judged], new Map([['B1', nej]]), '2026-11-10')).toBeNull();
    });

    it('keeps a betänkande that says no to the government bill as contradicts', () => {
      const rejectsBill = {
        ...doc('B1', 'bet', '2026-05-01', 'MJU27'),
        text: 'Nej till att ändra strandskyddet (MJU27) Riksdagen sa nej till förslag från regeringen om att lätta på strandskyddet',
      };
      const judged = against('B1', {
        stage: 'definitive',
        reason:
          "The adopted betänkande rejects the government's bill and also rejects the motions.",
      });
      const r = applyLinks(base, [judged], new Map([['B1', rejectsBill]]), '2026-11-10')!;
      expect(r.evidence.map((e) => (e as { relevance: string }).relevance)).toEqual([
        'contradicts',
      ]);
    });

    it('lets the reason decide when the summary has both a yes and a no, and drops a skrivelse', () => {
      const mixed = {
        ...doc('B1', 'bet', '2026-05-01', 'TU11'),
        text: 'Luftfartssamarbetet ska fortsätta (TU11) Riksdagen sa ja till regeringens förslag om samarbetet. Riksdagen sa nej till cirka 60 motioner.',
      };
      const rejecting = against('B1', {
        stage: 'definitive',
        reason: 'The adopted betänkande rejects motions on aviation climate measures.',
      });
      expect(applyLinks(base, [rejecting], new Map([['B1', mixed]]), '2026-11-10')).toBeNull();
      const adopting = against('B1', {
        stage: 'definitive',
        reason: 'The adopted betänkande approves a bill that cuts the subsidy.',
      });
      expect(applyLinks(base, [adopting], new Map([['B1', mixed]]), '2026-11-10')).not.toBeNull();
      const skr = {
        ...doc('B1', 'bet', '2026-05-01', 'MJU8'),
        text: 'Skrivelse om reduktionsplikten har behandlats (MJU8) Riksdagen har behandlat en skrivelse',
      };
      const endorses = against('B1', {
        stage: 'definitive',
        reason: 'The adopted betänkande endorses the sharp cut in the reduktionsplikt.',
      });
      expect(applyLinks(base, [endorses], new Map([['B1', skr]]), '2026-11-10')).toBeNull();
    });

    it('removes an existing contradicts entry for a hand-checked override pair, and reads "säger ja" as yes', () => {
      const earlier = applyLinks(
        base,
        [against('B1', { stage: 'definitive' })],
        docs,
        '2026-11-10',
      )!;
      const promise = promiseSchema.parse({ ...base, ...earlier });
      expect(promise.evidence.map((e) => e.kind)).toEqual(['bet']);
      const r = applyLinks(
        promise,
        [against('B1', { stage: 'definitive', notContradiction: true })],
        docs,
        '2026-11-10',
      )!;
      expect(r.evidence).toEqual([]);
      const said = {
        ...doc('B1', 'bet', '2026-05-01', 'NU15'),
        text: 'Elnät (NU15) Det anser riksdagen som säger ja till regeringens förslag. Riksdagen sa nej till motioner.',
      };
      // Both a yes and a no: the reason decides (here it adopts a measure, so it stays).
      const kept = against('B1', {
        stage: 'definitive',
        reason: 'The adopted betänkande approves a law exempting power lines.',
      });
      expect(applyLinks(base, [kept], new Map([['B1', said]]), '2026-11-10')).not.toBeNull();
    });

    it('drops a contradicts judgement the judge itself calls beside the point', () => {
      const off = against('S1', {
        reason: 'It restricts hunters and does nothing to give mountain hunting equal terms.',
      });
      expect(
        applyLinks(base, [pair('P1'), off], docs, '2026-11-10')!.evidence.map((e) => e.kind),
      ).toEqual(['prop']);
    });

    it('skips background contradicts and unproposed pairs', () => {
      const r = applyLinks(
        base,
        [pair('P1'), against('S1', { stage: 'background' })],
        docs,
        '2026-11-10',
      )!;
      expect(r.evidence.map((e) => e.kind)).toEqual(['prop']);
    });

    it('falls an AI verdict back to unassessed when only a contradicting document remains', () => {
      const first = applyLinks(base, [pair('P1'), against('S1')], docs, '2026-11-10')!;
      const promise = promiseSchema.parse({ ...base, ...first });
      const r = applyLinks(
        promise,
        [pair('P1', { label: 'no_match' }), against('S1')],
        docs,
        '2026-11-11',
      )!;
      expect(r.verdict.value).toBe('unassessed');
      expect(r.evidence.map((e) => e.kind)).toEqual(['sou']);
    });

    it('is idempotent on a rerun', () => {
      const pairs = [pair('P1'), against('S1')];
      const first = applyLinks(base, pairs, docs, '2026-11-10')!;
      const promise = promiseSchema.parse({ ...base, ...first });
      expect(applyLinks(promise, pairs, docs, '2026-11-11')).toBeNull();
    });
  });
});

describe('applyLinks with SFS', () => {
  const sdocs = new Map([
    ...docs,
    ['P2', doc('P2', 'prop', '2025-09-01', '50')],
    ['PB', { ...doc('PB', 'prop', '2025-09-20', '1'), titel: 'Budgetpropositionen för 2026' }],
  ]);
  // Still within the 2022-2026 term: pending work holds a verdict (it no longer does once the term ends).
  const today = '2026-09-30';
  const laws = {
    'sfs-2026-100': { sfs: '2026:100', title: 'Lag (2026:100) om X', ikraft: '2026-07-01' },
    'sfs-2026-101': { sfs: '2026:101', title: 'Lag (2026:101) om Y', ikraft: '2026-07-01' },
    'sfs-2027-5': { sfs: '2027:5', title: 'Lag (2027:5) om Z', ikraft: '2027-01-01' },
    'sfs-2026-200': { sfs: '2026:200', title: 'Lag (2026:200) om W', ikraft: null },
  };
  const sfsFor = (
    byProp: Record<string, string[]>,
    labels: Record<string, [SfsLabel, 'high' | 'medium' | 'low']>,
    overrides: Record<
      string,
      { label: SfsLabel; reason: string; missing_sv?: string; ikraft?: string }
    > = {},
  ): SfsInput => ({
    laws,
    byProp,
    judgements: sfsJudgements(
      Object.entries(labels).map(([key, [label, confidence]]) => ({
        id: `tido-x::${key}`,
        label,
        confidence,
        missing_sv: label === 'full' ? '' : 'Reglerna gäller bara en del.',
      })),
      overrides,
    ),
  });
  const run = (sfs: SfsInput, pairs = [pair('P1')], promise: typeof base = base, d = today) =>
    applyLinks(promise, pairs, sdocs, d, new Map(), sfs);
  const sfsOf = (r: NonNullable<ReturnType<typeof run>>) =>
    r.evidence.filter((e) => e.kind === 'sfs') as { dok_id: string; date: string }[];
  const valid = (r: NonNullable<ReturnType<typeof run>>, p = base) =>
    expect(promiseSchema.safeParse({ ...p, ...r }).success).toBe(true);

  it('lets an override replace the note about what the law leaves out', () => {
    const r = run(
      sfsFor(
        { P1: ['sfs-2026-100'] },
        { 'sfs-2026-100': ['partial', 'low'] },
        { 'tido-x::sfs-2026-100': { label: 'partial', reason: 'r', missing_sv: 'Ny anteckning.' } },
      ),
    )!;
    expect((r.evidence.find((e) => e.kind === 'sfs') as { note: string }).note).toBe(
      'Ny anteckning.',
    );
  });

  it('takes a per-promise in-force date from an override for a law in force in stages (hemsida-g0xf)', () => {
    const r = run(
      sfsFor(
        { P1: ['sfs-2026-100'] },
        { 'sfs-2026-100': ['full', 'high'] },
        { 'tido-x::sfs-2026-100': { label: 'full', reason: 'r', ikraft: '2026-09-01' } },
      ),
    )!;
    expect(sfsOf(r).map((e) => e.date)).toEqual(['2026-09-01']);
    expect(r.verdict.reasoning).toContain('2026-09-01');
    expect(r.verdict.reasoning).not.toContain('2026-07-01');
    valid(r);
    // It also dates a law the register has no date for.
    const undated = run(
      sfsFor(
        { P1: ['sfs-2026-200'] },
        { 'sfs-2026-200': ['full', 'high'] },
        { 'tido-x::sfs-2026-200': { label: 'full', reason: 'r', ikraft: '2026-03-01' } },
      ),
    )!;
    expect(sfsOf(undated).map((e) => e.date)).toEqual(['2026-03-01']);
    expect(() =>
      sfsJudgements([], {
        'tido-x::sfs-2026-100': { label: 'full', reason: 'r', ikraft: '1 juli' },
      }),
    ).toThrow(/YYYY-MM-DD/);
  });

  it('says why, not that a part is missing, when only an undated law blocks fulfilled', () => {
    const r = run(
      sfsFor(
        { P1: ['sfs-2026-100', 'sfs-2026-200'] },
        { 'sfs-2026-100': ['full', 'high'], 'sfs-2026-200': ['full', 'high'] },
      ),
    )!;
    expect(r.verdict.value).toBe('partially_fulfilled');
    expect(r.verdict.reasoning).toContain('saknar uppgift om när den träder i kraft');
    expect(r.verdict.reasoning).not.toContain('bara en del av löftet');
    valid(r);
  });

  it('writes a gap text that several laws share only once', () => {
    const r = run(
      sfsFor(
        { P1: ['sfs-2026-100', 'sfs-2026-101'] },
        { 'sfs-2026-100': ['partial', 'high'], 'sfs-2026-101': ['partial', 'high'] },
        {
          'tido-x::sfs-2026-101': {
            label: 'partial',
            reason: 'r',
            missing_sv: 'reglerna  gäller bara en del',
          },
        },
      ),
    )!;
    expect(r.verdict.reasoning.match(/gäller bara en del/g)).toHaveLength(1);
  });

  it('returns the planning documents newer than the enacted proposition as `later`', () => {
    const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    const later = new Map([...sdocs, ['D9', doc('D9', 'dir', '2026-10-01', '9')]]);
    const r = applyLinks(base, [pair('P1'), pair('D9')], later, today, new Map(), sfs)!;
    expect(r.verdict.value).toBe('in_progress');
    expect(r.later?.map((e) => e.dok_id)).toEqual(['D9']);
    expect(run(sfs)!.later).toBeUndefined();
  });

  describe('a broken verdict set by the contrary check (hemsida-fu6g)', () => {
    const against = {
      kind: 'sfs',
      dok_id: 'sfs-2026-101',
      designation: 'SFS 2026:101',
      title: 'Lag (2026:101) om Y',
      date: '2026-07-01',
      url: 'https://svenskforfattningssamling.se/doc/2026101.html',
      relevance: 'contradicts',
      note: null,
    };
    const brokenBy = (assessedBy?: 'ai') =>
      promiseSchema.parse({
        ...base,
        verdict: {
          value: 'broken',
          ...(assessedBy ? { assessedBy } : {}),
          reasoning: 'Partiet gick emot löftet genom SFS 2026:101.',
          date: '2026-08-01',
          history: [{ value: 'unassessed', reasoning: '', date: '2022-10-14' }],
        },
        evidence: [against],
      });

    it('moves on when a later law delivers the promise, keeping the break in history and evidence', () => {
      const promise = brokenBy('ai');
      expect(applyLinksIneligibility(promise, undefined, new Set())).toBeNull();
      const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
      const r = run(sfs, [pair('P1')], promise)!;
      expect(r.verdict.value).toBe('fulfilled');
      expect(r.verdict.history.at(-1)).toMatchObject({ value: 'broken', assessedBy: 'ai' });
      expect(r.evidence.map((e) => (e as { dok_id: string }).dok_id)).toContain('sfs-2026-101');
      valid(r, promise);
    });

    it('stays broken when a rerun would only reach in_progress or unassessed', () => {
      const promise = brokenBy('ai');
      const pending = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'medium'] });
      expect(run(pending, [pair('P1')], promise)).toBeNull();
      expect(run(pending, [], promise)).toBeNull();
      expect(applyLinks(promise, [pair('P1')], sdocs, today)).toBeNull();
    });

    it('never touches a broken verdict that was not set by a model run', () => {
      const promise = brokenBy();
      expect(applyLinksIneligibility(promise, undefined, new Set())).toBe('unreproducible_verdict');
      const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
      expect(run(sfs, [pair('P1')], promise)).toBeNull();
    });
  });

  it('sets fulfilled for a law judged full at high confidence that is in force', () => {
    const r = run(sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] }))!;
    expect(r.verdict.value).toBe('fulfilled');
    expect(r.verdict.assessedBy).toBe('ai');
    expect(r.evidence.find((e) => e.kind === 'sfs')).toEqual({
      kind: 'sfs',
      dok_id: 'sfs-2026-100',
      designation: 'SFS 2026:100',
      title: 'Lag (2026:100) om X',
      date: '2026-07-01',
      url: 'https://svenskforfattningssamling.se/doc/2026100.html',
      relevance: 'full',
      note: null,
    });
    expect(r.verdict.reasoning).toContain('SFS 2026:100');
    expect(r.verdict.reasoning).toContain('2026-07-01');
    expect(r.verdict.reasoning).not.toContain('Ingen SFS-författning');
    valid(r);
  });

  it('keeps in_progress for a full below high confidence, with the sfs entry and neutral reasoning', () => {
    const r = run(sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'medium'] }))!;
    expect(r.verdict.value).toBe('in_progress');
    expect((r.evidence.find((e) => e.kind === 'sfs') as { relevance: string }).relevance).toBe(
      'full',
    );
    expect(r.verdict.reasoning).not.toContain('bara en del');
    expect(r.verdict.reasoning).toContain('trädde i kraft 2026-07-01');
    valid(r);
  });

  it('a linked dir/sou/ds newer than the newest enacted proposition keeps in_progress', () => {
    const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['partial', 'high'] });
    const r = run(sfs, [pair('P1'), pair('S2')])!;
    expect(r.verdict.value).toBe('in_progress');
    expect(r.verdict.reasoning).toContain('SOU 2025/26:2');
    // An older inquiry (before the proposition) does not.
    expect(run(sfs, [pair('P1'), pair('S1')])!.verdict.value).toBe('partially_fulfilled');
  });

  it('a law judged weaker blocks fulfilled', () => {
    const r = run(
      sfsFor(
        { P1: ['sfs-2026-100', 'sfs-2026-101'] },
        { 'sfs-2026-100': ['full', 'high'], 'sfs-2026-101': ['weaker', 'high'] },
      ),
    )!;
    expect(r.verdict.value).toBe('partially_fulfilled');
    expect(r.verdict.reasoning).toContain('Lagarna genomför bara en del');
  });

  it('a future law on the same proposition does not block fulfilled', () => {
    const r = run(
      sfsFor(
        { P1: ['sfs-2026-100', 'sfs-2027-5'] },
        { 'sfs-2026-100': ['full', 'high'], 'sfs-2027-5': ['partial', 'high'] },
      ),
    )!;
    expect(r.verdict.value).toBe('fulfilled');
    expect(sfsOf(r)).toHaveLength(2);
    valid(r);
  });

  it('an undated judged law on the same proposition blocks fulfilled', () => {
    const r = run(
      sfsFor(
        { P1: ['sfs-2026-100', 'sfs-2026-200'] },
        { 'sfs-2026-100': ['full', 'high'], 'sfs-2026-200': ['partial', 'high'] },
      ),
    )!;
    expect(r.verdict.value).toBe('partially_fulfilled');
  });

  it('sets partially_fulfilled for a partial law in force, with the gap in note and reasoning', () => {
    const r = run(sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['partial', 'high'] }))!;
    expect(r.verdict.value).toBe('partially_fulfilled');
    const e = r.evidence.find((x) => x.kind === 'sfs') as { relevance: string; note: string };
    expect(e.relevance).toBe('partial');
    expect(e.note).toBe('Reglerna gäller bara en del.');
    expect(r.verdict.reasoning).toContain('Reglerna gäller bara en del.');
    valid(r);
  });

  it('treats a weaker law as partial evidence', () => {
    const r = run(sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['weaker', 'high'] }))!;
    expect(r.verdict.value).toBe('partially_fulfilled');
    expect((r.evidence.find((x) => x.kind === 'sfs') as { relevance: string }).relevance).toBe(
      'partial',
    );
  });

  it('stays in_progress while another linked proposition has no law in force', () => {
    const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    const r = run(sfs, [pair('P1'), pair('P2')])!;
    expect(r.verdict.value).toBe('in_progress');
    expect(sfsOf(r)).toHaveLength(1);
    expect(r.verdict.reasoning).toContain('Prop. 2025/26:50');
    valid(r);
  });

  describe('once the term has ended (hemsida-7lus)', () => {
    const ended = '2026-12-26';

    it('termHasEnded starts on 1 October of the election year', () => {
      expect(termHasEnded('2022-2026', '2026-09-30')).toBe(false);
      expect(termHasEnded('2022-2026', '2026-10-01')).toBe(true);
      expect(termHasEnded('2018-2022', '2026-01-01')).toBe(true);
    });

    it('another proposition with no law no longer holds a full law at in_progress', () => {
      const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
      const r = run(sfs, [pair('P1'), pair('P2')], base, ended)!;
      expect(r.verdict.value).toBe('fulfilled');
      expect(r.verdict.reasoning).not.toContain('har ännu ingen beslutad lag');
      valid(r);
    });

    it('a later dir/sou/ds no longer holds a partial law, and is not reported as later', () => {
      const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['partial', 'high'] });
      const r = run(sfs, [pair('P1'), pair('S2')], base, ended)!;
      expect(r.verdict.value).toBe('partially_fulfilled');
      expect(r.later).toBeUndefined();
      valid(r);
    });

    it('a lone full below high confidence stays in_progress (still unconfirmed)', () => {
      const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'medium'] });
      expect(run(sfs, [pair('P1'), pair('S2')], base, ended)!.verdict.value).toBe('in_progress');
    });

    it('a proposition with no law at all still gives in_progress, not a law verdict', () => {
      expect(run(sfsFor({}, {}), [pair('P2')], base, ended)!.verdict.value).toBe('in_progress');
    });

    describe('a law with no in-force date (hemsida-29jr)', () => {
      const issuedLaw = (extra: Partial<SfsLawInfo> = {}): SfsInput => {
        const sfs = sfsFor({ P1: ['sfs-2026-200'] }, { 'sfs-2026-200': ['full', 'high'] });
        return {
          ...sfs,
          laws: {
            ...sfs.laws,
            'sfs-2026-200': {
              ...laws['sfs-2026-200'],
              rskr: ['2025/26:437'],
              issued: '2026-08-20',
              ...extra,
            },
          },
        };
      };

      it('counts from its issue date on an ended term, marked in_force_unset', () => {
        const r = run(issuedLaw(), [pair('P1')], base, ended)!;
        expect(r.verdict.value).toBe('fulfilled');
        const [law] = r.evidence.filter((e) => e.kind === 'sfs');
        expect(law).toMatchObject({ date: '2026-08-20', in_force_unset: true });
        expect(r.verdict.reasoning).toContain('utfärdades 2026-08-20');
        expect(r.verdict.reasoning).toContain('inte bestämt när den ska träda i kraft');
        expect(r.verdict.reasoning).not.toContain('trädde i kraft');
        valid(r);
      });

      it('does not count while the term runs', () => {
        const r = run(issuedLaw(), [pair('P1')], base, today)!;
        expect(r.verdict.value).toBe('in_progress');
        expect(sfsOf(r)).toHaveLength(0);
      });

      it('does not count without an issue date, when issued after the term, decided after it, or cancelled', () => {
        for (const extra of [
          { issued: undefined },
          { issued: '2026-10-02' },
          { rskr: ['2026/27:12'] },
          { omfattning: 'utgår genom 2027:10' },
        ]) {
          const r = run(issuedLaw(extra), [pair('P1')], base, ended)!;
          expect(r.verdict.value).toBe('in_progress');
          expect(sfsOf(r)).toHaveLength(0);
        }
      });

      it('countsUndated never applies to a dated law', () => {
        expect(countsUndated({ ikraft: '2026-07-01', issued: '2026-06-01' }, '2022-2026')).toBe(
          false,
        );
        expect(countsUndated({ ikraft: null, issued: '2026-06-01' }, '2022-2026')).toBe(true);
      });

      it('countsUndated refuses a law whose start an ikraftträdandeförordning has set', () => {
        expect(
          countsUndated(
            { ikraft: null, issued: '2026-06-01', start_set_by: ['2026:2000'] },
            '2022-2026',
          ),
        ).toBe(false);
      });
    });
  });

  it('never writes a rejected law, and the promise then stays without law evidence', () => {
    const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    const r = applyLinks(
      base,
      [pair('P1')],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(['sfs-2026-100']),
    )!;
    expect(sfsOf(r)).toHaveLength(0);
    expect(r.verdict.value).toBe('in_progress');
  });

  it('a proposition whose law is rejected is still decided, not pending (hemsida-473)', () => {
    const sfs = sfsFor(
      { P1: ['sfs-2026-100'], PB: ['sfs-2026-101'] },
      { 'sfs-2026-100': ['full', 'high'], 'sfs-2026-101': ['partial', 'high'] },
    );
    const r = applyLinks(
      base,
      [pair('P1'), pair('PB')],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(['sfs-2026-101']),
    )!;
    expect(r.verdict.value).toBe('fulfilled');
    expect(sfsOf(r)).toHaveLength(1);
  });

  it('ignores a budget proposition without laws when looking for pending propositions', () => {
    const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    expect(run(sfs, [pair('P1'), pair('PB')])!.verdict.value).toBe('fulfilled');
  });

  it('a budget document whose only law is judged none neither decides nor hides a pending directive', () => {
    const d = new Map(sdocs).set('PU', {
      ...doc('PU', 'prop', '2026-09-20', '1'),
      titel: 'Budgetpropositionen för 2026 - Utgiftsområde 10',
    });
    const withDir = new Map(d).set('S3', doc('S3', 'dir', '2026-06-01', '9'));
    const sfs = sfsFor(
      { P1: ['sfs-2026-100'], PU: ['sfs-2026-101'] },
      { 'sfs-2026-100': ['full', 'high'], 'sfs-2026-101': ['none', 'high'] },
    );
    // PU is dated after P1; if it counted as decided, the directive (2026-06-01) would no longer be later.
    const r = applyLinks(
      base,
      [pair('P1'), pair('PU'), pair('S3')],
      withDir,
      today,
      new Map(),
      sfs,
    )!;
    expect(r.verdict.value).toBe('in_progress');
  });

  it('a budget proposition with a judged law is evidence for fulfilled', () => {
    const sfs = sfsFor({ PB: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    const r = run(sfs, [pair('PB')])!;
    expect(r.verdict.value).toBe('fulfilled');
    expect(sfsOf(r).map((e) => e.dok_id)).toEqual(['sfs-2026-100']);
  });

  describe('a budget-bill chapter whose law step still lands on in_progress (hemsida-1ds7, round 3)', () => {
    // `deliversLaw` makes PB (a budget-bill chapter) satisfy `hasPlanning` on its own once it
    // delivers a law, but `sfsOutcome` can still return `in_progress` for that same law (full below
    // high confidence, or no in-force date yet) -- with no OTHER dir/sou/ds/prop backing it, the
    // schema's budget-bill rule rejects a bare in_progress like that. Both cases must fall back to
    // unassessed instead of producing a verdict `promiseSchema` throws on.

    it('falls back to unassessed for a full law below high confidence', () => {
      const sfs = sfsFor({ PB: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'medium'] });
      const r = run(sfs, [pair('PB')])!;
      expect(r.verdict.value).toBe('unassessed');
      expect(sfsOf(r).map((e) => e.dok_id)).toEqual(['sfs-2026-100']);
      valid(r);
    });

    it('falls back to unassessed for a law with no in-force date yet', () => {
      const sfs = sfsFor({ PB: ['sfs-2026-200'] }, { 'sfs-2026-200': ['full', 'high'] });
      const r = run(sfs, [pair('PB')])!;
      expect(r.verdict.value).toBe('unassessed');
      expect(sfsOf(r)).toHaveLength(0);
      valid(r);
    });

    it('still reaches in_progress when a real, non-budget-bill prop backs it too', () => {
      const sfs = sfsFor({ PB: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'medium'] });
      const r = run(sfs, [pair('PB'), pair('P1')])!;
      expect(r.verdict.value).toBe('in_progress');
      valid(r);
    });
  });

  it('counts a proposition whose only law was judged none as having a law in force', () => {
    const sfs = sfsFor(
      { P1: ['sfs-2026-100'], P2: ['sfs-2026-101'] },
      { 'sfs-2026-100': ['full', 'high'], 'sfs-2026-101': ['none', 'high'] },
    );
    const r = run(sfs, [pair('P1'), pair('P2')])!;
    expect(r.verdict.value).toBe('fulfilled');
    expect(sfsOf(r).map((e) => e.dok_id)).toEqual(['sfs-2026-100']);
  });

  it('a law with a future in-force date counts as fulfilled and names the date in future tense', () => {
    const r = run(sfsFor({ P1: ['sfs-2027-5'] }, { 'sfs-2027-5': ['full', 'high'] }))!;
    expect(r.verdict.value).toBe('fulfilled');
    expect(sfsOf(r)[0]!.date).toBe('2027-01-01');
    expect(r.verdict.reasoning).toContain('träder i kraft 2027-01-01');
    expect(r.verdict.reasoning).not.toContain('trädde i kraft');
    valid(r);
  });

  it('the verdict does not depend on today relative to the in-force date', () => {
    const sfs = sfsFor({ P1: ['sfs-2027-5'] }, { 'sfs-2027-5': ['full', 'high'] });
    expect(run(sfs, [pair('P1')], base, '2027-01-01')!.verdict.value).toBe('fulfilled');
    expect(run(sfs, [pair('P1')], base, '2026-12-31')!.verdict.value).toBe('fulfilled');
  });

  it('adds no sfs entry for a law without in-force date and stays in_progress', () => {
    const r = run(sfsFor({ P1: ['sfs-2026-200'] }, { 'sfs-2026-200': ['full', 'high'] }))!;
    expect(r.verdict.value).toBe('in_progress');
    expect(sfsOf(r)).toHaveLength(0);
    expect(r.verdict.reasoning).toContain('Ingen SFS-författning');
  });

  it('laws on two propositions, one still in the future, both count', () => {
    const sfs = sfsFor(
      { P1: ['sfs-2026-100'], P2: ['sfs-2027-5'] },
      { 'sfs-2026-100': ['full', 'high'], 'sfs-2027-5': ['full', 'high'] },
    );
    const r = run(sfs, [pair('P1'), pair('P2')])!;
    expect(r.verdict.value).toBe('fulfilled');
    expect(sfsOf(r)).toHaveLength(2);
  });

  it('a future law keeps in_progress when it is only a medium-confidence full', () => {
    const r = run(sfsFor({ P1: ['sfs-2027-5'] }, { 'sfs-2027-5': ['full', 'medium'] }))!;
    expect(r.verdict.value).toBe('in_progress');
    expect(sfsOf(r)).toHaveLength(1);
  });

  it('adds no sfs evidence for coverage none or a missing judgement', () => {
    const sfs = sfsFor(
      { P1: ['sfs-2026-100', 'sfs-2026-101'] },
      { 'sfs-2026-100': ['none', 'high'] },
    );
    const r = run(sfs)!;
    expect(r.verdict.value).toBe('in_progress');
    expect(sfsOf(r)).toHaveLength(0);
  });

  it('does not handle sfs for non-legislative promises', () => {
    const budgetPromise = promiseSchema.parse({ ...base, type: 'other_action' });
    const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    const r = run(sfs, [pair('P1')], budgetPromise)!;
    expect(r.verdict.value).toBe('in_progress');
    expect(sfsOf(r)).toHaveLength(0);
    // The missing-law placeholder only makes sense for a law promise.
    expect(r.verdict.reasoning).not.toContain('SFS-författning');
  });

  it('only uses laws reached through linked propositions', () => {
    const sfs = sfsFor({ P2: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    const r = run(sfs)!;
    expect(r.verdict.value).toBe('in_progress');
    expect(sfsOf(r)).toHaveLength(0);
  });

  it('overrides replace the judge label before the rules run', () => {
    const labels: Record<string, [SfsLabel, 'high']> = { 'sfs-2026-100': ['full', 'high'] };
    const byProp = { P1: ['sfs-2026-100'] };
    const none = run(
      sfsFor(byProp, labels, { 'tido-x::sfs-2026-100': { label: 'none', reason: 'wrong' } }),
    )!;
    expect(none.verdict.value).toBe('in_progress');
    expect(sfsOf(none)).toHaveLength(0);
    const partial = run(
      sfsFor(byProp, labels, { 'tido-x::sfs-2026-100': { label: 'partial', reason: 'part' } }),
    )!;
    expect(partial.verdict.value).toBe('partially_fulfilled');
  });

  it('is idempotent and keeps earlier verdicts in history when the value changes', () => {
    const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    const first = run(sfs)!;
    const promise = promiseSchema.parse({ ...base, ...first });
    expect(run(sfs, [pair('P1')], promise, '2026-11-12')).toBeNull();
    // An override downgrades it: the fulfilled verdict goes to history.
    const down = run(
      sfsFor(
        { P1: ['sfs-2026-100'] },
        { 'sfs-2026-100': ['full', 'high'] },
        {
          'tido-x::sfs-2026-100': { label: 'partial', reason: 'r' },
        },
      ),
      [pair('P1')],
      promise,
      '2026-11-12',
    )!;
    expect(down.verdict.value).toBe('partially_fulfilled');
    expect(down.verdict.history.map((h) => h.value)).toEqual(['unassessed', 'fulfilled']);
    // A law that is no longer judged is dropped again.
    const dropped = run(sfsFor({ P1: ['sfs-2026-100'] }, {}), [pair('P1')], promise, '2026-11-12')!;
    expect(dropped.verdict.value).toBe('in_progress');
    expect(sfsOf(dropped)).toHaveLength(0);
  });

  it('leaves hand-set verdicts alone', () => {
    const hand = promiseSchema.parse({
      ...base,
      evidence: [evidenceFor(pair('P1'), sdocs.get('P1')!)],
      verdict: { value: 'in_progress', reasoning: 'Handskriven bedömning.', date: '2026-01-01' },
    });
    const sfs = sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] });
    expect(run(sfs, [pair('P1')], hand)).toBeNull();
  });

  it('without sfs input nothing changes and existing sfs evidence stays', () => {
    const first = run(sfsFor({ P1: ['sfs-2026-100'] }, { 'sfs-2026-100': ['full', 'high'] }))!;
    const promise = promiseSchema.parse({ ...base, ...first });
    expect(applyLinks(promise, [pair('P1')], sdocs, today)).toBeNull();
    expect(promise.verdict.value).toBe('fulfilled');
  });
});

describe('applyLinks for inquiry promises', () => {
  const inquiry = promiseSchema.parse({ ...base, type: 'inquiry' });
  const idocs = new Map([
    ['D1', doc('D1', 'dir', '2023-05-01', '40')],
    ['S9', doc('S9', 'sou', '2025-06-01', '9')],
    ['P1', doc('P1', 'prop', '2026-03-17', '207')],
  ]);
  const today = '2026-11-12';
  const run = (pairs: JudgedPair[], promise = inquiry) => applyLinks(promise, pairs, idocs, today)!;

  it('is fulfilled by a directive judged match at high confidence, without any law', () => {
    const r = run([pair('D1')]);
    expect(r.verdict.value).toBe('fulfilled');
    expect(r.verdict.reasoning).toContain('Dir. 2025/26:40');
    expect(r.verdict.reasoning).not.toMatch(/lag/i);
    expect(r.evidence.some((e) => e.kind === 'sfs')).toBe(false);
    expect(promiseSchema.safeParse({ ...inquiry, ...r }).success).toBe(true);
  });

  it('a later SOU is shown as evidence and does not block fulfilled', () => {
    const r = run([pair('D1'), pair('S9')]);
    expect(r.evidence.map((e) => e.kind)).toEqual(['dir', 'sou']);
    expect(r.verdict.value).toBe('fulfilled');
    expect(r.verdict.reasoning).toContain('SOU 2025/26:9');
    expect(promiseSchema.safeParse({ ...inquiry, ...r }).success).toBe(true);
  });

  it('is partially_fulfilled for a partial directive and in_progress for a medium one', () => {
    expect(run([pair('D1', { label: 'partial' })]).verdict.value).toBe('partially_fulfilled');
    expect(run([pair('D1', { confidence: 'medium' })]).verdict.value).toBe('in_progress');
  });

  it('words a supplementary directive as a changed assignment, not an appointment', () => {
    const tdocs = new Map(idocs);
    tdocs.set('D2', {
      ...doc('D2', 'dir', '2023-02-16', '26'),
      titel: 'Tilläggsdirektiv till Utredningen om X',
    });
    const r = applyLinks(inquiry, [pair('D2')], tdocs, today)!;
    expect(r.verdict.value).toBe('fulfilled');
    expect(r.verdict.reasoning).toContain('ett ändrat uppdrag');
    expect(r.verdict.reasoning).not.toContain('har tillsatt utredningen');
  });

  it('stays in_progress without a directive (SOU only)', () => {
    const r = run([pair('S9')]);
    expect(r.verdict.value).toBe('in_progress');
    expect(promiseSchema.safeParse({ ...inquiry, ...r }).success).toBe(true);
  });

  it('a rerun without sfs input recomputes and then settles', () => {
    const first = run([pair('D1')]);
    const promise = promiseSchema.parse({ ...inquiry, ...first });
    expect(applyLinks(promise, [pair('D1')], idocs, today)).toBeNull();
    const down = applyLinks(promise, [pair('D1', { confidence: 'medium' })], idocs, today)!;
    expect(down.verdict.value).toBe('in_progress');
  });

  it('a legislative promise with only a directive stays in_progress', () => {
    expect(run([pair('D1')], base).verdict.value).toBe('in_progress');
  });
});

describe('rebaseVerdict', () => {
  const v = (value: string, date: string, history: unknown[] = []) =>
    ({
      value,
      assessedBy: 'ai',
      reasoning: `r-${value}`,
      date,
      history,
    }) as never as typeof base.verdict;
  const baseV = v('unassessed', '2022-10-14');

  it('leaves the whole block as on base when the value is unchanged', () => {
    const next = v('unassessed', '2026-11-20', [
      { value: 'in_progress', reasoning: 'x', date: 'd' },
    ]);
    expect(rebaseVerdict(next, baseV, '2026-11-24')).toEqual(baseV);
  });

  it('records only the base verdict in history when the value changes', () => {
    const next = v('in_progress', '2026-11-20', [{ value: 'fake', reasoning: 'x', date: 'd' }]);
    const out = rebaseVerdict(next, baseV, '2026-11-24');
    expect(out.date).toBe('2026-11-24');
    expect(out.history.map((h) => h.value)).toEqual(['unassessed']);
  });

  it('takes value, reasoning and assessedBy from the new verdict and appends base to a non-empty history', () => {
    const older = { value: 'unassessed', reasoning: 'old', date: '2022-01-01' };
    const published = { ...v('in_progress', '2026-11-01', [older]), assessedBy: undefined };
    const next = {
      ...v('fulfilled', '2026-11-20', [{ value: 'fake', reasoning: 'x', date: 'd' }]),
      reasoning: 'new reasoning',
    };
    const out = rebaseVerdict(next, published as never, '2026-11-24');
    expect(out.value).toBe('fulfilled');
    expect(out.reasoning).toBe('new reasoning');
    expect(out.assessedBy).toBe('ai');
    expect(out.date).toBe('2026-11-24');
    expect(out.history).toEqual([
      older,
      { value: 'in_progress', reasoning: 'r-in_progress', date: '2026-11-01' },
    ]);
  });

  it('keeps the computed verdict when the promise is not on base', () => {
    const next = v('in_progress', '2026-11-20');
    expect(rebaseVerdict(next, null, '2026-11-24')).toBe(next);
  });
});

describe('isDowngrade', () => {
  it('flags only a lowered fulfilled / partially_fulfilled verdict', () => {
    expect(isDowngrade('fulfilled', 'in_progress')).toBe(true);
    expect(isDowngrade('fulfilled', 'partially_fulfilled')).toBe(true);
    expect(isDowngrade('partially_fulfilled', 'unassessed')).toBe(true);
    expect(isDowngrade('partially_fulfilled', 'fulfilled')).toBe(false);
    expect(isDowngrade('fulfilled', 'fulfilled')).toBe(false);
    expect(isDowngrade('in_progress', 'unassessed')).toBe(false);
  });
});

describe('selectedId', () => {
  it('applies --ids and --exclude', () => {
    expect(selectedId('a', new Set(), new Set())).toBe(true);
    expect(selectedId('a', new Set(['b']), new Set())).toBe(false);
    expect(selectedId('a', new Set(['a']), new Set(['a']))).toBe(false);
    expect(selectedId('a', new Set(), new Set(['b']))).toBe(true);
  });
});

describe('mergeSfsJudgementsNeverLower', () => {
  const j = (
    label: SfsLabel,
    confidence: 'high' | 'medium' | 'low',
    missing_sv = '',
  ): { label: SfsLabel; confidence: 'high' | 'medium' | 'low'; missing_sv: string } => ({
    label,
    confidence,
    missing_sv,
  });

  it('keeps a law judged only in the baseline or only incoming as is', () => {
    const merged = mergeSfsJudgementsNeverLower(
      new Map([['a', j('full', 'high')]]),
      new Map([['b', j('partial', 'medium')]]),
    );
    expect(merged.get('a')).toEqual(j('full', 'high'));
    expect(merged.get('b')).toEqual(j('partial', 'medium'));
  });

  it('never lowers the label or the confidence for a law judged in both', () => {
    expect(
      mergeSfsJudgementsNeverLower(
        new Map([['a', j('full', 'high')]]),
        new Map([['a', j('none', 'high')]]),
      ).get('a'),
    ).toEqual(j('full', 'high'));
    expect(
      mergeSfsJudgementsNeverLower(
        new Map([['a', j('full', 'high')]]),
        new Map([['a', j('full', 'low')]]),
      ).get('a'),
    ).toEqual(j('full', 'high'));
  });

  it('takes the incoming judgement when it is better', () => {
    expect(
      mergeSfsJudgementsNeverLower(
        new Map([['a', j('partial', 'medium', 'gammal')]]),
        new Map([['a', j('full', 'high', 'ny')]]),
      ).get('a'),
    ).toEqual(j('full', 'high', 'ny'));
  });

  it('never mixes the label of one judgement with the confidence of the other (hemsida-4np.21.4 review: bug 1)', () => {
    // A committed `full`/`medium` plus an incoming `none`/`high`: the whole incoming judgement is
    // worse (lower label), so the committed one wins intact — never `full`/`high`, which would
    // fabricate a confirmation nobody made.
    expect(
      mergeSfsJudgementsNeverLower(
        new Map([['a', j('full', 'medium')]]),
        new Map([['a', j('none', 'high')]]),
      ).get('a'),
    ).toEqual(j('full', 'medium'));
    // Same for an incoming `partial`/`high`: still a lower label than the committed `full`, so the
    // committed `full`/`medium` wins intact, not `full`/`high`.
    expect(
      mergeSfsJudgementsNeverLower(
        new Map([['a', j('full', 'medium')]]),
        new Map([['a', j('partial', 'high')]]),
      ).get('a'),
    ).toEqual(j('full', 'medium'));
  });
});

describe('synthesizeBaselinePairs', () => {
  it('maps relevance back to a judged label and stage from doktyp', () => {
    const inProgress = promiseSchema.parse({
      ...base,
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
          kind: 'bet',
          dok_id: 'B1',
          designation: 'Bet. 2025/26:SoU18',
          title: 'T',
          date: '2026-05-01',
          url: 'https://x/B1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const pairs = synthesizeBaselinePairs(inProgress, docs, 'low');
    expect(pairs.find((p) => p.document_id === 'P1')).toMatchObject({
      label: 'partial',
      stage: 'preparatory',
      confidence: 'low',
      proposed: true,
    });
    expect(pairs.find((p) => p.document_id === 'B1')).toMatchObject({
      label: 'match',
      stage: 'definitive',
      confidence: 'low',
    });
  });

  it('never synthesizes a pair for a hand-curated skr entry (real-data sanity check)', () => {
    // A `skr` entry is added by hand for an other_action promise (a regeringsskrivelse); the store
    // files the underlying document under doktyp `prop`, and `applyLinks`'s own `isSkrivelse` check
    // excludes it from ever becoming a pair there. Synthesizing a pair for it anyway would mark the
    // document "judged this run", get filtered out by that same exclusion, and permanently drop
    // committed evidence `applyLinks` was never going to touch — found via a real dry run against
    // actual promise data (val2022-m-nationell-strategi-mot-sjalvmord / HC0377).
    const skrDoc = new Map([
      [
        'SKR1',
        { ...doc('SKR1', 'prop', '2025-01-10', '77'), text: 'Regeringens skrivelse 2025/26:77' },
      ],
    ]);
    const withSkr = promiseSchema.parse({
      ...base,
      type: 'other_action',
      evidence: [
        {
          kind: 'skr',
          dok_id: 'SKR1',
          designation: 'Skr. 2025/26:77',
          title: 'T',
          date: '2025-01-10',
          url: 'https://x/SKR1',
          relevance: 'partial',
          note: null,
        },
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    expect(synthesizeBaselinePairs(withSkr, skrDoc, 'low')).toEqual([]);
  });

  it('skips evidence whose document is not in the store (applyLinks keeps it as unjudged)', () => {
    const withGhost = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'GHOST',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-01-01',
          url: 'https://x/g',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    expect(synthesizeBaselinePairs(withGhost, docs, 'low')).toEqual([]);
  });

  it('synthesizes a high-confidence directive pair when the inquiry promise is already fulfilled', () => {
    const idocs = new Map([['D1', doc('D1', 'dir', '2023-05-01', '40')]]);
    const fulfilled = promiseSchema.parse({
      ...base,
      type: 'inquiry',
      evidence: [
        {
          kind: 'dir',
          dok_id: 'D1',
          designation: 'Dir. 2025/26:40',
          title: 'T',
          date: '2023-05-01',
          url: 'https://x/D1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    // The run's own threshold is low, but the synthesized baseline must stay high: a fulfilled
    // inquiry needs a high-confidence directive match to stay fulfilled (see applyInquiry).
    expect(synthesizeBaselinePairs(fulfilled, idocs, 'low')[0]).toMatchObject({
      label: 'match',
      confidence: 'high',
    });
  });

  it('only gives high confidence to the directive whose relevance matches the recorded verdict (hemsida-4np.21.4 review: bug 3)', () => {
    // partially_fulfilled, via a `partial`-relevance directive (D2, high in the original judgement).
    // D1 is a separate, `full`-relevance directive that was only ever medium confidence (unconfirmed,
    // so it did NOT drive the verdict): it must stay at the run's threshold, not jump to high just
    // because the promise happens to be partially_fulfilled.
    const idocs = new Map([
      ['D1', doc('D1', 'dir', '2023-05-01', '40')],
      ['D2', doc('D2', 'dir', '2024-01-10', '12')],
    ]);
    const partiallyFulfilled = promiseSchema.parse({
      ...base,
      type: 'inquiry',
      evidence: [
        {
          kind: 'dir',
          dok_id: 'D1',
          designation: 'Dir. 2025/26:40',
          title: 'T',
          date: '2023-05-01',
          url: 'https://x/D1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'dir',
          dok_id: 'D2',
          designation: 'Dir. 2025/26:12',
          title: 'T',
          date: '2024-01-10',
          url: 'https://x/D2',
          relevance: 'partial',
          note: null,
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
    const pairs = synthesizeBaselinePairs(partiallyFulfilled, idocs, 'low');
    expect(pairs.find((p) => p.document_id === 'D1')).toMatchObject({
      label: 'match',
      confidence: 'low',
    });
    expect(pairs.find((p) => p.document_id === 'D2')).toMatchObject({
      label: 'partial',
      confidence: 'high',
    });
  });

  it('never gives high confidence outside an inquiry promise, whatever the verdict', () => {
    const legislativeFulfilled = promiseSchema.parse({
      ...base,
      type: 'legislative',
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-100',
          designation: 'SFS 2026:100',
          title: 'Lag (2026:100) om X',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    expect(synthesizeBaselinePairs(legislativeFulfilled, docs, 'low')[0]).toMatchObject({
      label: 'match',
      confidence: 'low',
    });
  });
});

describe('synthesizeBaselineSfs', () => {
  const sfsEvidence = (relevance: 'full' | 'partial', note: string | null = null) => ({
    kind: 'sfs' as const,
    dok_id: 'sfs-2026-100',
    designation: 'SFS 2026:100',
    title: 'Lag (2026:100) om X',
    date: '2026-07-01',
    url: 'https://x',
    relevance,
    note,
  });

  const propEvidence = {
    kind: 'prop' as const,
    dok_id: 'P1',
    designation: 'Prop. 2025/26:207',
    title: 'T',
    date: '2026-03-17',
    url: 'https://x/P1',
    relevance: 'full' as const,
    note: null,
  };

  it('gives a full law high confidence only when the verdict is fulfilled, not partially_fulfilled', () => {
    const inProgress = promiseSchema.parse({
      ...base,
      evidence: [propEvidence, sfsEvidence('full')],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    expect(synthesizeBaselineSfs(inProgress).get('tido-x::sfs-2026-100')).toEqual({
      label: 'full',
      confidence: 'medium',
      missing_sv: '',
    });

    const fulfilled = promiseSchema.parse({
      ...inProgress,
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    expect(synthesizeBaselineSfs(fulfilled).get('tido-x::sfs-2026-100')?.confidence).toBe('high');

    // partially_fulfilled can be reached by a DIFFERENT law (a sibling weaker/undated one, or this
    // law simply being non-full elsewhere): a full-relevance law here must not be assumed to be the
    // one that earned it, so it stays medium (hemsida-4np.21.4 review: bug 2).
    const partiallyFulfilled = promiseSchema.parse({
      ...inProgress,
      verdict: {
        value: 'partially_fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    expect(synthesizeBaselineSfs(partiallyFulfilled).get('tido-x::sfs-2026-100')?.confidence).toBe(
      'medium',
    );
  });

  it('carries the note over for a non-full law, synthesized as the more conservative "weaker"', () => {
    const partial = promiseSchema.parse({
      ...base,
      evidence: [sfsEvidence('partial', 'Saknar en del.')],
      verdict: {
        value: 'partially_fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    // The evidence schema does not keep the partial/weaker distinction; `weaker` is the safe guess
    // (it only ever adds blocking of `fulfilled`, never removes it).
    expect(synthesizeBaselineSfs(partial).get('tido-x::sfs-2026-100')).toEqual({
      label: 'weaker',
      confidence: 'medium',
      missing_sv: 'Saknar en del.',
    });
  });

  it('synthesizes a non-full law as partial, not weaker, on an already-fulfilled promise (round 2 review: bug 1)', () => {
    // `weaker` blocks `fulfilled` (sfsOutcome's `blocked`), so a `weaker` law could never have
    // coexisted with a committed `fulfilled` verdict in the first place; guessing `weaker` here would
    // wrongly recompute the promise down to partially_fulfilled.
    const fulfilledWithNonFullLaw = promiseSchema.parse({
      ...base,
      evidence: [
        sfsEvidence('partial', 'En annan lag täcker resten.'),
        // fulfilled needs a law judged full next to it (docs/data-model.md, "Budget decisions")
        { ...sfsEvidence('full'), dok_id: 'sfs-2026-101', designation: 'SFS 2026:101' },
      ],
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    expect(synthesizeBaselineSfs(fulfilledWithNonFullLaw).get('tido-x::sfs-2026-100')).toEqual({
      label: 'partial',
      confidence: 'medium',
      missing_sv: 'En annan lag täcker resten.',
    });
  });
});

describe('applyLinksIncremental', () => {
  const sdocs = new Map([...docs, ['P2', doc('P2', 'prop', '2026-04-01', '300')]]);
  const laws = {
    'sfs-2026-100': { sfs: '2026:100', title: 'Lag (2026:100) om X', ikraft: '2026-07-01' },
  };
  const today = '2026-11-10';

  it('does NOT freeze a promise left unassessed with only a budget-bill chapter (code-reviewer round 4)', () => {
    const withBudgetBill = new Map(sdocs).set('BB1', doc('BB1', 'prop', '2026-09-20'));
    // Run 1: an incremental run that only finds the budget-bill chapter. Leaves it unassessed with
    // the chapter as evidence, same as applyLinks directly.
    const run1 = applyLinksIncremental(base, [pair('BB1')], withBudgetBill, '2026-11-10')!;
    expect(run1.verdict.value).toBe('unassessed');
    const committed = promiseSchema.parse({ ...base, ...run1 });
    // Run 2: a later incremental run finds a real, non-budget-bill prop alongside it. Before the
    // round-4 fix, the chapter alone made the "unassessed with evidence already attached" guard
    // mistake this for hand-curated and return null here forever.
    const run2 = applyLinksIncremental(committed, [pair('P2')], withBudgetBill, '2026-11-20');
    expect(run2).not.toBeNull();
    expect(run2!.verdict.value).toBe('in_progress');
    expect(
      run2!.evidence
        .filter(isRiksdagEvidence)
        .map((e) => e.dok_id)
        .sort(),
    ).toEqual(['BB1', 'P2']);
  });

  it('adds a new pair while keeping all previously committed evidence', () => {
    const committed = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const r = applyLinksIncremental(
      committed,
      [pair('P2')],
      sdocs,
      today,
      new Map(),
      undefined,
      new Set(),
      [],
      'low',
    )!;
    const ids = r.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id);
    expect(ids).toEqual(expect.arrayContaining(['P1', 'P2']));
    expect(ids).toHaveLength(2);
  });

  it('is a no-op when fed only the pairs already reflected in the committed evidence', () => {
    const committed = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    expect(
      applyLinksIncremental(
        committed,
        [pair('P1')],
        sdocs,
        today,
        new Map(),
        undefined,
        new Set(),
        [],
        'low',
      ),
    ).toBeNull();
  });

  it('is idempotent: applying the same new pair twice changes nothing the second time', () => {
    const committed = promiseSchema.parse({
      ...base,
      evidence: [],
      verdict: { value: 'unassessed', reasoning: '', date: '2026-10-01' },
    });
    const first = applyLinksIncremental(
      committed,
      [pair('P1')],
      sdocs,
      today,
      new Map(),
      undefined,
      new Set(),
      [],
      'low',
    )!;
    const next = promiseSchema.parse({ ...committed, ...first });
    expect(
      applyLinksIncremental(
        next,
        [pair('P1')],
        sdocs,
        today,
        new Map(),
        undefined,
        new Set(),
        [],
        'low',
      ),
    ).toBeNull();
  });

  it('never lowers an ai fulfilled verdict when this run only has an sfs "none" judgement for the law', () => {
    const fulfilled = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-100',
          designation: 'SFS 2026:100',
          title: 'Lag (2026:100) om X',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    // This run re-judged the law as "none" (e.g. a stale/incomplete partial run) and also adds one
    // unrelated new document pair (a bet, not a new proposition, so it never becomes pending work),
    // so the promise is in scope for this run.
    const sfs: SfsInput = {
      laws,
      byProp: { P1: ['sfs-2026-100'] },
      judgements: sfsJudgements([
        { id: 'tido-x::sfs-2026-100', label: 'none', confidence: 'high', missing_sv: '' },
      ]),
    };
    const r = applyLinksIncremental(
      fulfilled,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    );
    expect(r).not.toBeNull();
    expect(r!.verdict.value).toBe('fulfilled');
    expect(r!.evidence.some((e) => e.kind === 'sfs' && e.dok_id === 'sfs-2026-100')).toBe(true);
  });

  it('promotes a new high-confidence full law on an in_progress promise with no other pending work', () => {
    const inProgress = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const sfs: SfsInput = {
      laws,
      byProp: { P1: ['sfs-2026-100'] },
      judgements: sfsJudgements([
        { id: 'tido-x::sfs-2026-100', label: 'full', confidence: 'high', missing_sv: '' },
      ]),
    };
    const r = applyLinksIncremental(
      inProgress,
      [pair('P1')],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    )!;
    expect(r.verdict.value).toBe('fulfilled');
  });

  it('does not promote an existing medium-confidence sfs full to fulfilled on its own', () => {
    const inProgress = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-100',
          designation: 'SFS 2026:100',
          title: 'Lag (2026:100) om X',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const sfs: SfsInput = {
      laws,
      byProp: { P1: ['sfs-2026-100'] },
      // This run only touches an unrelated document; it never re-judges sfs-2026-100.
      judgements: sfsJudgements([]),
    };
    const r = applyLinksIncremental(
      inProgress,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    );
    expect(r).not.toBeNull();
    expect(r!.verdict.value).toBe('in_progress');
  });

  it('never promotes partially_fulfilled to fulfilled from an unconfirmed full law (hemsida-4np.21.4 review: bug 2)', () => {
    // partially_fulfilled because of a weaker law, PLUS a separate full law that was never
    // confirmed at high confidence (it did not drive the verdict). An unrelated new pair this run
    // must not let the full law's synthesized confidence jump to high.
    const laws2 = {
      ...laws,
      'sfs-2026-101': { sfs: '2026:101', title: 'Lag (2026:101) om Y', ikraft: '2026-07-01' },
    };
    const partiallyFulfilled = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-100',
          designation: 'SFS 2026:100',
          title: 'Lag (2026:100) om X',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-101',
          designation: 'SFS 2026:101',
          title: 'Lag (2026:101) om Y',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'partial',
          note: 'Reglerna gäller bara en del.',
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
    const sfs: SfsInput = {
      laws: laws2,
      byProp: { P1: ['sfs-2026-100', 'sfs-2026-101'] },
      // This run only touches an unrelated document; it never re-judges either law.
      judgements: sfsJudgements([]),
    };
    const r = applyLinksIncremental(
      partiallyFulfilled,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    );
    expect(r).not.toBeNull();
    expect(r!.verdict.value).toBe('partially_fulfilled');
  });

  it('never promotes a partially_fulfilled inquiry to fulfilled from an unconfirmed full directive (hemsida-4np.21.4 review: bug 3)', () => {
    const idocs = new Map([
      ...sdocs,
      ['D1', doc('D1', 'dir', '2023-05-01', '40')],
      ['D2', doc('D2', 'dir', '2024-01-10', '12')],
    ]);
    // partially_fulfilled via D2, a `partial`-relevance directive (judged high originally). D1 is a
    // separate `full`-relevance directive that was only ever medium confidence (unconfirmed).
    const partiallyFulfilledInquiry = promiseSchema.parse({
      ...base,
      type: 'inquiry',
      evidence: [
        {
          kind: 'dir',
          dok_id: 'D1',
          designation: 'Dir. 2025/26:40',
          title: 'T',
          date: '2023-05-01',
          url: 'https://x/D1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'dir',
          dok_id: 'D2',
          designation: 'Dir. 2025/26:12',
          title: 'T',
          date: '2024-01-10',
          url: 'https://x/D2',
          relevance: 'partial',
          note: null,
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
    const r = applyLinksIncremental(
      partiallyFulfilledInquiry,
      // This run only touches an unrelated document; it never re-judges D1 or D2.
      [pair('B1', { stage: 'definitive' })],
      idocs,
      today,
      new Map(),
      undefined,
      new Set(),
      [],
      'low',
    );
    expect(r).not.toBeNull();
    expect(r!.verdict.value).toBe('partially_fulfilled');
  });

  it('never drops a hand-curated skr entry when an unrelated pair touches the promise (real-data sanity check)', () => {
    const skrDocs = new Map([
      ...sdocs,
      [
        'SKR1',
        { ...doc('SKR1', 'prop', '2025-01-10', '77'), text: 'Regeringens skrivelse 2025/26:77' },
      ],
    ]);
    const withSkr = promiseSchema.parse({
      ...base,
      type: 'other_action',
      evidence: [
        {
          kind: 'skr',
          dok_id: 'SKR1',
          designation: 'Skr. 2025/26:77',
          title: 'T',
          date: '2025-01-10',
          url: 'https://x/SKR1',
          relevance: 'partial',
          note: null,
        },
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const r = applyLinksIncremental(
      withSkr,
      // This run touches an unrelated new document (P2); it never re-judges SKR1 or P1.
      [pair('P1'), pair('P2')],
      skrDocs,
      today,
      new Map(),
      undefined,
      new Set(),
      [],
      'low',
    );
    expect(r).not.toBeNull();
    expect(r!.evidence.some((e) => isRiksdagEvidence(e) && e.dok_id === 'SKR1')).toBe(true);
  });

  it('never wipes note, votes or vote_point on an untouched committed entry (round 3 review: bug 1)', () => {
    const committed = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'partial',
          note: 'Bara en del av löftet.',
        },
        {
          kind: 'bet',
          dok_id: 'B1',
          designation: 'Bet. 2025/26:SoU18',
          title: 'T',
          date: '2026-05-01',
          url: 'https://x/B1',
          relevance: 'full',
          note: null,
          votes: { M: 'yes', S: 'no' },
          vote_point: { punkt: '1', rubrik: 'Löftet', votering_id: 'V1' },
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const r = applyLinksIncremental(
      committed,
      // This run touches an unrelated new document; it never re-judges P1 or B1.
      [pair('P2')],
      sdocs,
      today,
      new Map(),
      undefined,
      new Set(),
      [],
      'low',
    )!;
    expect(r).not.toBeNull();
    const p1 = r.evidence.find((e) => isRiksdagEvidence(e) && e.dok_id === 'P1') as any;
    const b1 = r.evidence.find((e) => isRiksdagEvidence(e) && e.dok_id === 'B1') as any;
    expect(p1.note).toBe('Bara en del av löftet.');
    expect(b1.votes).toEqual({ M: 'yes', S: 'no' });
    expect(b1.vote_point).toEqual({ punkt: '1', rubrik: 'Löftet', votering_id: 'V1' });
  });

  it('drops the stale note when a relevance raise makes it contradict the new relevance (round 4 review: bug 1)', () => {
    // Real-data case (val2022-m-nationell-strategi-mot-sjalvmord / HC01SoU7): the committed note
    // says the document only partially covers the promise ("...ryms bara delvis"); this run's own
    // judge now rates the SAME document a full match. Keeping the old note next to the new `full`
    // relevance would read self-contradictory.
    const committed = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'bet',
          dok_id: 'B1',
          designation: 'Bet. 2025/26:SoU18',
          title: 'T',
          date: '2026-05-01',
          url: 'https://x/B1',
          relevance: 'partial',
          note: 'Löftets fokus ryms bara delvis.',
          votes: { M: 'yes', S: 'no' },
        },
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const r = applyLinksIncremental(
      committed,
      // This run re-judges B1 as a full match (a raise from the committed partial).
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      sdocs,
      today,
      new Map(),
      undefined,
      new Set(),
      [],
      'low',
    )!;
    expect(r).not.toBeNull();
    const b1 = r.evidence.find((e) => isRiksdagEvidence(e) && e.dok_id === 'B1') as any;
    expect(b1.relevance).toBe('full');
    expect(b1.note).toBeNull();
    // votes are never recomputed by applyLinks at all, so they still carry over on a raise.
    expect(b1.votes).toEqual({ M: 'yes', S: 'no' });
  });

  it('never promotes a law to fulfilled while leaving a stale "leaves out" note on it (round 4 review: bug 1)', () => {
    // Real-data case (tido-arbetstillstand-krav-sjukforsakring / sfs-2026-295): a committed partial
    // sfs law gets a full/high judgement this run, promoting the verdict to fulfilled; the note must
    // not still describe what the (now fully-covering) law leaves out.
    const committed = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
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
          note: 'Lagen täcker inte sjukförsäkringskravet.',
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const sfs: SfsInput = {
      laws,
      byProp: { P1: ['sfs-2026-100'] },
      judgements: sfsJudgements([
        { id: 'tido-x::sfs-2026-100', label: 'full', confidence: 'high', missing_sv: '' },
      ]),
    };
    const r = applyLinksIncremental(
      committed,
      [pair('P1')],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    )!;
    expect(r).not.toBeNull();
    expect(r.verdict.value).toBe('fulfilled');
    const law = r.evidence.find((e) => isRiksdagEvidence(e) && e.dok_id === 'sfs-2026-100') as any;
    expect(law.relevance).toBe('full');
    expect(law.note).toBeNull();
  });

  it("drops a hand-curated skr entry this run itself proposes a pair for (applyLinks's own isSkrivelse filter still applies) only if actually rejected, otherwise keeps it (round 3 review: bug 2)", () => {
    const skrDocs = new Map([
      ...sdocs,
      [
        'SKR1',
        { ...doc('SKR1', 'prop', '2025-01-10', '77'), text: 'Regeringens skrivelse 2025/26:77' },
      ],
    ]);
    const withSkr = promiseSchema.parse({
      ...base,
      type: 'other_action',
      evidence: [
        {
          kind: 'skr',
          dok_id: 'SKR1',
          designation: 'Skr. 2025/26:77',
          title: 'T',
          date: '2025-01-10',
          url: 'https://x/SKR1',
          relevance: 'partial',
          note: null,
        },
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    // This run's OWN judge (not synthesis) proposes a real pair for SKR1 — applyLinks's own
    // isSkrivelse check still drops it from its result, same as without --incremental. P2 is a
    // genuinely new, unrelated document, so the promise actually changes this run.
    const r = applyLinksIncremental(
      withSkr,
      [pair('P1'), pair('SKR1'), pair('P2')],
      skrDocs,
      today,
      new Map(),
      undefined,
      new Set(),
      [],
      'low',
    );
    expect(r).not.toBeNull();
    expect(r!.evidence.some((e) => isRiksdagEvidence(e) && e.dok_id === 'SKR1')).toBe(true);
  });

  it('is idempotent even when applyLinks itself thinks something changed (round 3 review: bug 3)', () => {
    // A fulfilled promise with two laws; this run's SFS store no longer links sfs-2026-101 to P1
    // (so applyLinks's own internal sameSfs comparison would say the sfs evidence changed), but the
    // reconciled result is byte-identical to what is committed — a rerun must not report a change.
    const laws2 = {
      ...laws,
      'sfs-2026-101': { sfs: '2026:101', title: 'Lag (2026:101) om Y', ikraft: '2026-07-01' },
    };
    const fulfilled = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-100',
          designation: 'SFS 2026:100',
          title: 'Lag (2026:100) om X',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-101',
          designation: 'SFS 2026:101',
          title: 'Lag (2026:101) om Y',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const sfs: SfsInput = {
      laws: laws2,
      byProp: { P1: ['sfs-2026-101'] }, // the store no longer links sfs-2026-100 to P1
      judgements: sfsJudgements([]),
    };
    const rawPairs = [pair('P1'), pair('B1', { stage: 'definitive' })];
    const first = applyLinksIncremental(
      fulfilled,
      rawPairs,
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    );
    expect(first).not.toBeNull();
    // Commit the first result (as the CLI would write it to the promise file), then rerun with the
    // SAME inputs: nothing new this time, so it must report no change.
    const committed = promiseSchema.parse({ ...fulfilled, ...first });
    const second = applyLinksIncremental(
      committed,
      rawPairs,
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    );
    expect(second).toBeNull();
  });

  it('never demotes a fulfilled promise with a non-full committed law (round 2 review: bug 1)', () => {
    // sfs-2026-101 is `partial`-relevance, so it cannot have been the law that earned `fulfilled`
    // (that needs a full-relevance, high-confidence law): sfs-2026-100.
    const laws2 = {
      ...laws,
      'sfs-2026-101': { sfs: '2026:101', title: 'Lag (2026:101) om Y', ikraft: '2026-07-01' },
    };
    const fulfilled = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-100',
          designation: 'SFS 2026:100',
          title: 'Lag (2026:100) om X',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-101',
          designation: 'SFS 2026:101',
          title: 'Lag (2026:101) om Y',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'partial',
          note: 'Reglerna gäller bara en del.',
        },
      ],
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const sfs: SfsInput = {
      laws: laws2,
      byProp: { P1: ['sfs-2026-100', 'sfs-2026-101'] },
      // This run never re-judges either law; it only touches an unrelated document.
      judgements: sfsJudgements([]),
    };
    const r = applyLinksIncremental(
      fulfilled,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    );
    expect(r).not.toBeNull();
    expect(r!.verdict.value).toBe('fulfilled');
  });

  it('carries a committed sfs entry through even when this run no longer links its law (round 2 review: bug 2)', () => {
    // Two full/high laws, both committed. This run's SFS store only links sfs-2026-101 to P1
    // anymore (the register changed, or this run's store slice doesn't cover sfs-2026-100) — not a
    // rejection, not a worse judgement, just absent from `byProp`. Law 101 alone still justifies
    // `fulfilled`, so the verdict value doesn't change, but `sfsOutcome` never visits law 100 at
    // all, and applyLinks rebuilds `sfs` evidence only from the laws it visited: law 100 would
    // otherwise vanish from the evidence.
    const laws2 = {
      ...laws,
      'sfs-2026-101': { sfs: '2026:101', title: 'Lag (2026:101) om Y', ikraft: '2026-07-01' },
    };
    const fulfilled = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2025/26:207',
          title: 'T',
          date: '2026-03-17',
          url: 'https://x/P1',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-100',
          designation: 'SFS 2026:100',
          title: 'Lag (2026:100) om X',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
        {
          kind: 'sfs',
          dok_id: 'sfs-2026-101',
          designation: 'SFS 2026:101',
          title: 'Lag (2026:101) om Y',
          date: '2026-07-01',
          url: 'https://x',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'r',
        date: '2026-10-01',
        history: [],
      },
    });
    const sfs: SfsInput = {
      laws: laws2,
      byProp: { P1: ['sfs-2026-101'] },
      judgements: sfsJudgements([]),
    };
    const r = applyLinksIncremental(
      fulfilled,
      [pair('P1'), pair('B1', { stage: 'definitive' })],
      sdocs,
      today,
      new Map(),
      sfs,
      new Set(),
      [],
      'low',
    );
    expect(r).not.toBeNull();
    expect(r!.verdict.value).toBe('fulfilled');
    expect(r!.evidence.some((e) => isRiksdagEvidence(e) && e.dok_id === 'sfs-2026-100')).toBe(true);
    expect(r!.evidence.some((e) => isRiksdagEvidence(e) && e.dok_id === 'sfs-2026-101')).toBe(true);
  });

  it('leaves a non-ai verdict completely untouched', () => {
    const handSet = promiseSchema.parse({
      ...base,
      evidence: [
        {
          kind: 'prop',
          dok_id: 'OLD',
          designation: 'Prop. 2024/25:207',
          title: 'Hand curated',
          date: '2025-01-01',
          url: 'https://x/OLD',
          relevance: 'partial',
          note: null,
        },
      ],
      verdict: { value: 'in_progress', reasoning: 'Hand review.', date: '2026-01-01' },
    });
    expect(
      applyLinksIncremental(
        handSet,
        [pair('P1')],
        sdocs,
        today,
        new Map(),
        undefined,
        new Set(),
        [],
        'low',
      ),
    ).toBeNull();
  });
});

describe('a deciding betänkande judged contradicts (hemsida-sxt4.8 review)', () => {
  it('stays contradicts instead of being added as support for its proposition', () => {
    const out = applyLinks(
      base,
      [
        pair('P1'),
        pair('B1', {
          label: 'contradicts',
          stage: 'definitive',
          reason: 'The Riksdag rejects the bill.',
        }),
      ],
      docs,
      '2026-11-10',
      new Map([['P1', ['B1']]]),
    )!;
    const b1 = out.evidence.find((e) => isRiksdagEvidence(e) && e.dok_id === 'B1');
    expect(b1 && isRiksdagEvidence(b1) && b1.relevance).toBe('contradicts');
    expect(out.verdict.value).toBe('in_progress');
  });
});

describe('laws decided after the term (hemsida-vi01)', () => {
  it('reads the riksmöte of the decision', () => {
    expect(decidedAfterTerm({ rskr: ['2021/22:400'] }, '2018-2022')).toBe(false);
    expect(decidedAfterTerm({ rskr: ['2022/23:36'] }, '2018-2022')).toBe(true);
    expect(decidedAfterTerm({ rskr: ['2022/23:36'] }, '2022-2026')).toBe(false);
    expect(decidedAfterTerm({ rskr: ['2026/27:3'] }, '2022-2026')).toBe(true);
    // A vilande constitutional amendment is decided by the second Riksdag.
    expect(decidedAfterTerm({ rskr: ['2021/22:222', '2022/23:11'] }, '2018-2022')).toBe(true);
    // Without an rskr the betänkande decides; with neither the law is not treated as late.
    expect(decidedAfterTerm({ rskr: [], bets: ['2022/23:CU2'] }, '2018-2022')).toBe(true);
    expect(decidedAfterTerm({}, '2018-2022')).toBe(false);
  });

  const inTerm = {
    sfs: '2026:100',
    title: 'Lag (2026:100) om X',
    ikraft: '2026-07-01',
    rskr: ['2025/26:1'],
  };
  const late = { ...inTerm, sfs: '2027:5', ikraft: '2027-01-01', rskr: ['2026/27:1'] };
  const laws = { 'sfs-2026-100': inTerm, 'sfs-2027-5': late };
  const sfsFor = (keys: string[], lateLabel: SfsLabel = 'full'): SfsInput => ({
    laws,
    byProp: { P1: keys },
    judgements: sfsJudgements(
      keys.map((key) => ({
        id: `tido-x::${key}`,
        label: key === 'sfs-2027-5' ? lateLabel : 'partial',
        confidence: 'high' as const,
        missing_sv: 'En del saknas.',
      })),
    ),
  });
  const run = (sfs: SfsInput, promise: typeof base = base) =>
    applyLinks(promise, [pair('P1')], docs, '2026-12-01', new Map(), sfs)!;

  it('ignores a late law, both as evidence and for the verdict', () => {
    const only = run(sfsFor(['sfs-2027-5']));
    expect(only.verdict.value).toBe('in_progress');
    expect(only.evidence.map((e) => e.kind)).toEqual(['prop']);
    const mixed = run(sfsFor(['sfs-2026-100', 'sfs-2027-5']));
    expect(mixed.verdict.value).toBe('partially_fulfilled');
    expect(mixed.evidence.filter((e) => e.kind === 'sfs')).toHaveLength(1);
  });

  it('drops an sfs entry an earlier run wrote', () => {
    const before = run({
      ...sfsFor(['sfs-2027-5']),
      laws: { 'sfs-2027-5': { ...late, rskr: inTerm.rskr } },
    });
    expect(before.evidence.some((e) => e.kind === 'sfs')).toBe(true);
    const promise = promiseSchema.parse({ ...base, ...before });
    const after = run(sfsFor(['sfs-2027-5']), promise);
    expect(after.verdict.value).toBe('in_progress');
    expect(after.evidence.some((e) => e.kind === 'sfs')).toBe(false);
  });

  it.each([[[]], [[pair('P1')]]])(
    'drops a committed late sfs entry in applyLinksIncremental (pairs: %j)',
    (pairs) => {
      const keys = ['sfs-2026-100', 'sfs-2027-5'];
      const before = run({
        ...sfsFor(keys),
        laws: { ...laws, 'sfs-2027-5': { ...late, rskr: inTerm.rskr } },
      });
      const promise = promiseSchema.parse({ ...base, ...before });
      const after = applyLinksIncremental(
        promise,
        pairs,
        docs,
        '2026-12-02',
        new Map(),
        sfsFor(keys),
      )!;
      expect(after.evidence.map((e) => (e as { dok_id: string }).dok_id).sort()).toEqual([
        'P1',
        'sfs-2026-100',
      ]);
      promiseSchema.parse({ ...base, ...after });
    },
  );
});

describe('relevance overrides (hemsida-1ftr)', () => {
  const over = (
    dok_id: string,
    relevance: 'full' | 'partial' | 'contradicts',
    note: string | null = 'Anteckning',
  ) => ({ [`tido-x::${dok_id}`]: { relevance, note, reason: 'r' } });
  const run = (
    pairs: JudgedPair[],
    overrides: ReturnType<typeof over>,
    decidedBy?: Map<string, string[]>,
  ) =>
    applyLinks(
      base,
      pairs,
      docs,
      '2026-12-01',
      decidedBy,
      undefined,
      new Set(),
      [],
      undefined,
      overrides,
    )!;
  const entries = (r: { evidence: unknown[] }) =>
    (r.evidence as { dok_id: string; relevance: string; note: string | null }[]).map((e) => [
      e.dok_id,
      e.relevance,
      e.note,
    ]);

  it('sets relevance and note over the judge, on a rerun too', () => {
    const first = run([pair('S1')], over('S1', 'partial'));
    expect(entries(first)).toEqual([['S1', 'partial', 'Anteckning']]);
    const rerun = applyLinks(
      promiseSchema.parse({ ...base, ...first }),
      [pair('S1'), pair('P1')],
      docs,
      '2026-12-02',
      undefined,
      undefined,
      new Set(),
      [],
      undefined,
      over('S1', 'partial'),
    )!;
    expect(entries(rerun)).toContainEqual(['S1', 'partial', 'Anteckning']);
  });

  it('keeps a document the judge turned down', () => {
    const r = run(
      [pair('S1', { label: 'no_match', proposed: false, stage: 'background' })],
      over('S1', 'partial'),
    );
    expect(entries(r)).toEqual([['S1', 'partial', 'Anteckning']]);
  });

  it('keeps a hand-set contradicts that the off-topic filter would drop', () => {
    const r = run(
      [pair('S1', { label: 'contradicts', reason: 'unrelated' })],
      over('S1', 'contradicts'),
    );
    expect(entries(r)).toEqual([['S1', 'contradicts', 'Anteckning']]);
    expect(r.verdict.value).toBe('unassessed');
  });

  it('never adds a document without a pair', () => {
    expect(entries(run([pair('P1')], over('S1', 'partial')))).toEqual([['P1', 'full', null]]);
  });

  it('gives an inherited deciding betänkande its own override, not the proposition note', () => {
    const decidedBy = new Map([['P1', ['B1']]]);
    expect(entries(run([pair('P1')], over('P1', 'partial'), decidedBy))).toEqual([
      ['P1', 'partial', 'Anteckning'],
      ['B1', 'partial', null],
    ]);
    expect(entries(run([pair('P1')], over('B1', 'contradicts'), decidedBy))).toEqual([
      ['P1', 'full', null],
      ['B1', 'contradicts', 'Anteckning'],
    ]);
  });

  it('stops --incremental from raising a hand-lowered relevance', () => {
    const lowered = run([pair('S1')], over('S1', 'partial'));
    const after = applyLinksIncremental(
      promiseSchema.parse({ ...base, ...lowered }),
      [pair('S1')],
      docs,
      '2026-12-02',
      undefined,
      undefined,
      new Set(),
      [],
      'medium',
      undefined,
      { relevanceOverrides: over('S1', 'partial') },
    );
    expect(after).toBeNull();
  });
});

describe('orphanedBetCandidates (hemsida-jd6)', () => {
  const decidedBy = new Map([['P1', ['B1']]]);
  const promise = promiseSchema.parse({
    ...base,
    ...applyLinks(base, [pair('P1')], docs, '2026-09-20', decidedBy)!,
  });
  const after = applyLinks(promise, [pair('P1', { label: 'no_match' })], docs, '2026-09-21')!;
  const find = (over: Partial<Parameters<typeof orphanedBetCandidates>[2]> = {}) =>
    orphanedBetCandidates(promise, after.evidence, {
      docs,
      decidedBy,
      runs: [[pair('P1', { label: 'no_match' })]],
      ...over,
    });

  it('lists a deciding betänkande whose proposition is dropped, without removing it', () => {
    expect(after.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id)).toEqual(['B1']);
    expect(find()).toEqual([{ bet: 'B1', prop: 'P1' }]);
  });

  it('neither removes nor lists a betänkande accepted by an earlier run', () => {
    const runs = [[pair('P1'), pair('B1')], [pair('P1', { label: 'no_match' })]];
    const out = applyLinks(promise, mergeRunPairs(runs).get('tido-x')!, docs, '2026-09-21')!;
    expect(out.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id)).toEqual(['B1']);
    expect(find({ runs })).toEqual([]);
  });

  it('lists nothing while a decided proposition stays or the bill has many betänkanden', () => {
    expect(
      orphanedBetCandidates(promise, promise.evidence, {
        docs,
        decidedBy,
        runs: [],
      }),
    ).toEqual([]);
    expect(find({ decidedBy: new Map([['P1', ['B1', 'x', 'y', 'z', 'w']]]) })).toEqual([]);
  });

  it('lists the betänkande of a rejected proposition on a later run', () => {
    const later = promiseSchema.parse({ ...promise, ...after });
    expect(
      orphanedBetCandidates(later, later.evidence, {
        docs,
        decidedBy,
        runs: [],
        rejected: new Set(['P1']),
      }),
    ).toEqual([{ bet: 'B1', prop: 'P1' }]);
  });
});

describe('hand-added skr/mot evidence (hemsida-p28f)', () => {
  const skrDocs = new Map([
    ...docs,
    [
      'SKR1',
      { ...doc('SKR1', 'prop', '2025-01-10', '77'), text: 'Regeringens skrivelse 2024/25:77' },
    ],
    ['M1', doc('M1', 'mot', '2025-10-01', '100')],
  ]);
  const skrEntry = {
    kind: 'skr',
    dok_id: 'SKR1',
    designation: 'Skr. 2024/25:77',
    title: 'T',
    date: '2025-01-10',
    url: 'https://x/SKR1',
    relevance: 'partial',
    note: 'Handskriven anteckning.',
  };
  const motEntry = {
    kind: 'mot',
    dok_id: 'M1',
    designation: 'Mot. 2025/26:100',
    title: 'T',
    date: '2025-10-01',
    url: 'https://x/M1',
    relevance: 'partial',
    note: null,
  };
  const propEntry = {
    kind: 'prop',
    dok_id: 'P1',
    designation: 'Prop. 2025/26:207',
    title: 'T',
    date: '2026-03-17',
    url: 'https://x/P1',
    relevance: 'partial',
    note: null,
  };
  const inProgress = promiseSchema.parse({
    ...base,
    type: 'other_action',
    evidence: [skrEntry, motEntry, propEntry],
    verdict: {
      value: 'in_progress',
      assessedBy: 'ai',
      reasoning: 'r',
      date: '2026-11-25',
      history: [],
    },
  });
  const hand = (r: { evidence: unknown[] } | null) =>
    r!.evidence.filter(
      (e) =>
        isRiksdagEvidence(e as never) && ['SKR1', 'M1'].includes((e as { dok_id: string }).dok_id),
    );

  it('keeps skr and mot entries on an AI rerun that judges their documents', () => {
    // The run proposes pairs for the skrivelse and the motion themselves, and a new SOU.
    const r = applyLinks(
      inProgress,
      [pair('SKR1'), pair('M1'), pair('P1', { label: 'partial' }), pair('S2')],
      skrDocs,
      '2026-12-25',
    );
    expect(r).not.toBeNull();
    expect(hand(r)).toEqual([skrEntry, motEntry]);
    expect(r!.evidence.some((e) => isRiksdagEvidence(e) && e.dok_id === 'S2')).toBe(true);
  });

  it('keeps them when the run drops every other judged document too', () => {
    const r = applyLinks(
      inProgress,
      [pair('SKR1'), pair('M1'), pair('P1', { label: 'no_match', proposed: false })],
      skrDocs,
      '2026-12-25',
    );
    expect(r!.verdict.value).toBe('unassessed');
    expect(hand(r)).toEqual([skrEntry, motEntry]);
  });

  it('still drops a skr entry on the rejection list', () => {
    const r = applyLinks(
      inProgress,
      [pair('SKR1'), pair('S2')],
      skrDocs,
      '2026-12-25',
      new Map(),
      undefined,
      new Set(['SKR1']),
    );
    expect(r!.evidence.some((e) => isRiksdagEvidence(e) && e.dok_id === 'SKR1')).toBe(false);
  });
});

describe('mergeUnderKeptVerdict (downgrade guard, hemsida-jbi5 / hemsida-7fln)', () => {
  const committed = (() => {
    const r = applyLinks(base, [pair('P1'), pair('S1')], docs, '2026-11-10')!;
    return { ...base, ...r } as typeof base;
  })();
  const ids = (ev: readonly unknown[]) =>
    ev.filter((e) => isRiksdagEvidence(e as never)).map((e) => (e as { dok_id: string }).dok_id);

  it('adds only new documents and keeps the committed verdict and entries', () => {
    const run = applyLinks(base, [pair('S2')], docs, '2026-11-20')!;
    const m = mergeUnderKeptVerdict(committed, run, new Set())!;
    expect(m.added).toEqual(['S2']);
    expect(m.removed).toEqual([]);
    expect(ids(m.applied.evidence)).toEqual(['S1', 'P1', 'S2']);
    expect(m.applied.verdict).toBe(committed.verdict);
  });

  it('is null when nothing is new and nothing is rejected', () => {
    expect(mergeUnderKeptVerdict(committed, committed, new Set())).toBeNull();
  });

  it('drops a committed entry that is now on the rejection list', () => {
    const m = mergeUnderKeptVerdict(committed, committed, new Set(['S1']))!;
    expect(m.removed).toEqual(['S1']);
    expect(ids(m.applied.evidence)).toEqual(['P1']);
  });

  it('never adds a rejected document', () => {
    const run = applyLinks(base, [pair('S2')], docs, '2026-11-20')!;
    expect(mergeUnderKeptVerdict(committed, run, new Set(['S2']))).toBeNull();
  });
});

describe('applyLinksIneligibility (shared with explainApplyLinksNoChange, hemsida-e318)', () => {
  it('agrees with applyLinks returning null on every guard', () => {
    const ai = (value: string, over: object = {}) =>
      ({
        ...base,
        ...over,
        verdict: { ...base.verdict, value, assessedBy: 'ai', reasoning: 'x' },
      }) as unknown as typeof base;
    const cases: [typeof base, string | null][] = [
      [{ ...base, type: 'budget' } as typeof base, 'unmanaged_type'],
      [ai('expired'), 'expired'],
      [ai('abandoned'), 'unreproducible_verdict'],
      [
        { ...base, verdict: { ...base.verdict, value: 'in_progress' } } as typeof base,
        'not_ai_assessed',
      ],
      [ai('fulfilled'), 'unreproducible_verdict'],
      [
        ai('in_progress', {
          type: 'inquiry',
          evidence: [
            {
              kind: 'mot',
              dok_id: 'HA022112',
              designation: 'Mot. 2022/23:2112',
              title: 'Motion',
              date: '2022-11-24',
              url: 'https://data.riksdagen.se/dokument/HA022112',
              relevance: 'full',
              note: null,
            },
          ],
        }),
        'unreproducible_verdict',
      ],
      [base, null],
    ];
    for (const [p, reason] of cases) {
      expect(applyLinksIneligibility(p, undefined, new Set())).toBe(reason);
      expect(explainApplyLinksNoChange(p)).toBe(reason ?? 'no_actual_change');
      if (reason) expect(applyLinks(p, [pair('P1')], docs, '2026-11-10')).toBeNull();
    }
    const curated = { ...base, ...applyLinks(base, [pair('P1')], docs, '2026-11-10')! };
    const handSet = { ...curated, verdict: { ...base.verdict } } as typeof base;
    expect(applyLinksIneligibility(handSet, undefined, new Set())).toBe(
      'curated_planning_evidence',
    );
    expect(applyLinks(handSet, [pair('S1')], docs, '2026-11-10')).toBeNull();
    // A rejected planning document does not count as curation.
    expect(applyLinksIneligibility(handSet, undefined, new Set(['P1']))).toBeNull();
  });
});

describe('applySfsPropCaps', () => {
  const judged = (label: SfsLabel, missing_sv = '') =>
    ({ label, confidence: 'high', missing_sv }) as const;
  const byProp = { P1: ['sfs-2027-1', 'sfs-2027-2'], P2: ['sfs-2027-3'] };
  const caps = { 'p::P1': { max: 'partial', reason: 'r', missing_sv: 'Bara en del.' } } as const;

  it('lowers a law of the capped proposition to the cap and gives it the cap note', () => {
    const out = applySfsPropCaps(
      new Map([
        ['p::sfs-2027-1', judged('full')],
        ['p::sfs-2027-2', judged('weaker', 'Svagare.')],
        ['p::sfs-2027-3', judged('full')],
        ['q::sfs-2027-1', judged('full')],
      ]),
      byProp,
      caps,
    );
    expect(out.get('p::sfs-2027-1')).toEqual(judged('partial', 'Bara en del.'));
    // At or below the cap, another proposition's law and another promise are untouched.
    expect(out.get('p::sfs-2027-2')).toEqual(judged('weaker', 'Svagare.'));
    expect(out.get('p::sfs-2027-3')).toEqual(judged('full'));
    expect(out.get('q::sfs-2027-1')).toEqual(judged('full'));
  });

  it('keeps the confidence, adds no judgement and lets a pair override win', () => {
    const out = applySfsPropCaps(
      new Map([
        ['p::sfs-2027-1', { label: 'full', confidence: 'medium', missing_sv: '' } as const],
      ]),
      byProp,
      caps,
    );
    expect(out.get('p::sfs-2027-1')?.confidence).toBe('medium');
    expect(out.has('p::sfs-2027-2')).toBe(false);
    const kept = applySfsPropCaps(
      new Map([['p::sfs-2027-1', judged('full')]]),
      byProp,
      caps,
      new Set(['p::sfs-2027-1']),
    );
    expect(kept.get('p::sfs-2027-1')?.label).toBe('full');
  });

  it('caps a full law so the promise is not fulfilled', () => {
    const docs = new Map<string, StoreDocument>([
      [
        'P1',
        {
          dok_id: 'P1',
          doktyp: 'prop',
          rm: '2026/27',
          beteckning: '34',
          datum: '2026-12-21',
          titel: 'Prop',
          url: 'u',
        },
      ],
    ]);
    const pairP1: JudgedPair = {
      promise_id: 'tido-x',
      document_id: 'P1',
      label: 'match',
      confidence: 'high',
      stage: 'definitive',
      proposed: true,
    };
    const run = (judgements: SfsInput['judgements']) =>
      applyLinks(base, [pairP1], docs, '2027-03-01', new Map(), {
        laws: { 'sfs-2027-1': { sfs: '2027:1', title: 'Lag', ikraft: '2027-02-01' } },
        byProp: { P1: ['sfs-2027-1'] },
        judgements,
      });
    const judgements = new Map([['tido-x::sfs-2027-1', judged('full')]]);
    expect(run(judgements)?.verdict.value).toBe('fulfilled');
    const capped = run(
      applySfsPropCaps(
        judgements,
        { P1: ['sfs-2027-1'] },
        {
          'tido-x::P1': { max: 'partial', reason: 'r', missing_sv: 'Bara en del.' },
        },
      ),
    );
    expect(capped?.verdict.value).toBe('partially_fulfilled');
    expect(capped?.evidence.find((e) => e.kind === 'sfs')).toMatchObject({
      relevance: 'partial',
      note: 'Bara en del.',
    });
  });
});

describe('tools/sfs-prop-caps.json', () => {
  it('parses and names existing promises', () => {
    const root = new URL('../../', import.meta.url);
    const caps = sfsPropCapsSchema.parse(
      JSON.parse(readFileSync(new URL('tools/sfs-prop-caps.json', root), 'utf8')),
    );
    const terms = readdirSync(new URL('src/data/', root)).filter((d) => /^\d{4}-\d{4}$/.test(d));
    for (const key of Object.keys(caps)) {
      const id = key.split('::')[0];
      expect(
        terms.some((t) => existsSync(new URL(`src/data/${t}/promises/${id}.json`, root))),
        key,
      ).toBe(true);
    }
  });
});

describe('a no_evidence verdict (hemsida-z90k)', () => {
  const kept = (evidenceIds: string[]) =>
    promiseSchema.parse({
      ...base,
      keywords: ['elskatt'],
      verdict: {
        value: 'no_evidence',
        assessedBy: 'ai',
        reasoning: 'Förslaget ändrar inte nivån. Sökning på elskatt, 2026-12-26.',
        date: '2026-12-26',
        history: [],
      },
      evidence: evidenceIds.map((id) => evidenceFor(pair(id, { label: 'partial' }), docs.get(id)!)),
    });

  it('is not turned back into in_progress by the documents it already has', () => {
    const promise = kept(['P1']);
    expect(applyLinks(promise, [pair('P1', { label: 'partial' })], docs, '2027-01-10')).toBeNull();
    expect(applyLinksIncremental(promise, [], docs, '2027-01-10')).toBeNull();
  });

  it('does not fall back to unassessed when nothing is judged', () => {
    expect(applyLinks(kept([]), [], docs, '2027-01-10')).toBeNull();
  });

  it('keeps the verdict while merging a deciding betänkande', () => {
    const r = applyLinks(
      kept(['P1']),
      [pair('P1', { label: 'partial' })],
      docs,
      '2027-02-10',
      new Map([['P1', ['B1']]]),
    )!;
    expect(r.verdict.value).toBe('no_evidence');
    expect(r.evidence.map((e) => (e as { dok_id: string }).dok_id).sort()).toEqual(['B1', 'P1']);
  });

  it('is recomputed once a new supporting planning document arrives', () => {
    const r = applyLinks(
      kept(['P1']),
      [pair('P1', { label: 'partial' }), pair('S2')],
      docs,
      '2027-01-10',
    )!;
    expect(r.verdict.value).toBe('in_progress');
    expect(r.verdict.history.at(-1)?.value).toBe('no_evidence');
  });

  it('is recomputed once a law of a linked proposition is judged to deliver something', () => {
    const sfs: SfsInput = {
      laws: {
        'sfs-2026-100': { sfs: '2026:100', title: 'Lag (2026:100) om X', ikraft: '2026-07-01' },
      },
      byProp: { P1: ['sfs-2026-100'] },
      judgements: sfsJudgements([
        { id: 'tido-x::sfs-2026-100', label: 'partial', confidence: 'high', missing_sv: 'Del.' },
      ]),
    };
    const r = applyLinks(
      kept(['P1']),
      [pair('P1', { label: 'partial' })],
      docs,
      '2027-01-10',
      new Map(),
      sfs,
    )!;
    expect(r.verdict.value).toBe('partially_fulfilled');
    expect(r.verdict.history.at(-1)?.value).toBe('no_evidence');
  });
});

describe('documents that do not qualify give no_evidence in a running term (hemsida-chul)', () => {
  const running = promiseSchema.parse({
    ...base,
    id: 'val2026-x',
    term: '2026-2030',
    verdict: { value: 'unassessed', reasoning: '', date: '2026-11-25' },
  });
  const p = (id: string, over: Partial<JudgedPair> = {}) =>
    pair(id, { promise_id: 'val2026-x', label: 'partial', ...over });
  const termDocs = new Map([
    ...docs,
    ['B7', { ...doc('B7', 'bet', '2026-12-10', 'SoU1'), rm: '2026/27' }],
    ['B8', { ...doc('B8', 'bet', '2026-12-12', 'SoU3'), rm: '2026/27' }],
    ['S7', { ...doc('S7', 'sou', '2026-12-01', '60'), rm: '2026/27' }],
    ['P7', { ...doc('P7', 'prop', '2026-12-05', '30'), rm: '2026/27' }],
  ]);
  const run = (promise: typeof running, pairs: JudgedPair[], today = '2026-12-26') =>
    applyLinks(promise, pairs, termDocs, today);
  const parsed = (promise: typeof running, r: NonNullable<ReturnType<typeof run>>) =>
    promiseSchema.parse({ ...promise, ...r });

  it('sets no_evidence with a reasoning that names the betänkande and says why it is not enough', () => {
    const r = run(running, [p('B7', { stage: 'definitive' })])!;
    expect(r.verdict.value).toBe('no_evidence');
    expect(r.verdict.assessedBy).toBe('ai');
    expect(r.verdict.reasoning).toMatch(
      /^Bet\. 2026\/27:SoU1 \(Titel B7\) räcker inte för att visa att arbetet med löftet har kommit i gång\. Ett betänkande /,
    );
    expect(r.verdict.history.map((h) => h.value)).toEqual(['unassessed']);
    // The schema accepts it: it cites its own document instead of recording a search.
    expect(() => parsed(running, r)).not.toThrow();
  });

  it('gives an outcome promise the outcome reason, even for a planning document', () => {
    const outcome = promiseSchema.parse({ ...running, type: 'outcome' });
    const r = run(outcome, [p('S7')])!;
    expect(r.verdict.value).toBe('no_evidence');
    expect(r.verdict.reasoning).toContain('räcker inte för att visa att löftet uppfylls');
    expect(r.verdict.reasoning).toContain(
      'Löftet gäller ett resultat. Om det uppfylls avgör statistiken, inte riksdagens dokument ensamma.',
    );
    expect(() => parsed(outcome, r)).not.toThrow();
  });

  it('names a budget chapter once and joins several documents against the promise', () => {
    type Docs = Parameters<typeof noEvidenceReasoning>[1];
    const text = (items: object[]) => noEvidenceReasoning('legislative', items as unknown as Docs);
    const chapter = {
      kind: 'prop',
      designation: 'Prop. 2026/27:1',
      title: 'Budgetpropositionen för 2027 - Utgiftsområde 21 Energi',
      relevance: 'partial',
    };
    const against = (designation: string) => ({
      kind: 'bet',
      designation,
      title: 'T',
      relevance: 'contradicts',
    });
    expect(text([chapter])).toMatch(/^Prop\. 2026\/27:1 \(Budgetpropositionen /);
    expect(text([against('Bet. A'), against('Bet. B'), against('Bet. C')])).toContain(
      'Bet. A, Bet. B och Bet. C går emot löftet',
    );
    expect(text([{ ...against('SFS 2026:1'), kind: 'sfs' }])).toMatch(/^SFS 2026:1 \(T\) räcker/);
  });

  it('says a document that works against the promise does not count', () => {
    const r = run(running, [p('B7', { label: 'contradicts', handSet: { note: null } })])!;
    expect(r.verdict.value).toBe('no_evidence');
    expect(r.verdict.reasoning).toContain('går emot löftet');
  });

  it('keeps a promise without documents, and one of an ended term, unassessed', () => {
    expect(run(running, [])).toBeNull();
    const ended = promiseSchema.parse({ ...base, verdict: running.verdict });
    const r = applyLinks(ended, [pair('B1', { stage: 'definitive' })], docs, '2026-12-26')!;
    expect(r.verdict.value).toBe('unassessed');
  });

  it('is stable on a rerun and rewrites its own text when the evidence grows', () => {
    const first = parsed(running, run(running, [p('B7', { stage: 'definitive' })])!);
    expect(run(first, [p('B7', { stage: 'definitive' })])).toBeNull();
    const grown = run(first, [p('B7', { stage: 'definitive' }), p('B8', { stage: 'definitive' })])!;
    expect(grown.verdict.value).toBe('no_evidence');
    expect(grown.verdict.reasoning).toMatch(
      /^Dokumenten Bet\. 2026\/27:SoU1 \(Titel B7\) och Bet\. 2026\/27:SoU3 \(Titel B8\) räcker inte/,
    );
    expect(grown.verdict.history.map((h) => h.value)).toEqual(['unassessed']);
  });

  it('keeps a hand-written no_evidence reasoning when only the evidence grows', () => {
    const first = parsed(running, run(running, [p('B7', { stage: 'definitive' })])!);
    const hand = promiseSchema.parse({
      ...first,
      verdict: { ...first.verdict, reasoning: 'Bet. 2026/27:SoU1 höjer bara anslaget med index.' },
    });
    const r = run(hand, [p('B7', { stage: 'definitive' }), p('B8', { stage: 'definitive' })])!;
    expect(r.verdict.reasoning).toBe('Bet. 2026/27:SoU1 höjer bara anslaget med index.');
    expect(r.evidence).toHaveLength(2);
  });

  it('sends a hand-written outcome no_evidence text to history when the template replaces it', () => {
    const outcome = promiseSchema.parse({ ...running, type: 'outcome' });
    const first = parsed(outcome, run(outcome, [p('B7', { stage: 'definitive' })])!);
    const text = 'Bet. 2026/27:SoU1 fortsätter bara anslaget.';
    const hand = promiseSchema.parse({ ...first, verdict: { ...first.verdict, reasoning: text } });
    const r = run(hand, [p('B7', { stage: 'definitive' }), p('S7')])!;
    expect(r.verdict.value).toBe('no_evidence');
    expect(r.verdict.reasoning).not.toBe(text);
    expect(r.verdict.history.at(-1)).toMatchObject({ value: 'no_evidence', reasoning: text });
    // Its own template text is replaced without a history entry.
    const again = run(parsed(hand, r), [
      p('B7', { stage: 'definitive' }),
      p('S7'),
      p('B8', { stage: 'definitive' }),
    ])!;
    expect(again.verdict.history).toEqual(r.verdict.history);
  });

  it('does not keep a hand-written no_evidence text whose cited documents were all rejected', () => {
    const first = parsed(running, run(running, [p('B7', { stage: 'definitive' })])!);
    const text = 'Bet. 2026/27:SoU1 höjer bara anslaget med index.';
    const hand = promiseSchema.parse({ ...first, verdict: { ...first.verdict, reasoning: text } });
    const r = applyLinks(hand, [], termDocs, '2026-12-26', new Map(), undefined, new Set(['B7']))!;
    expect(r.verdict.value).toBe('unassessed');
    expect(r.verdict.history.at(-1)).toMatchObject({ value: 'no_evidence', reasoning: text });
  });

  it('leaves a promise held for an owner decision alone', () => {
    const [id] = [...HELD_PROMISES.keys()];
    const held = promiseSchema.parse({ ...running, id: id! });
    expect(run(held, [p('B7', { stage: 'definitive', promise_id: id! })])).toBeNull();
    expect(applyLinksIneligibility(held, undefined, new Set())).toBe('held_for_decision');
  });

  it('moves to in_progress once a proposition arrives', () => {
    const first = parsed(running, run(running, [p('B7', { stage: 'definitive' })])!);
    const r = run(first, [p('B7', { stage: 'definitive' }), p('P7')])!;
    expect(r.verdict.value).toBe('in_progress');
    expect(r.verdict.history.map((h) => h.value)).toEqual(['unassessed', 'no_evidence']);
  });

  it('turns an AI in_progress whose planning document is dropped into no_evidence', () => {
    const inProgress = parsed(running, run(running, [p('B7', { stage: 'definitive' }), p('P7')])!);
    expect(inProgress.verdict.value).toBe('in_progress');
    const r = run(inProgress, [
      p('B7', { stage: 'definitive' }),
      p('P7', { label: 'no_match', proposed: false }),
    ])!;
    expect(r.verdict.value).toBe('no_evidence');
    expect(r.verdict.history.map((h) => h.value)).toEqual(['unassessed', 'in_progress']);
  });
});

describe('keptReasoningRemovals (hemsida-7tbl)', () => {
  const entry = (dok_id: string, designation: string) => ({
    ...evidenceFor(pair('P1'), docs.get('P1')!),
    dok_id,
    designation,
  });
  const record = (reasoning: string, evidence: PromiseRecord['evidence']) => ({
    evidence,
    verdict: { ...base.verdict, reasoning },
  });
  const short = entry('X23', 'Prop. 2025/26:23');
  const long = entry('X235', 'Prop. 2025/26:235');
  const text = 'Se prop. 2025/26:235.';

  it('lists every removed document and which of them the kept text names', () => {
    expect(keptReasoningRemovals(record(text, [short, long]), record(text, []))).toEqual({
      removed: ['Prop. 2025/26:23', 'Prop. 2025/26:235'],
      named: ['Prop. 2025/26:235'],
    });
  });

  it('reports a removal the text describes without naming it', () => {
    expect(
      keptReasoningRemovals(record('Lagen gäller.', [short]), record('Lagen gäller.', [])),
    ).toEqual({ removed: ['Prop. 2025/26:23'], named: [] });
  });

  it('is null for a rewritten or empty text, and when nothing is removed', () => {
    expect(keptReasoningRemovals(record(text, [long]), record('Ny text.', []))).toBeNull();
    expect(keptReasoningRemovals(record('', [long]), record('', []))).toBeNull();
    expect(keptReasoningRemovals(record(text, [long]), record(text, [long, short]))).toBeNull();
  });
});

describe('hand-added sfs evidence (hemsida-qlbn)', () => {
  const lawEntry = (dok_id: string, designation: string, relevance: 'full' | 'partial') => ({
    kind: 'sfs' as const,
    dok_id,
    designation,
    title: 'Lag',
    date: '2025-07-01',
    url: 'https://svenskforfattningssamling.se/doc/x.html',
    relevance,
    note: relevance === 'full' ? null : 'Skriven för hand.',
  });
  // SFS 2024:238: a committee initiative, so no proposition and not in the store.
  const initiative = lawEntry('sfs-2024-238', 'SFS 2024:238', 'partial');
  // SFS 2026:1259: in the store, but under a proposition the promise does not cite.
  const otherProp = lawEntry('sfs-2026-1259', 'SFS 2026:1259', 'full');
  const committed = (value: 'partially_fulfilled' | 'in_progress') =>
    promiseSchema.parse({
      ...base,
      verdict: { ...base.verdict, value, assessedBy: 'ai', reasoning: 'Lagen gäller.' },
      // in_progress needs a planning document besides the laws.
      evidence:
        value === 'in_progress'
          ? [evidenceFor(pair('S1'), docs.get('S1')!), initiative, otherProp]
          : [initiative, otherProp],
    });
  const sfs: SfsInput = {
    laws: {
      'sfs-2026-1259': { sfs: '2026:1259', title: 'Lag', ikraft: '2026-09-01' },
    },
    byProp: { HD03235: ['sfs-2026-1259'] },
    judgements: sfsJudgements([], {
      [`${base.id}::sfs-2024-238`]: { label: 'partial', reason: 'hand-added' },
      [`${base.id}::sfs-2026-1259`]: { label: 'full', reason: 'hand-added' },
    }),
  };
  const run = (promise: PromiseRecord, pairs: JudgedPair[], input = sfs, rejected?: Set<string>) =>
    applyLinks(promise, pairs, docs, '2026-12-27', new Map(), input, rejected);
  const ids = (evidence: PromiseRecord['evidence']) =>
    evidence.filter(isRiksdagEvidence).map((e) => e.dok_id);

  it('keeps the entries and the verdict when the run links only other documents', () => {
    const out = run(committed('partially_fulfilled'), [pair('B1')])!;
    expect(out.verdict).toEqual(committed('partially_fulfilled').verdict);
    expect(out.evidence).toEqual(expect.arrayContaining([initiative, otherProp]));
    expect(ids(out.evidence)).toContain('B1');
  });

  it('keeps the entries when a new proposition raises nothing, without rewriting them', () => {
    const out = run(committed('in_progress'), [pair('P1')])!;
    expect(out.verdict.value).toBe('in_progress');
    expect(out.evidence).toEqual(expect.arrayContaining([initiative, otherProp]));
  });

  it('returns null when nothing changes', () => {
    expect(run(committed('partially_fulfilled'), [])).toBeNull();
  });

  it('drops an entry whose law is rejected or judged none', () => {
    const none = {
      ...sfs,
      judgements: sfsJudgements([], {
        [`${base.id}::sfs-2024-238`]: { label: 'none', reason: 'read' },
      }),
    };
    const rejected = new Set(['sfs-2026-1259']);
    const out = run(committed('partially_fulfilled'), [pair('P1')], none, rejected)!;
    expect(ids(out.evidence)).toEqual(['P1']);
    expect(out.verdict.value).toBe('in_progress');
  });

  it('does not keep a verdict the new evidence no longer backs', () => {
    const rejected = new Set(['S1', 'sfs-2026-1259']);
    const out = run(committed('in_progress'), [], sfs, rejected)!;
    expect(ids(out.evidence)).toEqual(['sfs-2024-238']);
    expect(out.verdict.value).not.toBe('in_progress');
    expect(
      promiseSchema.safeParse({ ...committed('in_progress'), ...out }).error?.issues,
    ).toBeUndefined();
  });

  it('drops an entry whose law was decided after the term', () => {
    const late: SfsInput = {
      ...sfs,
      laws: {
        'sfs-2026-1259': {
          sfs: '2026:1259',
          title: 'Lag',
          ikraft: '2027-01-01',
          rskr: ['2026/27:1'],
        },
      },
    };
    const out = run(committed('partially_fulfilled'), [pair('P1')], late)!;
    expect(ids(out.evidence)).not.toContain('sfs-2026-1259');
    expect(ids(out.evidence)).toContain('sfs-2024-238');
  });

  it('leaves a law reached through a proposition the run drops to the judgements', () => {
    const reached: SfsInput = { ...sfs, byProp: { P1: ['sfs-2026-1259'] } };
    const promise = promiseSchema.parse({
      ...committed('partially_fulfilled'),
      evidence: [evidenceFor(pair('P1'), docs.get('P1')!), initiative, otherProp],
    });
    const out = run(promise, [], reached, new Set(['P1']))!;
    expect(ids(out.evidence)).toEqual(['sfs-2024-238']);
  });
});
