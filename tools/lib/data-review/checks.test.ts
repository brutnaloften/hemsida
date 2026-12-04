import { describe, expect, it } from 'vitest';
import type { DocumentStatus, RiksdagDocument, RiksdagReference } from '../riksdag.ts';
import { promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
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

// Built without re-running promiseSchema's checkVerdictEvidence refinement: these checks must
// work on exactly the files PR #326 produced, several of which an evidence/verdict consistency
// rule would itself reject (that is the point — this is a safety net below the schema).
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

function docStatus(
  doc: RiksdagDocument,
  references: readonly RiksdagReference[] = [],
): DocumentStatus {
  return {
    document: doc,
    references: [...references],
    committeeProposals: [],
    activities: [],
    notes: [],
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

  it('does not flag a new bet that is already decided', () => {
    const head = promise({
      evidence: [
        riksdagEvidence({ kind: 'bet', dok_id: 'HE01NU7', designation: 'Bet. 2026/27:NU7' }),
      ],
    });
    const docMeta: DocMeta = {
      HE01NU7: docStatus(document({ dok_id: 'HE01NU7', status: 'Klar' })),
    };
    expect(
      runPreflight(preflight({ head, docMeta })).filter(
        (f) => f.category === 'planned_not_decided',
      ),
    ).toHaveLength(0);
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
      B1: docStatus(document({ dok_id: 'B1', status: 'planerat' }), [
        reference({ ref_dok_id: 'P1' }),
      ]),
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
      B1: docStatus(document({ dok_id: 'B1', status: 'Klar' }), [reference({ ref_dok_id: 'P1' })]),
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

  it('does not flag the same sentence when the bet is actually decided', () => {
    const head = promise({
      evidence: [riksdagEvidence({ kind: 'bet', dok_id: 'B1', designation: 'Bet. 2026/27:NU7' })],
      verdict: {
        value: 'in_progress',
        reasoning: 'Riksdagen fattade beslut om NU7.',
        date: '2026-12-01',
        history: [],
      },
    });
    const docMeta: DocMeta = { B1: docStatus(document({ dok_id: 'B1', status: 'Klar' })) };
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
  it('hard-flags a verdict set to broken', () => {
    const head = promise({
      verdict: { value: 'broken', reasoning: 'x', date: '2026-12-01', history: [] },
    });
    expect(runPreflight(preflight({ head }))).toContainEqual(
      expect.objectContaining({ category: 'other_rule_violation', severity: 'hard' }),
    );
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
