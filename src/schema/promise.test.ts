import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  promiseSchema,
  sourceSchema,
  sourceRefSchema,
  VERDICTS,
  VERDICT_LABELS,
  verdictLabel,
  AGREEMENT_OUTCOMES,
  agreementOutcomeLabel,
  agreementName,
} from '@/schema/promise';

const valid = {
  id: 'tido-skarpta-straff-gangbrott',
  term: '2022-2026',
  title: 'Skärpta straff',
  description: 'Straffen ska skärpas.',
  source: { id: 'tidoavtalet', page: 23 },
  parties: ['M', 'KD', 'L', 'SD'],
  roles: { M: 'government', SD: 'support' },
  type: 'legislative',
  area: 'Kriminalpolitik',
  verdict: {
    value: 'fulfilled',
    reasoning: 'Lagen trädde i kraft.',
    date: '2023-07-01',
    history: [{ value: 'in_progress', reasoning: 'Prop lagd.', date: '2023-03-02' }],
  },
  evidence: [
    {
      kind: 'prop',
      dok_id: 'HA03xxx',
      designation: 'Prop. 2022/23:45',
      title: 'Skärpta straff',
      date: '2023-03-02',
      url: 'https://data.riksdagen.se/dokument/HA03xxx',
      relevance: 'full',
    },
    {
      kind: 'sfs',
      dok_id: 'sfs-2023-300',
      designation: 'SFS 2023:300',
      title: 'Lag om skärpta straff',
      date: '2023-06-01',
      url: 'https://data.riksdagen.se/dokument/SFS2023-300',
      relevance: 'full',
    },
  ],
};
const unassessed = { value: 'unassessed', reasoning: '', date: '2023-01-01' };

describe('promiseSchema', () => {
  it('rejects an area outside the controlled vocabulary', () => {
    expect(promiseSchema.safeParse({ ...valid, area: 'Skolpolitik' }).success).toBe(false);
    expect(promiseSchema.safeParse({ ...valid, area: '' }).success).toBe(false);
  });

  it('accepts in_force_unset only on an sfs entry (hemsida-29jr)', () => {
    const [prop, law] = valid.evidence;
    const withFlag = (e: object) => ({
      ...valid,
      evidence: [prop, { ...e, in_force_unset: true }],
    });
    expect(promiseSchema.safeParse(withFlag(law!)).success).toBe(true);
    expect(promiseSchema.safeParse(withFlag({ ...prop!, dok_id: 'HA03yyy' })).success).toBe(false);
  });

  it('accepts a valid promise and applies defaults', () => {
    const p = promiseSchema.parse(valid);
    expect(p.keywords).toEqual([]);
    expect(p.evidence[0]!.note).toBeNull();
  });

  it('accepts assessedBy ai or human on a verdict and its history, and rejects other values', () => {
    const verdict = (assessedBy: string) => ({
      ...valid,
      verdict: {
        value: 'in_progress',
        assessedBy,
        reasoning: 'Prop. 1',
        date: '2026-01-01',
        history: [{ value: 'unassessed', assessedBy, reasoning: '', date: '2022-10-14' }],
      },
      evidence: [
        {
          kind: 'prop',
          dok_id: 'X1',
          designation: 'Prop. 1',
          title: 'T',
          date: '2026-01-01',
          url: 'https://data.riksdagen.se/dokument/X1.html',
          relevance: 'full',
        },
      ],
    });
    expect(promiseSchema.safeParse(verdict('ai')).success).toBe(true);
    expect(promiseSchema.safeParse(verdict('human')).success).toBe(true);
    expect(promiseSchema.safeParse(verdict('robot')).success).toBe(false);
  });

  it('rejects a Riksdag evidence url that is not http(s)', () => {
    const withUrl = (url: string) => ({
      ...valid,
      evidence: valid.evidence.map((e, i) => (i === 0 ? { ...e, url } : e)),
    });
    expect(promiseSchema.safeParse(withUrl('http://data.riksdagen.se/x')).success).toBe(true);
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd']) {
      expect(promiseSchema.safeParse(withUrl(url)).success, url).toBe(false);
    }
  });

  it('rejects fields of other evidence kinds on Riksdag evidence', () => {
    for (const extra of [{ outcome: 'included' }, { promises: ['x'] }, { tier: 'ceiling' }]) {
      const p = { ...valid, evidence: valid.evidence.map((e) => ({ ...e, ...extra })) };
      expect(promiseSchema.safeParse(p).success, Object.keys(extra)[0]).toBe(false);
    }
  });

  it('rejects unknown verdict values', () => {
    const bad = { ...valid, verdict: { ...valid.verdict, value: 'Uppfyllt' } };
    expect(promiseSchema.safeParse(bad).success).toBe(false);
  });

  it('requires reasoning except for unassessed', () => {
    const v = (value: string) => ({
      ...valid,
      verdict: { value, reasoning: '', date: '2023-01-01' },
    });
    expect(promiseSchema.safeParse(v('unassessed')).success).toBe(true);
    expect(promiseSchema.safeParse(v('not_assessable')).success).toBe(false);
    expect(promiseSchema.safeParse(v('abandoned')).success).toBe(false);
  });

  it('rejects bad terms, parties and evidence kinds', () => {
    expect(promiseSchema.safeParse({ ...valid, term: '2022' }).success).toBe(false);
    expect(promiseSchema.safeParse({ ...valid, parties: ['X'] }).success).toBe(false);
    const ev = [{ ...valid.evidence[0], kind: 'news' }];
    expect(promiseSchema.safeParse({ ...valid, evidence: ev }).success).toBe(false);
  });

  it('accepts vote_point only on bet evidence with votes', () => {
    const vp = { punkt: '1', rubrik: 'Regeringens lagförslag', votering_id: 'abc' };
    const bet = { ...valid.evidence[0], kind: 'bet' };
    const ok = {
      ...valid,
      verdict: unassessed,
      evidence: [{ ...bet, votes: { M: 'yes' }, vote_point: vp }],
    };
    expect(promiseSchema.safeParse(ok).success).toBe(true);
    const alone = { ...valid, verdict: unassessed, evidence: [{ ...bet, vote_point: vp }] };
    expect(promiseSchema.safeParse(alone).success).toBe(false);
  });

  it('rejects votes on non-bet evidence', () => {
    const votes = { M: 'yes' };
    const bad = { ...valid, evidence: [{ ...valid.evidence[0], votes }] };
    expect(promiseSchema.safeParse(bad).success).toBe(false);
    const ok = {
      ...valid,
      verdict: unassessed,
      evidence: [{ ...valid.evidence[0], kind: 'bet', votes }],
    };
    expect(promiseSchema.safeParse(ok).success).toBe(true);
  });

  describe('figures', () => {
    const figure = {
      year: 2026,
      amount: 1000,
      scope: 'kvinnors och flickors hälsa och mödravården',
      tier: 'intention',
      speaker: { role: 'government' },
      quote: 'För 2026 avsätts 1 000 000 000 kronor.',
    };
    const figure2024 = {
      year: 2024,
      amount: 1600,
      scope: 'förlossningsvård och kvinnors hälsa',
      tier: 'intention',
      speaker: { role: 'committee', party: 'M' },
      quote: 'För 2024 avsattes 1 600 000 000 kronor för förlossningsvård och kvinnors hälsa.',
    };
    const withFigures = (kind: string, figures: unknown[]) => ({
      ...valid,
      verdict: unassessed,
      evidence: [{ ...valid.evidence[0], kind, figures }],
    });

    it('accepts figures on bet and prop', () => {
      expect(promiseSchema.safeParse(withFigures('bet', [figure, figure2024])).success).toBe(true);
      expect(promiseSchema.safeParse(withFigures('prop', [figure])).success).toBe(true);
    });

    it('accepts the statement role for an opposition särskilt yttrande', () => {
      const f = { ...figure, speaker: { role: 'statement', party: 'V' } };
      expect(promiseSchema.safeParse(withFigures('bet', [f])).success).toBe(true);
    });

    it('rejects figures on other kinds', () => {
      for (const kind of ['dir', 'sou', 'ds', 'sfs', 'mot']) {
        expect(promiseSchema.safeParse(withFigures(kind, [figure])).success, kind).toBe(false);
      }
    });

    it('rejects a wrong tier, role, unknown field or empty scope', () => {
      for (const bad of [
        { ...figure, tier: 'outcome' },
        { ...figure, speaker: { role: 'opposition' } },
        { ...figure, extra: 1 },
        { ...figure, scope: '' },
      ]) {
        expect(promiseSchema.safeParse(withFigures('bet', [bad])).success).toBe(false);
      }
    });

    it('does not qualify a verdict', () => {
      const inProgress = { value: 'in_progress', reasoning: 'Satsning.', date: '2025-01-01' };
      const betOnly = (figures?: unknown[]) => ({
        ...valid,
        verdict: inProgress,
        evidence: [{ ...valid.evidence[0], kind: 'bet', ...(figures && { figures }) }],
      });
      // in_progress needs a dir/sou/ds/prop entry: a bet fails with or without figures.
      expect(promiseSchema.safeParse(betOnly()).success).toBe(false);
      expect(promiseSchema.safeParse(betOnly([figure])).success).toBe(false);
      // The same promise passes once a prop is linked, so the failure above is about the evidence.
      const withProp = {
        ...betOnly([figure]),
        evidence: [
          { ...valid.evidence[0], kind: 'prop' },
          { ...valid.evidence[0], kind: 'bet', figures: [figure] },
        ],
      };
      expect(promiseSchema.safeParse(withProp).success).toBe(true);
    });
  });

  describe('agreement evidence', () => {
    const agreement = {
      kind: 'agreement',
      source: 'tidoavtalet',
      date: '2022-10-14',
      promises: ['tido-skarpta-straff-gangbrott'],
      outcome: 'included',
    };
    const withEvidence = (...evidence: unknown[]) => ({ ...valid, verdict: unassessed, evidence });

    it('accepts an agreement entry next to Riksdag entries and defaults note', () => {
      const r = promiseSchema.safeParse(withEvidence(agreement, valid.evidence[0]));
      expect(r.success).toBe(true);
      if (r.success) expect(r.data.evidence[0]!.note).toBeNull();
    });

    it('requires an empty promises list for not_addressed', () => {
      const ok = { ...agreement, outcome: 'not_addressed', promises: [] };
      expect(promiseSchema.safeParse(withEvidence(ok)).success).toBe(true);
      const bad = { ...ok, promises: ['tido-skarpta-straff-gangbrott'] };
      expect(promiseSchema.safeParse(withEvidence(bad)).success).toBe(false);
    });

    it('requires a non-empty promises list for every other outcome', () => {
      for (const outcome of AGREEMENT_OUTCOMES.filter((o) => o !== 'not_addressed')) {
        const bad = { ...agreement, outcome, promises: [] };
        expect(promiseSchema.safeParse(withEvidence(bad)).success, outcome).toBe(false);
      }
    });

    it('rejects Riksdag fields mixed into an agreement', () => {
      for (const extra of [{ dok_id: 'H901' }, { votes: { S: 'yes' } }, { url: 'https://x.se' }]) {
        expect(promiseSchema.safeParse(withEvidence({ ...agreement, ...extra })).success).toBe(
          false,
        );
      }
    });

    it('rejects unknown outcomes and a missing source', () => {
      expect(
        promiseSchema.safeParse(withEvidence({ ...agreement, outcome: 'dropped' })).success,
      ).toBe(false);
      const { source: _s, ...noSource } = agreement;
      expect(promiseSchema.safeParse(withEvidence(noSource)).success).toBe(false);
    });

    it('rejects two agreement entries for the same source', () => {
      const bad = withEvidence(agreement, { ...agreement, outcome: 'weakened' });
      expect(promiseSchema.safeParse(bad).success).toBe(false);
      const other = withEvidence(agreement, { ...agreement, source: 'tidoavtalet-2' });
      expect(promiseSchema.safeParse(other).success).toBe(true);
    });

    it('has a Swedish label for every outcome', () => {
      for (const o of AGREEMENT_OUTCOMES) {
        expect(agreementOutcomeLabel(o, { shortTitle: 'Tidöavtalet', title: 'x' })).toBeTruthy();
      }
    });
  });

  describe('budget evidence', () => {
    const budget = {
      kind: 'budget',
      anslag: { kod: '0901011', namn: 'Exempelanslag', release: 2025 },
      years: { from: 2022, to: 2025 },
      amounts: { before: 1000, after: 1500.5 },
      date: '2025-09-22',
      relevance: 'full',
    };
    const withEvidence = (...evidence: unknown[]) => ({ ...valid, verdict: unassessed, evidence });
    const ok = (e: unknown) => promiseSchema.safeParse(withEvidence(e)).success;

    it('accepts a budget entry next to Riksdag entries and defaults note', () => {
      const r = promiseSchema.safeParse(withEvidence(budget, valid.evidence[0]));
      expect(r.success).toBe(true);
      if (r.success) expect(r.data.evidence[0]!.note).toBeNull();
    });

    it('accepts a discontinued anslag code with year suffix', () => {
      expect(ok({ ...budget, anslag: { ...budget.anslag, kod: '0501003 2024' } })).toBe(true);
    });

    it('rejects a malformed anslag code, unordered years and Riksdag fields', () => {
      expect(ok({ ...budget, anslag: { ...budget.anslag, kod: '1:11' } })).toBe(false);
      expect(ok({ ...budget, years: { from: 2025, to: 2022 } })).toBe(false);
      expect(ok({ ...budget, dok_id: 'H901' })).toBe(false);
      expect(ok({ ...budget, amounts: { before: 1 } })).toBe(false);
    });

    it('never qualifies a verdict', () => {
      const fulfilled = { value: 'fulfilled', reasoning: 'Budgeten höjdes.', date: '2025-10-01' };
      const r = promiseSchema.safeParse({ ...valid, verdict: fulfilled, evidence: [budget] });
      expect(r.success).toBe(false);
      const p = { ...valid, verdict: { ...fulfilled, value: 'in_progress' }, evidence: [budget] };
      expect(promiseSchema.safeParse(p).success).toBe(false);
    });
  });

  describe('budget verdict rule', () => {
    const outcome = {
      kind: 'budget',
      anslag: { kod: '0901011', namn: 'Exempelanslag', release: 2025 },
      years: { from: 2022, to: 2025 },
      amounts: { before: 1000, after: 1500.5 },
      tier: 'outcome',
      baselineNote: '2022 är basår.',
      date: '2025-09-22',
      relevance: 'full',
    };
    const prop = { ...valid.evidence[0]! };
    const bet = { ...prop, kind: 'bet', dok_id: 'HAB1', designation: 'Bet. 2022/23:FiU1' };
    const make = (value: string, evidence: unknown[], extra: object = {}) => ({
      ...valid,
      type: 'budget',
      ...extra,
      verdict: { value, reasoning: 'Anslaget ökade nominellt.', date: '2025-10-01' },
      evidence,
    });
    const ok = (p: unknown) => promiseSchema.safeParse(p).success;

    it('lets an outcome entry plus a prop or bet carry fulfilled and partially_fulfilled', () => {
      for (const v of ['fulfilled', 'partially_fulfilled', 'in_progress']) {
        expect(ok(make(v, [outcome, prop])), v).toBe(true);
        expect(ok(make(v, [outcome, bet])), v).toBe(true);
      }
    });

    it('requires the anchoring prop or bet', () => {
      for (const v of ['fulfilled', 'partially_fulfilled', 'in_progress']) {
        expect(ok(make(v, [outcome])), v).toBe(false);
      }
    });

    it('lets a ceiling entry carry in_progress only', () => {
      const ceiling = { ...outcome, tier: 'ceiling' };
      expect(ok(make('in_progress', [ceiling, bet]))).toBe(true);
      expect(ok(make('partially_fulfilled', [ceiling, prop]))).toBe(false);
      expect(ok(make('fulfilled', [ceiling, prop]))).toBe(false);
    });

    it('never qualifies from an entry without a tier', () => {
      const { tier: _t, ...untiered } = outcome;
      expect(ok(make('partially_fulfilled', [untiered, prop]))).toBe(false);
      expect(ok(make('in_progress', [untiered, bet]))).toBe(false);
    });

    it('needs relevance full on an outcome entry for fulfilled, not for partially_fulfilled', () => {
      const partial = { ...outcome, relevance: 'partial' };
      expect(ok(make('fulfilled', [partial, prop]))).toBe(false);
      expect(ok(make('partially_fulfilled', [partial, prop]))).toBe(true);
    });

    it('does not apply to opposition-only promises', () => {
      const opp = { parties: ['S'], roles: { S: 'opposition' } };
      for (const v of ['fulfilled', 'partially_fulfilled', 'in_progress']) {
        expect(ok(make(v, [outcome, bet], opp)), v).toBe(false);
      }
      const mixed = { parties: ['S', 'SD'], roles: { SD: 'support' } };
      expect(ok(make('fulfilled', [outcome, bet], mixed))).toBe(true);
    });

    it("lets an opposition-only budget promise be judged on the party's own motion", () => {
      const opp = { parties: ['S'], roles: { S: 'opposition' } };
      const mot = { ...prop, kind: 'mot', dok_id: 'HC023125', designation: 'Mot. 2024/25:3125' };
      const motPartial = { ...mot, relevance: 'partial' };
      for (const v of ['in_progress', 'partially_fulfilled', 'fulfilled']) {
        expect(ok(make(v, [mot], opp)), v).toBe(true);
      }
      expect(ok(make('in_progress', [motPartial], opp))).toBe(true);
      expect(ok(make('partially_fulfilled', [motPartial], opp))).toBe(true);
      expect(ok(make('fulfilled', [motPartial], opp))).toBe(false);
      expect(ok(make('partially_fulfilled', [{ ...mot, relevance: 'contradicts' }], opp))).toBe(
        false,
      );
      // a government or mixed promise gets nothing from a motion
      expect(ok(make('partially_fulfilled', [mot]))).toBe(false);
      expect(
        ok(
          make('partially_fulfilled', [mot], {
            parties: ['S', 'SD'],
            roles: { S: 'opposition', SD: 'support' },
          }),
        ),
      ).toBe(false);
      // a party with no recorded role is not opposition
      expect(
        ok(make('partially_fulfilled', [mot], { parties: ['S', 'M'], roles: { S: 'opposition' } })),
      ).toBe(false);
    });

    const cited = (p: ReturnType<typeof make>) => ({
      ...p,
      verdict: { ...p.verdict, reasoning: 'Mot. 2024/25:3125 avvisar pengarna.' },
    });

    it('needs a contradicting own motion for broken on an opposition-only budget promise', () => {
      const opp = { parties: ['S'], roles: { S: 'opposition' } };
      const mot = { ...prop, kind: 'mot', dok_id: 'HC023125', designation: 'Mot. 2024/25:3125' };
      const against = { ...mot, relevance: 'contradicts' };
      expect(ok(cited(make('broken', [against], opp)))).toBe(true);
      // the reasoning must cite the motion
      expect(ok(make('broken', [against], opp))).toBe(false);
      // nothing weaker: a supporting motion, a vote or a cited document is not enough
      expect(ok(cited(make('broken', [mot], opp)))).toBe(false);
      expect(ok(cited(make('broken', [{ ...bet, votes: { S: 'no' } }], opp)))).toBe(false);
      expect(ok(cited(make('broken', [], opp)))).toBe(false);
      // government budget promises are unchanged
      expect(ok(cited(make('broken', [against])))).toBe(false);
    });

    it('does not change broken for a non-budget opposition promise', () => {
      const opp = { parties: ['S'], roles: { S: 'opposition' }, type: 'other_action' };
      const mot = { ...prop, kind: 'mot', dok_id: 'HC023125', designation: 'Mot. 2024/25:3125' };
      expect(ok(cited(make('broken', [{ ...mot, relevance: 'contradicts' }], opp)))).toBe(false);
      expect(ok(cited(make('broken', [mot], opp)))).toBe(true);
    });

    it('does not apply to other promise types', () => {
      expect(ok(make('fulfilled', [outcome, prop], { type: 'outcome' }))).toBe(false);
    });

    it('still accepts the law path and rejects an empty baselineNote', () => {
      expect(ok(make('fulfilled', [prop, valid.evidence[1]]))).toBe(true);
      expect(ok(make('unassessed', [{ ...outcome, baselineNote: '' }]))).toBe(false);
    });
  });

  describe('verdict-evidence constraints', () => {
    const ev = (kind: string, extra: object = {}) => ({
      kind,
      dok_id: kind === 'sfs' ? 'sfs-2023-300' : `D-${kind}`,
      designation: kind === 'sfs' ? 'SFS 2023:300' : `Beteckning ${kind}`,
      title: 'Titel',
      date: '2023-03-02',
      url: 'https://data.riksdagen.se/dokument/x',
      relevance: 'full',
      ...extra,
    });
    const agreement = {
      kind: 'agreement',
      source: 'tidoavtalet',
      date: '2022-10-14',
      promises: ['tido-x'],
      outcome: 'included',
    };
    const make = (value: string, reasoning: string, evidence: unknown[], extra: object = {}) => ({
      ...valid,
      ...extra,
      verdict: { value, reasoning, date: '2024-01-01' },
      evidence,
    });
    const ok = (p: unknown) => promiseSchema.safeParse(p).success;
    const messages = (p: unknown) => {
      const r = promiseSchema.safeParse(p);
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };

    it('needs no evidence for unassessed, not_assessable and the other free verdicts', () => {
      expect(ok(make('unassessed', '', []))).toBe(true);
      expect(ok(make('not_assessable', 'För vagt.', []))).toBe(true);
      for (const v of ['unfulfilled', 'abandoned']) {
        expect(ok(make(v, 'Motivering.', [])), v).toBe(true);
      }
    });

    it('expired needs reasoning and assessedBy ai, but no evidence', () => {
      const exp = (reasoning: string, assessedBy?: string) => ({
        ...make('expired', reasoning, []),
        verdict: {
          value: 'expired',
          reasoning,
          date: '2026-11-25',
          ...(assessedBy ? { assessedBy } : {}),
        },
      });
      expect(ok(exp('Mandatperioden tog slut.', 'ai'))).toBe(true);
      expect(ok(exp('', 'ai'))).toBe(false);
      expect(ok(exp('Mandatperioden tog slut.'))).toBe(false);
      expect(ok(exp('Mandatperioden tog slut.', 'human'))).toBe(false);
    });

    it.each(['dir', 'sou', 'ds', 'prop'])('in_progress is allowed with %s evidence', (kind) => {
      expect(ok(make('in_progress', 'Pågår.', [ev(kind)]))).toBe(true);
    });

    it('in_progress is rejected without dir/sou/ds/prop evidence', () => {
      expect(ok(make('in_progress', 'Pågår.', []))).toBe(false);
      for (const kind of ['bet', 'sfs', 'mot', 'skr']) {
        expect(ok(make('in_progress', 'Pågår.', [ev(kind)])), kind).toBe(false);
      }
      expect(messages(make('in_progress', 'Pågår.', []))[0]).toContain('in_progress requires');
    });

    it('rejects in_progress resting solely on a lone annual budget-bill chapter (hemsida-1ds7)', () => {
      // A `Prop. <rm>:1` chapter is that year's budget bill: most such chapters only continue
      // funding that was already there, so one alone is never enough for in_progress.
      const budgetBill = ev('prop', { designation: 'Prop. 2026/27:1' });
      expect(ok(make('in_progress', 'Pågår.', [budgetBill]))).toBe(false);
      // Next to another supporting planning document it is fine again.
      expect(ok(make('in_progress', 'Pågår.', [budgetBill, { ...ev('sou'), dok_id: 'D2' }]))).toBe(
        true,
      );
      // A `budget`-type promise is unaffected by this new rule: its own rule (the budget verdict
      // rule) anchors `in_progress` on exactly this kind of proposition, and a lone prop entry
      // already satisfied the general in_progress check before this bead.
      expect(ok(make('in_progress', 'Pågår.', [budgetBill], { type: 'budget' }))).toBe(true);
    });

    it('rejects in_progress resting on several chapters of the SAME budget bill (code-reviewer round 1)', () => {
      // Every utgiftsområde chapter of a budget bill shares the designation Prop. <rm>:1 but is its
      // own dok_id/evidence entry: counting entries (rather than whether a non-budget-bill entry
      // exists) would wrongly let two chapters of the same bill qualify in_progress on their own.
      const chapter1 = ev('prop', { designation: 'Prop. 2026/27:1', dok_id: 'UO6' });
      const chapter2 = ev('prop', { designation: 'Prop. 2026/27:1', dok_id: 'UO24' });
      expect(ok(make('in_progress', 'Pågår.', [chapter1, chapter2]))).toBe(false);
      // Nor does one chapter plus an unrelated bet/mot/sfs entry (none of those are dir/sou/ds/prop).
      expect(ok(make('in_progress', 'Pågår.', [chapter1, { ...ev('bet'), dok_id: 'B1' }]))).toBe(
        false,
      );
      // A real, non-budget-bill dir/sou/ds/prop alongside it is enough again, whichever kind it is.
      expect(
        ok(make('in_progress', 'Pågår.', [chapter1, chapter2, { ...ev('sou'), dok_id: 'D2' }])),
      ).toBe(true);
      expect(
        ok(
          make('in_progress', 'Pågår.', [
            chapter1,
            chapter2,
            { ...ev('prop'), designation: 'Prop. 2026/27:42', dok_id: 'D3' },
          ]),
        ),
      ).toBe(true);
      // Pin the regex boundary: Prop. <rm>:10 is a different proposition, not the budget bill's
      // chapter 1 with a trailing digit, so it counts as a real prop on its own.
      expect(
        ok(
          make('in_progress', 'Pågår.', [
            { ...ev('prop'), designation: 'Prop. 2026/27:10', dok_id: 'D4' },
          ]),
        ),
      ).toBe(true);
    });

    it('never lets a lone budget-bill chapter promote an outcome promise either', () => {
      const budgetBill = ev('prop', { designation: 'Prop. 2026/27:1' });
      const outcome = { type: 'outcome' };
      expect(ok(make('in_progress', 'Pågår.', [budgetBill], outcome))).toBe(false);
      // The schema itself does not special-case `outcome` for the general in_progress check (that
      // carve-out lives in apply-links.ts's `hasPlanning`, not here, to avoid invalidating already-
      // committed outcome promises this rule predates): a real planning document still passes the
      // schema on its own for an outcome promise, even though apply-links would never produce it.
      expect(ok(make('in_progress', 'Pågår.', [ev('sou')], outcome))).toBe(true);
    });

    it('accepts relevance contradicts but never counts it toward a verdict', () => {
      const against = (kind: string) => ev(kind, { relevance: 'contradicts' });
      expect(ok(make('unassessed', '', [against('prop')]))).toBe(true);
      // A contradicting prop does not qualify in_progress, a full one next to it does.
      expect(ok(make('in_progress', 'Pågår.', [against('prop')]))).toBe(false);
      expect(
        ok(make('in_progress', 'Pågår.', [against('prop'), { ...ev('sou'), dok_id: 'D2' }])),
      ).toBe(true);
      expect(ok(make('fulfilled', 'Klart.', [against('sfs')]))).toBe(false);
      // Nor does it document a broken promise, even when the reasoning cites it.
      expect(ok(make('broken', 'Beteckning prop motverkar.', [against('prop')]))).toBe(false);
    });

    describe('other_action fulfilled through bet or skr', () => {
      const act = { type: 'other_action' };
      it.each(['bet', 'skr'])('accepts fulfilled on a full %s entry', (kind) => {
        expect(ok(make('fulfilled', 'Klart.', [ev(kind)], act))).toBe(true);
      });
      it('rejects partial relevance, contradicts and partially_fulfilled', () => {
        for (const kind of ['bet', 'skr']) {
          expect(ok(make('fulfilled', 'Klart.', [ev(kind, { relevance: 'partial' })], act))).toBe(
            false,
          );
          expect(
            ok(make('fulfilled', 'Klart.', [ev(kind, { relevance: 'contradicts' })], act)),
          ).toBe(false);
          expect(ok(make('partially_fulfilled', 'Delvis.', [ev(kind)], act))).toBe(false);
        }
      });
      it('rejects other kinds and other promise types', () => {
        for (const kind of ['dir', 'sou', 'ds', 'prop', 'mot']) {
          expect(ok(make('fulfilled', 'Klart.', [ev(kind)], act)), kind).toBe(false);
        }
        for (const type of ['legislative', 'inquiry', 'vague', 'budget']) {
          for (const kind of ['bet', 'skr']) {
            expect(ok(make('fulfilled', 'Klart.', [ev(kind)], { type })), `${type} ${kind}`).toBe(
              false,
            );
          }
        }
      });
      it('keeps sfs working and does not let skr qualify in_progress', () => {
        expect(ok(make('fulfilled', 'Lag.', [ev('sfs')], act))).toBe(true);
        expect(ok(make('in_progress', 'Pågår.', [ev('skr')], act))).toBe(false);
      });
    });

    it('fulfilled needs sfs evidence', () => {
      expect(ok(make('fulfilled', 'Lag i kraft.', [ev('sfs')]))).toBe(true);
      for (const kind of ['dir', 'sou', 'ds', 'prop', 'bet', 'mot']) {
        expect(ok(make('fulfilled', 'Klart.', [ev(kind)])), kind).toBe(false);
      }
      expect(ok(make('fulfilled', 'Klart.', []))).toBe(false);
    });

    it('fulfilled and partially_fulfilled need an sfs entry, in force or not yet', () => {
      for (const v of ['fulfilled', 'partially_fulfilled']) {
        expect(ok(make(v, 'Lag i kraft.', [ev('sfs', { date: '2024-01-01' })])), v).toBe(true);
        expect(ok(make(v, 'Motivering.', [])), v).toBe(false);
        expect(ok(make(v, 'Motivering.', [ev('prop')])), v).toBe(false);
        // verdict.date is 2024-01-01; an issued law taking effect later still counts.
        expect(ok(make(v, 'Motivering.', [ev('sfs', { date: '2024-01-02' })])), v).toBe(true);
        // A contradicting law does not.
        const against = make(v, 'Motivering.', [ev('sfs', { relevance: 'contradicts' })]);
        expect(ok(against), v).toBe(false);
        expect(messages(against)[0]).toContain('kind sfs');
      }
    });

    it('an inquiry promise is fulfilled by its directive, not by a law', () => {
      const inquiry = { type: 'inquiry' };
      for (const v of ['fulfilled', 'partially_fulfilled']) {
        expect(ok(make(v, 'Direktivet finns.', [ev('dir')], inquiry)), v).toBe(true);
        // A later SOU next to the directive is only shown.
        expect(
          ok(make(v, 'Direktivet finns.', [ev('dir'), { ...ev('sou'), dok_id: 'D2' }], inquiry)),
          v,
        ).toBe(true);
        // No directive: an SOU, a law or nothing is not enough.
        for (const kind of ['sou', 'ds', 'prop', 'sfs']) {
          expect(ok(make(v, 'Klart.', [ev(kind)], inquiry)), `${v} ${kind}`).toBe(false);
        }
        expect(ok(make(v, 'Klart.', [ev('dir', { relevance: 'contradicts' })], inquiry)), v).toBe(
          false,
        );
        expect(messages(make(v, 'Klart.', [], inquiry))[0]).toContain('kind dir');
      }
      // Other types keep needing a law; a directive alone does not fulfil them.
      expect(ok(make('fulfilled', 'Klart.', [ev('dir')], { type: 'legislative' }))).toBe(false);
    });

    it('does not check history entries against the evidence', () => {
      const p = make('in_progress', 'Pågår.', [ev('prop')]);
      const history = [{ value: 'partially_fulfilled', reasoning: 'Äldre.', date: '2023-01-01' }];
      expect(ok({ ...p, verdict: { ...p.verdict, history } })).toBe(true);
    });

    it('validates the sfs dok_id format and that the designation matches it', () => {
      const good = make('fulfilled', 'Klart.', [ev('sfs')]);
      expect(ok(good)).toBe(true);
      const bad = (extra: object) => make('unassessed', '', [ev('sfs', extra)]);
      expect(ok(bad({ dok_id: 'sfs-2025-625', designation: 'SFS 2025:625' }))).toBe(true);
      expect(ok(bad({ dok_id: 'sfs-2025-625', designation: 'SFS 2025:62' }))).toBe(false);
      expect(ok(bad({ dok_id: 'SFS2025-625', designation: 'SFS 2025:625' }))).toBe(false);
      expect(ok(bad({ dok_id: 'sfs-25-625', designation: 'SFS 25:625' }))).toBe(false);
    });

    it('agreement evidence alone never allows in_progress, fulfilled or broken', () => {
      for (const v of ['in_progress', 'fulfilled', 'broken']) {
        expect(ok(make(v, 'Avtalet säger så.', [agreement])), v).toBe(false);
      }
      expect(ok(make('in_progress', 'Pågår.', [agreement, ev('prop')]))).toBe(true);
      expect(ok(make('fulfilled', 'Klart.', [agreement, ev('sfs')]))).toBe(true);
    });

    it('broken is allowed when reasoning cites the betänkande that was voted on', () => {
      const bet = ev('bet', { designation: 'Bet. 2024/25:JuU1', votes: { S: 'no', M: 'yes' } });
      expect(ok(make('broken', 'Partiet röstade emot i Bet. 2024/25:JuU1.', [bet]))).toBe(true);
    });

    it('broken is rejected on a recorded vote that the reasoning does not cite', () => {
      const bet = ev('bet', { votes: { S: 'no', M: 'yes' } });
      expect(ok(make('broken', 'Riksdagen röstade nej.', [bet]))).toBe(false);
    });

    it('broken is not satisfied by a longer designation with the same prefix', () => {
      const bet = ev('bet', { designation: 'Bet. 2024/25:JuU1' });
      expect(ok(make('broken', 'Se Bet. 2024/25:JuU10.', [bet]))).toBe(false);
      expect(ok(make('broken', 'Se Bet. 2024/25:JuU10 och Bet. 2024/25:JuU1.', [bet]))).toBe(true);
    });

    it('broken is allowed when reasoning cites a Riksdag document that reversed it', () => {
      const prop = ev('prop', { designation: 'Prop. 2024/25:10' });
      expect(ok(make('broken', 'Upphävdes genom Prop. 2024/25:10.', [prop]))).toBe(true);
    });

    it('broken is allowed on a cited reversing law tagged contradicts', () => {
      const law = ev('sfs', { relevance: 'contradicts' });
      const gov = { parties: ['M'], roles: { M: 'government' } };
      expect(ok(make('broken', 'Upphävdes genom SFS 2023:300.', [law], gov))).toBe(true);
      expect(ok(make('broken', 'Upphävdes.', [law], gov))).toBe(false);
      const mixed = { parties: ['S', 'SD'], roles: { S: 'opposition', SD: 'support' } };
      expect(ok(make('broken', 'Upphävdes genom SFS 2023:300.', [law], mixed))).toBe(true);
      // it still qualifies nothing else
      for (const v of ['in_progress', 'partially_fulfilled', 'fulfilled']) {
        expect(ok(make(v, 'Se SFS 2023:300.', [law], gov)), v).toBe(false);
      }
    });

    it("broken is allowed on a contradicting bet with the promise party's own recorded vote", () => {
      const point = { punkt: '1', rubrik: 'Vilande förslag', votering_id: 'V1' };
      const bet = (votes: object | undefined, vote_point: object | undefined = point) =>
        ev('bet', {
          designation: 'Bet. 2026/27:KU9',
          relevance: 'contradicts',
          ...(votes ? { votes } : {}),
          ...(votes && vote_point ? { vote_point } : {}),
        });
      const text = 'Partiet röstade för Bet. 2026/27:KU9.';
      for (const roles of [{ S: 'opposition' }, { S: 'government' }]) {
        const p = { parties: ['S'], roles };
        expect(ok(make('broken', text, [bet({ S: 'yes', M: 'no' })], p))).toBe(true);
        expect(ok(make('broken', text, [bet({ S: 'no' })], p))).toBe(true);
        // no vote of the promise party, or only an absent/abstain, or no point: not its own act
        expect(ok(make('broken', text, [bet({ M: 'yes' })], p))).toBe(false);
        expect(ok(make('broken', text, [bet({ S: 'abstain' })], p))).toBe(false);
        expect(ok(make('broken', text, [bet(undefined)], p))).toBe(false);
        expect(ok(make('broken', 'Partiet röstade för.', [bet({ S: 'yes' })], p))).toBe(false);
        // still qualifies nothing else
        expect(ok(make('in_progress', text, [bet({ S: 'yes' })], p))).toBe(false);
      }
      // A joint promise needs a recorded yes or no of every one of its parties.
      const joint = { parties: ['S', 'V'], roles: { S: 'opposition', V: 'opposition' } };
      expect(ok(make('broken', text, [bet({ S: 'yes', V: 'yes' })], joint))).toBe(true);
      expect(ok(make('broken', text, [bet({ S: 'yes' })], joint))).toBe(false);
      expect(ok(make('broken', text, [bet({ S: 'yes', V: 'absent' })], joint))).toBe(false);
      const noPoint = { ...bet({ S: 'yes' }) } as Record<string, unknown>;
      delete noPoint.vote_point;
      expect(
        ok(make('broken', text, [noPoint], { parties: ['S'], roles: { S: 'opposition' } })),
      ).toBe(false);
    });

    it("an abstention in a chamber vote is the party's own act", () => {
      const vote = ev('vote', {
        designation: 'Prot. 2026/27:25',
        relevance: 'contradicts',
        votes: { S: 'abstain' },
        vote_point: { punkt: '1', rubrik: 'Förslaget till statsminister', votering_id: 'V1' },
      });
      const p = { negative: true, parties: ['S'], roles: { S: 'opposition' } };
      expect(ok(make('broken', 'Partiet avstod, se Prot. 2026/27:25.', [vote], p))).toBe(true);
    });

    it('a government law never breaks an opposition-only promise', () => {
      const law = ev('sfs', { relevance: 'contradicts' });
      for (const type of ['legislative', 'budget']) {
        const opp = { type, parties: ['S'], roles: { S: 'opposition' } };
        expect(ok(make('broken', 'Upphävdes genom SFS 2023:300.', [law], opp)), type).toBe(false);
      }
      // nor one where no party has a recorded government or support role
      for (const roles of [{}, { S: 'opposition' }]) {
        const p = { parties: ['S', 'V'], roles };
        expect(ok(make('broken', 'Upphävdes genom SFS 2023:300.', [law], p))).toBe(false);
      }
    });

    it('broken is rejected without a cited document', () => {
      expect(ok(make('broken', 'De gjorde tvärtom.', []))).toBe(false);
      expect(ok(make('broken', 'De gjorde tvärtom.', [ev('bet')]))).toBe(false);
      expect(ok(make('broken', 'De gjorde tvärtom.', [ev('prop')]))).toBe(false);
    });

    describe('negative promises (hemsida-pc2f)', () => {
      const gov = { parties: ['M'], roles: { M: 'government' } };
      const dir = ev('dir', { designation: 'Dir. 2022:102', relevance: 'contradicts' });
      const cites = 'Regeringen gav i Dir. 2022:102 en utredare i uppdrag att ta fram förbudet.';

      it('lets a cited contradicting entry of any kind back broken', () => {
        for (const kind of ['dir', 'sou', 'ds', 'prop', 'bet', 'sfs']) {
          const e = ev(kind, { relevance: 'contradicts' });
          const r = `Se ${e.designation}.`;
          expect(ok(make('broken', r, [e], { ...gov, negative: true })), kind).toBe(true);
        }
        expect(ok(make('broken', cites, [dir], { ...gov, negative: true }))).toBe(true);
        // the reasoning must cite it
        expect(
          ok(make('broken', 'Regeringen gjorde tvärtom.', [dir], { ...gov, negative: true })),
        ).toBe(false);
      });

      it('keeps the old rule for an ordinary promise', () => {
        expect(ok(make('broken', cites, [dir], gov))).toBe(false);
      });

      it('never lets a contradicting entry qualify anything else', () => {
        for (const v of ['in_progress', 'partially_fulfilled', 'fulfilled']) {
          expect(ok(make(v, cites, [dir], { ...gov, negative: true })), v).toBe(false);
        }
      });

      it('counts only the party’s own motion on an opposition-only negative promise', () => {
        const opp = { parties: ['S'], roles: { S: 'opposition' }, negative: true };
        expect(ok(make('broken', cites, [dir], opp))).toBe(false);
        const mot = ev('mot', { designation: 'Mot. 2023/24:100', relevance: 'contradicts' });
        expect(ok(make('broken', 'Partiet föreslog det i Mot. 2023/24:100.', [mot], opp))).toBe(
          true,
        );
        // a party with no recorded role is neither governing nor opposition
        const unknown = { parties: ['S', 'V'], roles: { S: 'opposition' }, negative: true };
        expect(ok(make('broken', 'Se Mot. 2023/24:100.', [mot], unknown))).toBe(false);
      });

      it('only accepts negative: true', () => {
        expect(ok(make('unassessed', '', [], { negative: true }))).toBe(true);
        expect(ok(make('unassessed', '', [], { negative: false }))).toBe(false);
      });
    });

    describe('opposition-only inquiry promises (hemsida-89cr)', () => {
      const opp = { type: 'inquiry', parties: ['S'], roles: { S: 'opposition' } };
      const mot = ev('mot', { designation: 'Mot. 2022/23:2112' });

      it("are judged on the party's own motion", () => {
        for (const v of ['in_progress', 'partially_fulfilled', 'fulfilled']) {
          expect(ok(make(v, 'Partiet föreslog utredningen.', [mot], opp)), v).toBe(true);
        }
        const partial = { ...mot, relevance: 'partial' };
        expect(ok(make('partially_fulfilled', 'Delvis.', [partial], opp))).toBe(true);
        expect(ok(make('fulfilled', 'Klart.', [partial], opp))).toBe(false);
        expect(
          ok(
            make('partially_fulfilled', 'Motverkar.', [{ ...mot, relevance: 'contradicts' }], opp),
          ),
        ).toBe(false);
        // the directive path still works
        expect(ok(make('fulfilled', 'Direktivet finns.', [ev('dir')], opp))).toBe(true);
      });

      it('give a government or mixed inquiry promise nothing from a motion', () => {
        const inquiry = { type: 'inquiry' };
        expect(ok(make('fulfilled', 'Klart.', [mot], inquiry))).toBe(false);
        const mixed = {
          type: 'inquiry',
          parties: ['S', 'SD'],
          roles: { S: 'opposition', SD: 'support' },
        };
        expect(ok(make('partially_fulfilled', 'Delvis.', [mot], mixed))).toBe(false);
        expect(ok(make('in_progress', 'Pågår.', [mot], mixed))).toBe(false);
      });
    });

    describe('no_evidence', () => {
      const withTerms = { committee: 'Justitieutskottet', keywords: ['skärpta straff'] };

      it('accepts reasoning with a date and a searched committee or keyword', () => {
        const r = 'Sökte 2026-10-01 i Justitieutskottet utan träff.';
        expect(ok(make('no_evidence', r, [], withTerms))).toBe(true);
        const k = 'Sökning 2026-10-01 på "Skärpta straff" gav ingen träff.';
        expect(ok(make('no_evidence', k, [], withTerms))).toBe(true);
      });

      it('rejects empty reasoning', () => {
        expect(ok(make('no_evidence', '', [], withTerms))).toBe(false);
      });

      it('rejects reasoning without a date', () => {
        const m = messages(
          make('no_evidence', 'Sökte i Justitieutskottet utan träff.', [], withTerms),
        );
        expect(m.join()).toContain('date of the search');
      });

      it('rejects reasoning that names neither committee nor keyword', () => {
        const m = messages(
          make('no_evidence', 'Sökte 2026-10-01 men hittade inget.', [], withTerms),
        );
        expect(m.join()).toContain('what was searched');
      });

      it('matches a committee abbreviation as a word in its own casing, or its full name', () => {
        const sou = { committee: 'SoU', keywords: ['vårdköer'] };
        for (const r of [
          'Sökte 2026-10-01 bland SoU:s betänkanden utan träff.',
          'Sökte 2026-10-01 bland 2023/24:SoU12 och senare, ingen träff.',
          'Sökte 2026-10-01 i Socialutskottet utan träff.',
          'Sökte 2026-10-01 bland socialutskottets betänkanden utan träff.',
        ]) {
          expect(ok(make('no_evidence', r, [], sou)), r).toBe(true);
        }
        for (const r of [
          'Sökte 2026-10-01, bara SOU 2023:12 hittades.',
          'Sökte 2026-10-01 i Souvenirutredningen utan träff.',
        ]) {
          expect(ok(make('no_evidence', r, [], sou)), r).toBe(false);
        }
        const au = { committee: 'AU', keywords: [] };
        expect(ok(make('no_evidence', 'Sökte 2026-10-01 i AU utan träff.', [], au))).toBe(true);
        expect(ok(make('no_evidence', 'Sökte 2026-10-01 i Australien.', [], au))).toBe(false);
      });

      it('names the expected committee and keywords in the error', () => {
        const m = messages(
          make('no_evidence', 'Sökte 2026-10-01 utan träff.', [], {
            committee: 'SfU',
            keywords: ['asyl', 'uppehållstillstånd'],
          }),
        ).join();
        expect(m).toContain('SfU (Socialförsäkringsutskottet)');
        expect(m).toContain('"asyl", "uppehållstillstånd"');
      });

      it('accepts reasoning that cites one of its own Riksdag documents instead of a search (hemsida-chul)', () => {
        const bet = ev('bet', { designation: 'Bet. 2026/27:SoU1' });
        const r =
          'Riksdagens betänkande Bet. 2026/27:SoU1 räcker inte för att visa att arbetet med löftet har kommit i gång.';
        expect(ok(make('no_evidence', r, [bet], withTerms))).toBe(true);
        const against = ev('bet', { designation: 'Bet. 2026/27:SoU1', relevance: 'contradicts' });
        expect(ok(make('no_evidence', r, [against], withTerms))).toBe(true);
        // A designation that is only a prefix of the cited one does not count, nor one not in evidence.
        const other = ev('bet', { designation: 'Bet. 2026/27:SoU1' });
        expect(ok(make('no_evidence', 'Bet. 2026/27:SoU12 räcker inte.', [other], withTerms))).toBe(
          false,
        );
        expect(ok(make('no_evidence', r, [], withTerms))).toBe(false);
      });

      it('falls back to a minimum length when the promise has no committee or keywords', () => {
        const base = { committee: undefined, keywords: [] };
        expect(ok(make('no_evidence', '2026-10-01 inget.', [], base))).toBe(false);
        const long =
          '2026-10-01: sökte på riksdagen.se efter motioner och propositioner, ingen träff.';
        expect(ok(make('no_evidence', long, [], base))).toBe(true);
      });
    });

    it('does not check history entries', () => {
      const p = make('unassessed', '', [], {});
      p.verdict = {
        ...p.verdict,
        history: [{ value: 'fulfilled', reasoning: 'x', date: '2023-01-01' }],
      } as never;
      expect(ok(p)).toBe(true);
    });
  });

  it('rejects roles for parties not in parties', () => {
    expect(promiseSchema.safeParse({ ...valid, parties: ['M'] }).success).toBe(false);
  });

  it('lists unassessed first, labelled Väntar while the term runs', () => {
    expect(VERDICTS[0]).toBe('unassessed');
    expect(VERDICT_LABELS.unassessed).toBe('Väntar');
    expect(verdictLabel('unassessed')).toBe('Väntar');
    expect(verdictLabel('unassessed', true)).toBe('Inte bedömt');
    expect(verdictLabel('expired', true)).toBe(VERDICT_LABELS.expired);
  });

  it('has a Swedish label for every verdict', () => {
    for (const v of VERDICTS) expect(VERDICT_LABELS[v]).toBeTruthy();
  });
});

const dataRoot = fileURLToPath(new URL('../data', import.meta.url));

/** Every promise file in every term folder: src/data/<term>/promises/*.json */
function promiseFiles(): { dir: string; file: string }[] {
  return readdirSync(dataRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(`${dataRoot}/${d.name}/promises`))
    .flatMap((d) => {
      const dir = `${dataRoot}/${d.name}/promises`;
      return readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((file) => ({ dir, file }));
    });
}

describe('promise data', () => {
  it('finds promise files', () => {
    expect(promiseFiles().length).toBeGreaterThan(0);
  });

  it('accepts every current data file in every term folder', () => {
    for (const { dir, file } of promiseFiles()) {
      const r = promiseSchema.safeParse(JSON.parse(readFileSync(`${dir}/${file}`, 'utf-8')));
      expect(r.success, `${dir}/${file}`).toBe(true);
      if (r.success) {
        expect(`${r.data.id}.json`, file).toBe(file);
        expect(dir.endsWith(`/${r.data.term}/promises`), `${file} term matches folder`).toBe(true);
      }
    }
  });

  it('references an existing source', () => {
    const sourceDir = `${dataRoot}/sources`;
    const sourceIds = readdirSync(sourceDir).map((f) => f.replace(/\.json$/, ''));
    for (const { dir, file } of promiseFiles()) {
      const p = promiseSchema.parse(JSON.parse(readFileSync(`${dir}/${file}`, 'utf-8')));
      expect(sourceIds, file).toContain(p.source.id);
    }
  });
});

describe('sources data', () => {
  it('accepts every file in src/data/sources and matches the filename', () => {
    const dir = fileURLToPath(new URL('../data/sources', import.meta.url));
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files).toContain('tidoavtalet.json');
    for (const f of files) {
      const r = sourceSchema.safeParse(JSON.parse(readFileSync(`${dir}/${f}`, 'utf-8')));
      expect(r.success, f).toBe(true);
      if (r.success) expect(`${r.data.id}.json`).toBe(f);
    }
  });
});

describe('agreementOutcomeLabel', () => {
  const tido = { shortTitle: 'Tidöavtalet', title: 'Tidöavtalet: Överenskommelse för Sverige' };
  const fictional = { shortTitle: 'Januariavtalet', title: 'Januariöverenskommelsen' };
  it('builds all five outcome labels with the agreement name', () => {
    expect(agreementOutcomeLabel('included', tido)).toBe('Med i Tidöavtalet');
    expect(agreementOutcomeLabel('weakened', tido)).toBe('Urvattnat i Tidöavtalet');
    expect(agreementOutcomeLabel('strengthened', tido)).toBe('Skärpt i Tidöavtalet');
    expect(agreementOutcomeLabel('contradicted', tido)).toBe('Motsägs av Tidöavtalet');
    expect(agreementOutcomeLabel('not_addressed', tido)).toBe('Saknas i Tidöavtalet');
  });
  it('works for another agreement name', () => {
    expect(agreementOutcomeLabel('included', fictional)).toBe('Med i Januariavtalet');
    expect(agreementOutcomeLabel('contradicted', fictional)).toBe('Motsägs av Januariavtalet');
    expect(agreementOutcomeLabel('not_addressed', fictional)).toBe('Saknas i Januariavtalet');
  });
  it('falls back to the long title without a shortTitle', () => {
    expect(agreementName({ title: 'Lång titel' })).toBe('Lång titel');
  });
});

describe('sourceSchema', () => {
  const src = {
    id: 'tidoavtalet',
    title: 'Tidöavtalet: Överenskommelse för Sverige',
    shortTitle: 'Tidöavtalet',
    kind: 'government_agreement',
    parties: ['M', 'KD', 'L', 'SD'],
    date: '2022-10-14',
    url: 'https://example.com/a.pdf',
    archive: 'https://web.archive.org/web/2022/https://example.com/a.pdf',
  };
  it('accepts a valid source', () => {
    expect(sourceSchema.safeParse(src).success).toBe(true);
  });
  it('requires shortTitle for government agreements only', () => {
    const { shortTitle: _omit, ...without } = src;
    expect(sourceSchema.safeParse(without).success).toBe(false);
    expect(sourceSchema.safeParse({ ...without, kind: 'manifesto' }).success).toBe(true);
  });
  it('accepts an optional urlDeadAsOf date and rejects a malformed one', () => {
    expect(sourceSchema.safeParse({ ...src, urlDeadAsOf: '2026-10-28' }).success).toBe(true);
    expect(sourceSchema.safeParse({ ...src, urlDeadAsOf: 'yesterday' }).success).toBe(false);
  });
  it('rejects bad kind, date and url', () => {
    expect(sourceSchema.safeParse({ ...src, kind: 'news' }).success).toBe(false);
    expect(sourceSchema.safeParse({ ...src, date: '14/10/2022' }).success).toBe(false);
    expect(sourceSchema.safeParse({ ...src, url: 'not a url' }).success).toBe(false);
    expect(sourceSchema.safeParse({ ...src, url: 'javascript:alert(1)' }).success).toBe(false);
    expect(sourceSchema.safeParse({ ...src, archive: 'data:text/html,x' }).success).toBe(false);
  });
});

describe('sourceRefSchema', () => {
  it('accepts id with optional page and quote', () => {
    expect(sourceRefSchema.safeParse({ id: 'tidoavtalet' }).success).toBe(true);
    expect(sourceRefSchema.safeParse({ id: 'tidoavtalet', page: 3, quote: 'x' }).success).toBe(
      true,
    );
  });
  it('rejects bad slug and non-positive page', () => {
    expect(sourceRefSchema.safeParse({ id: 'Bad Id' }).success).toBe(false);
    expect(sourceRefSchema.safeParse({ id: 'a', page: 0 }).success).toBe(false);
  });
});

describe('budget decisions', () => {
  const bet = (budget_decision?: object, relevance = 'full') => ({
    kind: 'bet',
    dok_id: 'HA01X1',
    designation: 'Bet. 2022/23:X1',
    title: 'Budget',
    date: '2022-12-15',
    url: 'https://data.riksdagen.se/dokument/HA01X1.html',
    relevance,
    ...(budget_decision && { budget_decision }),
  });
  const sfs = (relevance: 'full' | 'partial') => ({
    kind: 'sfs',
    dok_id: 'sfs-2024-710',
    designation: 'SFS 2024:710',
    title: 'Lag',
    date: '2024-11-07',
    url: 'https://svenskforfattningssamling.se/doc/2024710.html',
    relevance,
  });
  const decision = (covers: string, rest?: string[]) => ({
    promise_quote: 'mer resurser',
    decision_quote: 'anslaget ökas med 299 miljoner kronor',
    covers,
    ...(rest && { rest }),
  });
  const promise = (value: string, evidence: object[], over: object = {}) => ({
    id: 'x-tullen',
    term: '2022-2026',
    title: 'Tull',
    description: 'Mer resurser och befogenheter.',
    source: { id: 'valmanifest-2022-m' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'budget',
    area: 'Kriminalpolitik',
    verdict: { value, assessedBy: 'ai', reasoning: 'Beslutat.', date: '2026-12-27' },
    evidence,
    ...over,
  });
  const ok = (p: object) => promiseSchema.safeParse(p).success;

  it('gives fulfilled when the decision covers the whole promise', () => {
    expect(ok(promise('fulfilled', [bet(decision('whole'))]))).toBe(true);
    expect(ok(promise('in_progress', [bet(decision('part'))]))).toBe(true);
  });

  it('gives fulfilled with a partial law that delivers the rest', () => {
    const money = bet(decision('money', ['SFS 2024:710']));
    expect(ok(promise('fulfilled', [money, sfs('partial')]))).toBe(true);
    // the named law has to be on the promise
    expect(ok(promise('fulfilled', [money]))).toBe(false);
    expect(ok(promise('partially_fulfilled', [money]))).toBe(true);
  });

  it('gives only partially_fulfilled for a part', () => {
    expect(ok(promise('partially_fulfilled', [bet(decision('part'))]))).toBe(true);
    expect(ok(promise('fulfilled', [bet(decision('part'))]))).toBe(false);
  });

  it('never gives fulfilled from a partial law alone', () => {
    expect(ok(promise('partially_fulfilled', [sfs('partial')]))).toBe(true);
    expect(ok(promise('fulfilled', [sfs('partial')]))).toBe(false);
    expect(ok(promise('fulfilled', [sfs('partial')], { type: 'legislative' }))).toBe(false);
    expect(ok(promise('fulfilled', [sfs('full')], { type: 'legislative' }))).toBe(true);
  });

  it('does not count a bet without a decision, or for an opposition promise', () => {
    expect(ok(promise('partially_fulfilled', [bet()]))).toBe(false);
    expect(ok(promise('fulfilled', [bet(decision('whole'))], { roles: { M: 'opposition' } }))).toBe(
      false,
    );
  });

  it('rejects a misplaced or malformed decision', () => {
    const invalid = [
      promise('unassessed', [bet(decision('whole'))], { type: 'legislative' }),
      promise('unassessed', [bet({ ...decision('whole'), promise_quote: 'fler poliser' })]),
      promise('unassessed', [bet({ ...decision('whole'), decision_quote: 'mer pengar' })]),
      promise('unassessed', [bet(decision('money'))]),
      promise('unassessed', [bet(decision('whole', ['SFS 2024:710']))]),
      promise('unassessed', [bet(decision('whole'), 'contradicts')]),
      promise('unassessed', [{ ...bet(decision('whole')), kind: 'prop' }]),
    ];
    for (const p of invalid) expect(ok(p)).toBe(false);
  });
});
