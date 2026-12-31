import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDecision } from '../decisions.ts';
import type { DocumentStatus, RiksdagDocument, RiksdagReference } from '../riksdag.ts';
import { motionSchema, promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
import { runPreflight, runPrChecks, type DocMeta, type PreflightInput } from './checks.ts';

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const unassessed = promiseSchema.parse({
  id: 'val2026-x',
  term: '2026-2030',
  title: 'X',
  description: 'X',
  source: { id: 'val2026' },
  parties: ['C'],
  roles: { C: 'government' },
  type: 'legislative',
  area: 'Arbetsmarknad',
  verdict: { value: 'unassessed', reasoning: '', date: '2026-11-01', history: [] },
});

// Built without re-running promiseSchema's checkVerdictEvidence refinement. All 55 of PR #326's
// own head files do parse against that refinement; a few fixtures below (an in_progress bet with
// no dir/sou/ds/prop, a fulfilled/in_progress verdict with no evidence at all) are deliberately
// evidence-light because the check under test does not read the verdict/evidence combination the
// schema would reject, and real files never reach these checks until after they already parse.
function promise(overrides: Partial<PromiseRecord>): PromiseRecord {
  return { ...unassessed, ...overrides } as PromiseRecord;
}

function riksdagEvidence(over: Partial<Evidence> & { kind: string; dok_id: string }): Evidence {
  return {
    designation: `Doc ${over.dok_id}`,
    title: `Title ${over.dok_id}`,
    date: '2026-11-01',
    url: `https://data.riksdagen.se/dokument/${over.dok_id}.html`,
    relevance: 'full',
    note: null,
    ...over,
  } as Evidence;
}

function document(
  over: Partial<RiksdagDocument> & { dok_id: string; status: string },
): RiksdagDocument {
  return {
    doktyp: 'bet',
    subtyp: '',
    rm: '2026/27',
    beteckning: 'X1',
    nummer: 'X1',
    datum: '2026-11-01',
    publicerad: '2026-11-01 10:00:00',
    titel: `Title ${over.dok_id}`,
    organ: 'X',
    dokument_url_html: `https://data.riksdagen.se/dokument/${over.dok_id}.html`,
    dokumentstatus_url_xml: `https://data.riksdagen.se/dokumentstatus/${over.dok_id}.xml`,
    ...over,
  };
}

function reference(over: Partial<RiksdagReference> & { ref_dok_id: string }): RiksdagReference {
  return {
    referenstyp: 'behandlar',
    ref_dok_typ: 'prop',
    ref_dok_subtyp: '',
    ref_dok_rm: '2026/27',
    ref_dok_bet: '1',
    ref_dok_titel: 'Title',
    ...over,
  };
}

/**
 * `decided: true` adds the one real decision signal `checks.ts`'s `isDecided` trusts (same signal
 * as `tools/lib/decided-by.ts`'s `isBetDecided`): an `rdbeslut` dokuppgift note with non-empty
 * text. `notes`/`activities` let a test supply other, untrusted signals directly (`beslutdatumtid`,
 * a `BES` activity) to prove they do NOT count on their own. A `status` string like `Klar` or
 * `Webbpublicering` is never a decision signal either — it just means the document text is
 * published, which can happen before a vote.
 */
function docStatus(
  doc: RiksdagDocument,
  options: {
    references?: readonly RiksdagReference[];
    decided?: boolean;
    notes?: DocumentStatus['notes'];
    activities?: DocumentStatus['activities'];
  } = {},
): DocumentStatus {
  const { references = [], decided = false, notes = [], activities = [] } = options;
  return {
    document: doc,
    references: [...references],
    committeeProposals: [],
    activities: [...activities],
    notes: decided
      ? [...notes, { kod: 'rdbeslut', text: 'Kammaren biföll utskottets förslag.' }]
      : [...notes],
  };
}

function preflight(over: Partial<PreflightInput>): PreflightInput {
  return {
    path: 'src/data/2026-2030/promises/val2026-x.json',
    base: unassessed,
    head: unassessed,
    docMeta: {},
    ...over,
  };
}

// ---------------------------------------------------------------------------
// outcome_type_rule
// ---------------------------------------------------------------------------

describe('outcome_type_rule', () => {
  // PR #326 C4: an outcome promise promoted to in_progress on a budget chapter alone.
  it('flags an outcome promise promoted with no statistic evidence', () => {
    const head = promise({
      type: 'outcome',
      evidence: [riksdagEvidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:1' })],
      verdict: {
        value: 'in_progress',
        reasoning: 'Prop. 2026/27:1 anslår medel.',
        date: '2026-12-01',
        history: [],
      },
    });
    const findings = runPreflight(preflight({ base: promise({ type: 'outcome' }), head }));
    expect(findings).toContainEqual(
      expect.objectContaining({ category: 'outcome_type_rule', severity: 'hard' }),
    );
  });

  it('does not flag an outcome promise promoted with statistic evidence', () => {
    const head = promise({
      type: 'outcome',
      evidence: [
        riksdagEvidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:1' }),
        {
          kind: 'statistic',
          series: 'polisanstallda',
          baseline: { period: '2022', v: 1 },
          latest: { period: '2025', v: 2 },
          target: { type: 'direction', op: 'up' },
          relevance: 'full',
          date: '2026-06-01',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        reasoning: 'Fler poliser.',
        date: '2026-12-01',
        history: [],
      },
    });
    const findings = runPreflight(preflight({ base: promise({ type: 'outcome' }), head }));
    expect(findings.filter((f) => f.category === 'outcome_type_rule')).toHaveLength(0);
  });

  it('does not flag when the promise was already in_progress before this run', () => {
    const base = promise({
      type: 'outcome',
      verdict: { value: 'in_progress', reasoning: 'x', date: '2026-01-01', history: [] },
    });
    const head = promise({
      type: 'outcome',
      verdict: { value: 'in_progress', reasoning: 'x', date: '2026-01-01', history: [] },
    });
    expect(
      runPreflight(preflight({ base, head })).filter((f) => f.category === 'outcome_type_rule'),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// planned_not_decided
// ---------------------------------------------------------------------------

describe('planned_not_decided', () => {
  // PR #326 C1: Bet. 2026/27:NU7 was still `planerat` but cited as a decision.
  it('hard-flags a new bet whose live status is planerat', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({ kind: 'bet', dok_id: 'HE01NU7', designation: 'Bet. 2026/27:NU7' }),
      ],
    });
    const docMeta: DocMeta = {
      HE01NU7: docStatus(document({ dok_id: 'HE01NU7', status: 'planerat' })),
    };
    const findings = runPreflight(preflight({ head, docMeta }));
    expect(findings).toContainEqual(
      expect.objectContaining({ category: 'planned_not_decided', severity: 'hard' }),
    );
  });

  // The decision signal is the real dokuppgift/dokaktivitet data (isDecided), never the `status`
  // string: a bet printed but not yet voted on can carry `Webbpublicering` or even `Klar` while
  // still undecided (NU7, decision scheduled 2026-12-16, will hit exactly this window).
  it('hard-flags a new bet with no decision signal even when status looks final', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({ kind: 'bet', dok_id: 'HE01NU7', designation: 'Bet. 2026/27:NU7' }),
      ],
    });
    const docMeta: DocMeta = {
      HE01NU7: docStatus(document({ dok_id: 'HE01NU7', status: 'Webbpublicering' })),
    };
    const findings = runPreflight(preflight({ head, docMeta }));
    expect(findings).toContainEqual(
      expect.objectContaining({ category: 'planned_not_decided', severity: 'hard' }),
    );
  });

  it('does not flag a new bet that carries a real decision signal', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({ kind: 'bet', dok_id: 'HE01NU7', designation: 'Bet. 2026/27:NU7' }),
      ],
    });
    const docMeta: DocMeta = {
      HE01NU7: docStatus(document({ dok_id: 'HE01NU7', status: 'Klar' }), { decided: true }),
    };
    expect(
      runPreflight(preflight({ head, docMeta })).filter(
        (f) => f.category === 'planned_not_decided',
      ),
    ).toHaveLength(0);
  });

  // Code-reviewer round 2 on PR #329: `beslutdatumtid` looks like the obvious decision signal (it
  // is literally the decision date/time) but a live-cache check found it can be recorded several
  // days before the actual vote, and a BES activity marked `inträffat` was separately found with
  // no `rdbeslut` (HD01UU5) — neither is trusted on its own (same reasoning as
  // tools/lib/decided-by.ts's isBetDecided, which keys on rdbeslut only).
  it('still hard-flags a bet with only beslutdatumtid and a completed BES activity', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({ kind: 'bet', dok_id: 'HE01NU7', designation: 'Bet. 2026/27:NU7' }),
      ],
    });
    const docMeta: DocMeta = {
      HE01NU7: docStatus(document({ dok_id: 'HE01NU7', status: 'Klar' }), {
        notes: [{ kod: 'beslutdatumtid', text: '2026-12-16 09:00' }],
        activities: [
          { kod: 'BES', namn: 'Beslut', datum: '2026-12-16', status: 'inträffat', ordning: '1' },
        ],
      }),
    };
    const findings = runPreflight(preflight({ head, docMeta }));
    expect(findings).toContainEqual(
      expect.objectContaining({ category: 'planned_not_decided', severity: 'hard' }),
    );
  });

  it('attention-flags a new bet with no live status given', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({ kind: 'bet', dok_id: 'HE01NU7', designation: 'Bet. 2026/27:NU7' }),
      ],
    });
    const findings = runPreflight(preflight({ head }));
    expect(findings).toContainEqual(
      expect.objectContaining({ category: 'planned_not_decided', severity: 'attention' }),
    );
  });

  it('does not flag a bet already present on base (not new)', () => {
    const bet = riksdagEvidence({
      kind: 'bet',
      dok_id: 'HE01NU7',
      designation: 'Bet. 2026/27:NU7',
    });
    const base = promise({ evidence: [bet] });
    const head = promise({ evidence: [bet] });
    const docMeta: DocMeta = {
      HE01NU7: docStatus(document({ dok_id: 'HE01NU7', status: 'planerat' })),
    };
    expect(
      runPreflight(preflight({ base, head, docMeta })).filter(
        (f) => f.category === 'planned_not_decided',
      ),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// date_inconsistency
// ---------------------------------------------------------------------------

describe('date_inconsistency', () => {
  // PR #326 C1: Bet. 2026/27:CU6 dated a month before the Prop. it behandlar.
  it('flags a new bet dated before the proposition it handles', () => {
    const prop = riksdagEvidence({
      kind: 'prop',
      dok_id: 'P1',
      designation: 'Prop. 2026/27:21',
      date: '2026-11-24',
    });
    const bet = riksdagEvidence({
      kind: 'bet',
      dok_id: 'B1',
      designation: 'Bet. 2026/27:CU6',
      date: '2026-10-23',
    });
    const head = promise({ evidence: [prop, bet] });
    const docMeta: DocMeta = {
      B1: docStatus(document({ dok_id: 'B1', status: 'planerat' }), {
        references: [reference({ ref_dok_id: 'P1' })],
      }),
    };
    const findings = runPreflight(preflight({ head, docMeta }));
    expect(findings).toContainEqual(expect.objectContaining({ category: 'date_inconsistency' }));
  });

  it('does not flag a new bet dated after the proposition it handles', () => {
    const prop = riksdagEvidence({
      kind: 'prop',
      dok_id: 'P1',
      designation: 'Prop. 2026/27:21',
      date: '2026-11-24',
    });
    const bet = riksdagEvidence({
      kind: 'bet',
      dok_id: 'B1',
      designation: 'Bet. 2026/27:CU6',
      date: '2026-12-01',
    });
    const head = promise({ evidence: [prop, bet] });
    const docMeta: DocMeta = {
      B1: docStatus(document({ dok_id: 'B1', status: 'Klar' }), {
        references: [reference({ ref_dok_id: 'P1' })],
        decided: true,
      }),
    };
    expect(
      runPreflight(preflight({ head, docMeta })).filter((f) => f.category === 'date_inconsistency'),
    ).toHaveLength(0);
  });

  it('flags a new SOU/Ds dated 1 January as a placeholder', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({
          kind: 'sou',
          dok_id: 'S1',
          designation: 'SOU 2026:67',
          date: '2026-01-01',
        }),
      ],
    });
    const findings = runPreflight(preflight({ head }));
    expect(findings).toContainEqual(expect.objectContaining({ category: 'date_inconsistency' }));
  });

  it('does not flag a SOU dated on a real-looking date', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({
          kind: 'sou',
          dok_id: 'S1',
          designation: 'SOU 2026:67',
          date: '2026-03-14',
        }),
      ],
    });
    expect(
      runPreflight(preflight({ head })).filter((f) => f.category === 'date_inconsistency'),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// false_decision_claim
// ---------------------------------------------------------------------------

describe('false_decision_claim', () => {
  it('flags "riksdagen fattade beslut" when the only bet is still planerat', () => {
    const head = promise({
      evidence: [riksdagEvidence({ kind: 'bet', dok_id: 'B1', designation: 'Bet. 2026/27:NU7' })],
      verdict: {
        value: 'in_progress',
        reasoning: 'Riksdagen fattade beslut om NU7.',
        date: '2026-12-01',
        history: [],
      },
    });
    const docMeta: DocMeta = { B1: docStatus(document({ dok_id: 'B1', status: 'planerat' })) };
    const findings = runPreflight(preflight({ head, docMeta }));
    expect(findings).toContainEqual(expect.objectContaining({ category: 'false_decision_claim' }));
  });

  it('flags the same sentence when the bet has no decision signal, even with a final-looking status', () => {
    const head = promise({
      evidence: [riksdagEvidence({ kind: 'bet', dok_id: 'B1', designation: 'Bet. 2026/27:NU7' })],
      verdict: {
        value: 'in_progress',
        reasoning: 'Riksdagen fattade beslut om NU7.',
        date: '2026-12-01',
        history: [],
      },
    });
    const docMeta: DocMeta = {
      B1: docStatus(document({ dok_id: 'B1', status: 'Webbpublicering' })),
    };
    const findings = runPreflight(preflight({ head, docMeta }));
    expect(findings).toContainEqual(expect.objectContaining({ category: 'false_decision_claim' }));
  });

  it('does not flag the same sentence when the bet carries a real decision signal', () => {
    const head = promise({
      evidence: [riksdagEvidence({ kind: 'bet', dok_id: 'B1', designation: 'Bet. 2026/27:NU7' })],
      verdict: {
        value: 'in_progress',
        reasoning: 'Riksdagen fattade beslut om NU7.',
        date: '2026-12-01',
        history: [],
      },
    });
    const docMeta: DocMeta = {
      B1: docStatus(document({ dok_id: 'B1', status: 'Klar' }), { decided: true }),
    };
    expect(
      runPreflight(preflight({ head, docMeta })).filter(
        (f) => f.category === 'false_decision_claim',
      ),
    ).toHaveLength(0);
  });

  it('does not flag reasoning that makes no decision claim', () => {
    const head = promise({
      verdict: { value: 'unassessed', reasoning: '', date: '2026-12-01', history: [] },
    });
    expect(
      runPreflight(preflight({ head })).filter((f) => f.category === 'false_decision_claim'),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// continuing_budget_line
// ---------------------------------------------------------------------------

describe('continuing_budget_line', () => {
  // PR #326 C4: about 30 promotions rested on a single Prop. 2026/27:1 chapter and nothing else.
  it('flags a promotion resting only on a lone Prop. YYYY/YY:1 chapter', () => {
    const head = promise({
      evidence: [riksdagEvidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:1' })],
      verdict: {
        value: 'in_progress',
        reasoning: 'Anslaget fortsätter.',
        date: '2026-12-01',
        history: [],
      },
    });
    const findings = runPreflight(preflight({ head }));
    expect(findings).toContainEqual(
      expect.objectContaining({ category: 'continuing_budget_line' }),
    );
  });

  it('does not flag a promotion that also has a dedicated non-budget-chapter entry', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:1' }),
        riksdagEvidence({ kind: 'dir', dok_id: 'D1', designation: 'Dir. 2026:12' }),
      ],
      verdict: {
        value: 'in_progress',
        reasoning: 'Ny utredning tillsatt.',
        date: '2026-12-01',
        history: [],
      },
    });
    expect(
      runPreflight(preflight({ head })).filter((f) => f.category === 'continuing_budget_line'),
    ).toHaveLength(0);
  });

  it('does not flag when the verdict was not newly promoted', () => {
    const verdict = {
      value: 'in_progress' as const,
      reasoning: 'x',
      date: '2026-01-01',
      history: [],
    };
    const evidence = [
      riksdagEvidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:1' }),
    ];
    const base = promise({ evidence, verdict });
    const head = promise({ evidence, verdict });
    expect(
      runPreflight(preflight({ base, head })).filter(
        (f) => f.category === 'continuing_budget_line',
      ),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// unit_error
// ---------------------------------------------------------------------------

describe('unit_error', () => {
  // PR #326 C3: "1,445 miljoner kronor" for 1 445 MSEK, a 1000x Swedish-notation error.
  it('flags a Swedish-notation 1000x unit error', () => {
    const head = promise({
      verdict: {
        value: 'in_progress',
        reasoning: 'Totalt 1,445 miljoner kronor.',
        date: '2026-12-01',
        history: [],
      },
    });
    expect(runPreflight(preflight({ head }))).toContainEqual(
      expect.objectContaining({ category: 'unit_error' }),
    );
  });

  it('does not flag a correctly grouped amount', () => {
    const head = promise({
      verdict: {
        value: 'in_progress',
        reasoning: 'Totalt 1 445 miljoner kronor.',
        date: '2026-12-01',
        history: [],
      },
    });
    expect(
      runPreflight(preflight({ head })).filter((f) => f.category === 'unit_error'),
    ).toHaveLength(0);
  });

  // val2026-mp-robust-livsmedelsforsorjning.json (from the PR #326 replay): "1,445 miljarder" is
  // genuinely correct (1.445 miljarder = 1 445 MSEK). Swedish "," is the DECIMAL separator, so a
  // number shaped this way is not by itself wrong at the "miljard" scale; the check only flags
  // "miljoner" (where the PR #326 figures were actually wrong) and never claims a confirmed error.
  it('does not flag a correct "N,NNN miljarder" amount', () => {
    const head = promise({
      verdict: {
        value: 'in_progress',
        reasoning: 'Totalt 1,445 miljarder kronor.',
        date: '2026-12-01',
        history: [],
      },
    });
    expect(
      runPreflight(preflight({ head })).filter((f) => f.category === 'unit_error'),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// false_absence_claim
// ---------------------------------------------------------------------------

describe('false_absence_claim', () => {
  // PR #326 C2: "urskogar inte nämns särskilt" slipped past the write-reasoning validator.
  it('flags the reversed word order "inte nämns"', () => {
    const head = promise({
      verdict: {
        value: 'in_progress',
        reasoning: 'Urskogar inte nämns särskilt.',
        date: '2026-12-01',
        history: [],
      },
    });
    expect(runPreflight(preflight({ head }))).toContainEqual(
      expect.objectContaining({ category: 'false_absence_claim' }),
    );
  });

  it('does not flag a sentence that mentions the topic without denying it', () => {
    const head = promise({
      verdict: {
        value: 'in_progress',
        reasoning: 'Urskog nämns på två ställen i texten.',
        date: '2026-12-01',
        history: [],
      },
    });
    expect(
      runPreflight(preflight({ head })).filter((f) => f.category === 'false_absence_claim'),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// transitions (other_rule_violation)
// ---------------------------------------------------------------------------

describe('transition flags', () => {
  it('hard-flags a verdict set to broken without a contradicts entry for the act', () => {
    const head = promise({
      verdict: { value: 'broken', reasoning: 'x', date: '2026-12-01', history: [] },
    });
    expect(runPreflight(preflight({ head }))).toContainEqual(
      expect.objectContaining({ category: 'unsupported_broken', severity: 'hard' }),
    );
  });

  it('asks the reviewer to check a new broken strictly when a contrary act is attached (hemsida-fu6g)', () => {
    const act = {
      kind: 'bet' as const,
      dok_id: 'HE01KU9',
      designation: 'Bet. 2026/27:KU9',
      title: 'Grundlag',
      date: '2026-11-05',
      url: 'https://data.riksdagen.se/dokument/HE01KU9.html',
      relevance: 'contradicts' as const,
      note: null,
      votes: { C: 'yes' as const },
      vote_point: { punkt: '1', rubrik: 'Vilande förslag', votering_id: 'V1' },
    };
    const head = promise({
      verdict: { value: 'broken', reasoning: 'x', date: '2026-12-01', history: [] },
      evidence: [act],
    });
    const findings = runPreflight(preflight({ head }));
    expect(findings).toContainEqual(
      expect.objectContaining({
        category: 'unsupported_broken',
        severity: 'attention',
        designation: 'Bet. 2026/27:KU9',
      }),
    );
    expect(findings.some((f) => f.severity === 'hard')).toBe(false);
    // An unchanged broken verdict is not re-flagged.
    expect(
      runPreflight(preflight({ base: head, head })).some(
        (f) => f.category === 'unsupported_broken',
      ),
    ).toBe(false);
  });

  it('still hard-flags a verdict set to unfulfilled or abandoned', () => {
    for (const value of ['unfulfilled', 'abandoned'] as const) {
      const head = promise({ verdict: { value, reasoning: 'x', date: '2026-12-01', history: [] } });
      expect(runPreflight(preflight({ head })), value).toContainEqual(
        expect.objectContaining({ category: 'other_rule_violation', severity: 'hard' }),
      );
    }
  });

  it('hard-flags a downgrade from fulfilled to in_progress', () => {
    const base = promise({
      verdict: { value: 'fulfilled', reasoning: 'x', date: '2026-01-01', history: [] },
    });
    const head = promise({
      verdict: { value: 'in_progress', reasoning: 'x', date: '2026-12-01', history: [] },
    });
    expect(runPreflight(preflight({ base, head }))).toContainEqual(
      expect.objectContaining({ category: 'other_rule_violation', severity: 'hard' }),
    );
  });

  it('does not flag an ordinary promotion', () => {
    const head = promise({
      verdict: { value: 'in_progress', reasoning: 'x', date: '2026-12-01', history: [] },
    });
    expect(
      runPreflight(preflight({ head })).filter((f) => f.category === 'other_rule_violation'),
    ).toHaveLength(0);
  });

  // D-7 asks for "any downgrade vs base", not just a drop from the fulfilled tier. apply-links'
  // own isDowngrade only guards fulfilled/partially_fulfilled, so a silent in_progress ->
  // unassessed demotion (e.g. a run that lacks the judgements behind an earlier promotion) must
  // still be caught here.
  it('hard-flags a demotion from in_progress to unassessed', () => {
    const base = promise({
      verdict: { value: 'in_progress', reasoning: 'x', date: '2026-01-01', history: [] },
    });
    const head = promise({
      verdict: { value: 'unassessed', reasoning: '', date: '2026-12-01', history: [] },
    });
    expect(runPreflight(preflight({ base, head }))).toContainEqual(
      expect.objectContaining({ category: 'other_rule_violation', severity: 'hard' }),
    );
  });

  it('hard-flags a demotion from in_progress to no_evidence', () => {
    const base = promise({
      verdict: { value: 'in_progress', reasoning: 'x', date: '2026-01-01', history: [] },
    });
    const head = promise({
      verdict: { value: 'no_evidence', reasoning: '', date: '2026-12-01', history: [] },
    });
    expect(runPreflight(preflight({ base, head }))).toContainEqual(
      expect.objectContaining({ category: 'other_rule_violation', severity: 'hard' }),
    );
  });
});

// ---------------------------------------------------------------------------
// PR-level checks
// ---------------------------------------------------------------------------

describe('runPrChecks: staging guard', () => {
  it('flags a path outside the allow-list', () => {
    const findings = runPrChecks({
      changedPaths: ['tools/out/riksdag-text/foo.json'],
      term: '2026-2030',
    });
    expect(findings).toContainEqual(expect.objectContaining({ category: 'other_rule_violation' }));
  });

  it('does not flag only promise files and freshness.json', () => {
    const findings = runPrChecks({
      changedPaths: ['src/data/2026-2030/promises/val2026-x.json', 'src/data/freshness.json'],
      term: '2026-2030',
    });
    expect(findings).toHaveLength(0);
  });
});

describe('runPrChecks: freshness.json', () => {
  const base = {
    datasets: {
      'riksdag-2026-2030': { fetchedAt: '2026-12-03', latestPeriod: '2026-11-19' },
      budget: { fetchedAt: '2026-10-28', latestPeriod: '2025' },
    },
  };

  it('does not flag the run dataset moving its own fetchedAt/latestPeriod forward', () => {
    const head = {
      datasets: {
        'riksdag-2026-2030': { fetchedAt: '2026-12-04', latestPeriod: '2026-11-26' },
        budget: base.datasets.budget,
      },
    };
    const findings = runPrChecks({
      changedPaths: [],
      term: '2026-2030',
      freshness: { base, head },
    });
    expect(findings).toHaveLength(0);
  });

  it('flags latestPeriod moving backwards', () => {
    const head = {
      datasets: {
        'riksdag-2026-2030': { fetchedAt: '2026-12-04', latestPeriod: '2026-10-01' },
        budget: base.datasets.budget,
      },
    };
    const findings = runPrChecks({
      changedPaths: [],
      term: '2026-2030',
      freshness: { base, head },
    });
    expect(findings).toContainEqual(expect.objectContaining({ category: 'other_rule_violation' }));
  });

  it('flags a different dataset being touched', () => {
    const head = {
      datasets: {
        'riksdag-2026-2030': base.datasets['riksdag-2026-2030'],
        budget: { fetchedAt: '2026-12-04', latestPeriod: '2026' },
      },
    };
    const findings = runPrChecks({
      changedPaths: [],
      term: '2026-2030',
      freshness: { base, head },
    });
    expect(findings).toContainEqual(expect.objectContaining({ category: 'other_rule_violation' }));
  });
});

describe('runPrChecks: reasoning-pending.json', () => {
  it('does not flag a clean array of known ids', () => {
    const findings = runPrChecks({
      changedPaths: [],
      term: '2026-2030',
      reasoningPending: { content: ['val2026-a'], knownIds: new Set(['val2026-a', 'val2026-b']) },
    });
    expect(findings).toHaveLength(0);
  });

  it('flags an id that does not exist', () => {
    const findings = runPrChecks({
      changedPaths: [],
      term: '2026-2030',
      reasoningPending: { content: ['val2026-ghost'], knownIds: new Set(['val2026-a']) },
    });
    expect(findings).toContainEqual(expect.objectContaining({ category: 'other_rule_violation' }));
  });

  it('flags content that does not parse as a string array', () => {
    const findings = runPrChecks({
      changedPaths: [],
      term: '2026-2030',
      reasoningPending: { content: { oops: true }, knownIds: new Set() },
    });
    expect(findings).toContainEqual(expect.objectContaining({ category: 'other_rule_violation' }));
  });
});

describe('runPrChecks: sfs-considered-laws.json (hemsida-8acj)', () => {
  const run = (base: unknown, head: unknown) =>
    runPrChecks({
      changedPaths: ['src/data/2026-2030/sfs-considered-laws.json'],
      term: '2026-2030',
      consideredLaws: { base, head },
    });

  it('allows the ledger path and a ledger that only grows', () => {
    expect(run(['sfs-1'], ['sfs-1', 'sfs-2'])).toHaveLength(0);
    expect(run([], ['sfs-1'])).toHaveLength(0);
  });

  it('flags a ledger that drops a law or does not parse as a string array', () => {
    expect(run(['sfs-1', 'sfs-2'], ['sfs-2'])).toContainEqual(
      expect.objectContaining({ category: 'other_rule_violation' }),
    );
    expect(run([], { laws: [] })).toContainEqual(
      expect.objectContaining({ category: 'other_rule_violation' }),
    );
  });
});

describe('decision month (hemsida-vq7f)', () => {
  const head = promise({
    evidence: [riksdagEvidence({ kind: 'bet', dok_id: 'B1', date: '2026-05-28' })],
    verdict: {
      value: 'in_progress',
      reasoning: 'Riksdagen beslutade i maj 2026 att införa ett stöd.',
      date: '2026-12-01',
      history: [],
    },
  });
  const decidedOn = (datum: string) => ({
    B1: docStatus(document({ dok_id: 'B1', status: '' }), {
      decided: true,
      activities: [{ kod: 'BES', namn: '', datum, status: 'inträffat', ordning: '' }],
    }),
  });
  const monthFindings = (docMeta: DocMeta) =>
    runPreflight(preflight({ head, docMeta })).filter((f) => f.detail.includes('decided in'));

  it('flags a month the betänkande was not decided in', () => {
    expect(monthFindings(decidedOn('2026-06-15'))).toHaveLength(1);
    expect(monthFindings(decidedOn('2026-05-30'))).toEqual([]);
  });

  it('stays quiet when the decision date is unknown', () => {
    expect(monthFindings({})).toEqual([]);
  });
});

describe('runPrChecks: decision files', () => {
  const xml = readFileSync(new URL('../fixtures/decisions/hb01mju5.xml', import.meta.url), 'utf8');
  const decision = {
    ...parseDecision(xml)!,
    laws: [{ sfs: '2023:738', title: 'Lag', base_sfs: '2017:1201', in_force: null }],
  };
  const path = 'src/data/2022-2026/decisions/2023-24-mju5.json';
  const text = JSON.stringify(decision);
  const check = (head: string | undefined, base: string | undefined = text, at = path) =>
    runPrChecks({
      changedPaths: [at],
      term: '',
      decisions: [{ path: at, base, head }],
    }).map((f) => f.detail);

  it('accepts a new and an unchanged file', () => {
    expect(check(text, undefined)).toEqual([]);
    expect(check(text)).toEqual([]);
  });

  it.each([
    ['points', { points: decision.points.slice(1), main_point: null }],
    ['motions', { motions: [] }],
    ['proposals', { proposals: [] }],
    ['summary', { summary: [] }],
    ['the vote of point', { points: decision.points.map(({ vote: _, ...p }) => p) }],
    [
      'the winner of point',
      {
        points: decision.points.map(({ reservation: _, ...p }) => ({
          ...p,
          winner: 'unknown' as const,
        })),
      },
    ],
    ['outcome adopted', { outcome: 'other' as const }],
  ])('rejects a file that lost %s', (what, change) => {
    expect(check(JSON.stringify({ ...decision, ...change }))).toEqual([
      expect.stringContaining(what),
    ]);
  });

  it('rejects a deleted, broken, misfiled or law-dropping file', () => {
    expect(check(undefined)).toEqual([expect.stringContaining('was deleted')]);
    expect(check('{')).toEqual([expect.stringContaining('not valid JSON')]);
    expect(check('{}')).toEqual([expect.stringContaining('decision schema')]);
    expect(check(text, text, 'src/data/2026-2030/decisions/2023-24-mju5.json')).toEqual([
      expect.stringContaining('does not match'),
    ]);
    expect(check(JSON.stringify({ ...decision, laws: [] }))).toEqual([
      expect.stringContaining('dropped law(s) 2023:738'),
    ]);
  });
});

describe('motion file checks', () => {
  const motion = motionSchema.parse({
    id: '2023-24-2761',
    term: '2022-2026',
    dok_id: 'HB022761',
    rm: '2023/24',
    number: '2761',
    kind: 'committee',
    title: 'Motion',
    committee: 'MJU',
    filed: '2023-11-01',
    by: 'A (S)',
    signers: [{ name: 'A', party: 'S' }],
    answers: 'Proposition 2023/24:28',
    yrkanden: [
      {
        number: '1',
        text: 'Riksdagen avslår.',
        committee: 'Avslag',
        chamber: 'Avslag',
        report: '2023/24:MJU5',
        points: [{ punkt: 1, proposed: 'avslag' }],
      },
    ],
  });
  const path = 'src/data/2022-2026/motions/2023-24-2761.json';
  const text = JSON.stringify(motion);
  const check = (head: string | undefined, base: string | undefined = text, at = path) =>
    runPrChecks({
      changedPaths: [at],
      term: '',
      motions: [{ path: at, base, head }],
    }).map((f) => f.detail);
  const { points: _, ...yrkande } = motion.yrkanden[0]!;

  it('accepts a new and an unchanged file', () => {
    expect(check(text, undefined)).toEqual([]);
    expect(check(text)).toEqual([]);
  });

  it.each([
    ['yrkanden', { yrkanden: [] }],
    ['signers', { signers: [] }],
    ['answers', { answers: null }],
    ['committee', { committee: null }],
    ['chamber answers', { yrkanden: [{ ...motion.yrkanden[0]!, chamber: null }] }],
    ['report answers', { yrkanden: [{ ...motion.yrkanden[0]!, report: null }] }],
    ['points 1 -> 0', { yrkanden: [yrkande] }],
  ])('rejects a file that lost %s', (what, change) => {
    expect(check(JSON.stringify({ ...motion, ...change }))).toEqual([
      expect.stringContaining(what),
    ]);
  });

  it('rejects a deleted, broken or misfiled file', () => {
    expect(check(undefined)).toEqual([expect.stringContaining('was deleted')]);
    expect(check('{')).toEqual([expect.stringContaining('not valid JSON')]);
    expect(check('{}')).toEqual([expect.stringContaining('motion schema')]);
    const other = 'src/data/2026-2030/motions/2023-24-2761.json';
    expect(check(text, undefined, other)).toEqual([expect.stringContaining('does not match')]);
  });
});
