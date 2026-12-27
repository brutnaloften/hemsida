import { describe, expect, it } from 'vitest';
import { createFakeReasoningJudge, type ReasoningJudge } from '../write-reasoning.ts';
import { isRiksdagEvidence, promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
import {
  assertCandidateInvariants,
  buildCandidate,
  buildObjectionNotes,
  parseDesignation,
  type BuildCandidateInput,
} from './retry-candidate.ts';
import { EMPTY_HISTORY, buildReviewerRevertEntry, type VerdictHistoryFile } from './history.ts';
import type { KeptRelabelDocument, RelabelObjection, RelabelResult } from './types.ts';

const TODAY = '2026-12-05';
const TERM = '2026-2030';

function basePromise(overrides: Partial<PromiseRecord> = {}): PromiseRecord {
  return promiseSchema.parse({
    id: 'val2026-x',
    term: TERM,
    title: 'Bygg fler bostäder',
    description: 'Regeringen ska bygga fler bostäder i hela landet.',
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Bostäder och samhällsbyggnad',
    evidence: [],
    verdict: { value: 'unassessed', reasoning: '', date: TODAY, history: [] },
    ...overrides,
  }) as PromiseRecord;
}

function riksdagEvidence(e: {
  kind: string;
  dok_id: string;
  designation: string;
  relevance: 'full' | 'partial' | 'contradicts';
  date?: string;
}): Evidence {
  return {
    kind: e.kind,
    dok_id: e.dok_id,
    designation: e.designation,
    title: `Titel för ${e.dok_id}`,
    date: e.date ?? '2026-10-01',
    url: `https://data.riksdagen.se/dokument/${e.dok_id}.html`,
    relevance: e.relevance,
    note: null,
  } as Evidence;
}

const PROP = riksdagEvidence({
  kind: 'prop',
  dok_id: 'P1',
  designation: 'Prop. 2026/27:12',
  relevance: 'full',
  date: '2026-10-01',
});
const SOU = riksdagEvidence({
  kind: 'sou',
  dok_id: 'S1',
  designation: 'SOU 2026:5',
  relevance: 'full',
  date: '2026-09-01',
});

function kept(
  dokId: string,
  relevance: 'full' | 'partial',
  note = 'kept by relabel',
  confidence: 'high' | 'medium' | 'low' = 'high',
): KeptRelabelDocument {
  return { dok_id: dokId, relevance, stage: 'preparatory', confidence, note_en: note };
}

function relabel(overrides: Partial<RelabelResult> = {}): RelabelResult {
  return {
    kept: [],
    dropped: [],
    ignored: [],
    quote_failures: [],
    contradicts: [],
    duplicates: [],
    ...overrides,
  };
}

function fakeJudge(): ReasoningJudge {
  return createFakeReasoningJudge();
}

function input(overrides: Partial<BuildCandidateInput> = {}): BuildCandidateInput {
  return {
    base: basePromise(),
    head: basePromise({
      evidence: [PROP, SOU],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning:
          'En proposition och en utredning i riksdagens register visar att åtgärden pågår.',
        date: TODAY,
        history: [],
      },
    }),
    relabel: relabel({ kept: [kept('P1', 'full'), kept('S1', 'full')] }),
    textByDokId: {},
    history: EMPTY_HISTORY,
    today: TODAY,
    reasoningJudge: fakeJudge(),
    objections: [],
    term: TERM,
    ...overrides,
  };
}

function riksdagIds(p: PromiseRecord): string[] {
  return p.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id);
}

describe('buildCandidate reasoning prompt', () => {
  it('hemsida-jail: gives the writer the date the promise was made', async () => {
    let seenPrompt = '';
    const capturingJudge: ReasoningJudge = {
      kind: 'fake',
      async write(prompt, instructions) {
        seenPrompt = prompt;
        return (await fakeJudge().write(prompt, instructions)) as { reasoning: string };
      },
    };
    await buildCandidate(input({ reasoningJudge: capturingJudge, madeOn: '2022-10-14' }));
    expect(seenPrompt).toContain('Löftet gavs: 2022-10-14');
  });
});

describe('buildCandidate', () => {
  it('drops the prop, keeping a candidate in_progress backed by the sou alone with fresh reasoning', async () => {
    const outcome = await buildCandidate(
      input({
        relabel: relabel({
          kept: [kept('S1', 'full')],
          dropped: [{ dok_id: 'P1', reason: 'labelled no_match' }],
        }),
      }),
    );
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    expect(riksdagIds(outcome.record)).toEqual(['S1']);
    expect(outcome.record.verdict.value).toBe('in_progress');
    expect(outcome.record.verdict.reasoning).not.toBe('');
    expect(outcome.record.verdict.reasoning).not.toBe(input().head.verdict.reasoning);
    expect(outcome.dropped).toEqual([
      { dok_id: 'P1', designation: 'Prop. 2026/27:12', reason: 'labelled no_match' },
    ]);
  });

  it('dropping every document yields same_as_base', async () => {
    const outcome = await buildCandidate(
      input({
        relabel: relabel({
          kept: [],
          dropped: [
            { dok_id: 'P1', reason: 'labelled no_match' },
            { dok_id: 'S1', reason: 'labelled no_match' },
          ],
        }),
      }),
    );
    expect(outcome).toEqual({ kind: 'same_as_base' });
  });

  it('keeping every document unchanged, with a reasoning-category objection, yields a candidate with the same evidence and new reasoning', async () => {
    const objections: RelabelObjection[] = [
      {
        category: 'false_absence_claim',
        detail: 'the proposition does mention the topic',
        designation: 'Prop. 2026/27:12',
      },
    ];
    const theInput = input({ objections });
    const outcome = await buildCandidate(theInput);
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    expect(riksdagIds(outcome.record).sort()).toEqual(['P1', 'S1']);
    expect(outcome.record.verdict.value).toBe(theInput.head.verdict.value);
    expect(outcome.record.verdict.reasoning).not.toBe(theInput.head.verdict.reasoning);
  });

  it('a planned (undecided) bet kept by the relabel never enters evidence (decidedBets gate)', async () => {
    const undecidedBetXml =
      '<dokumentstatus><dokument><dok_id>B1</dok_id><doktyp>bet</doktyp></dokument></dokumentstatus>';
    const BET = riksdagEvidence({
      kind: 'bet',
      dok_id: 'B1',
      designation: 'Bet. 2026/27:CU1',
      relevance: 'full',
      date: '2026-10-15',
    });
    const outcome = await buildCandidate(
      input({
        head: basePromise({
          evidence: [PROP, SOU, BET],
          verdict: {
            value: 'in_progress',
            assessedBy: 'ai',
            reasoning: 'placeholder',
            date: TODAY,
            history: [],
          },
        }),
        relabel: relabel({ kept: [kept('P1', 'full'), kept('S1', 'full'), kept('B1', 'full')] }),
        textByDokId: { B1: undecidedBetXml },
      }),
    );
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    expect(riksdagIds(outcome.record)).not.toContain('B1');
    // The catch-all: B1 is in neither of the relabel's lists, yet must be reported.
    expect(outcome.dropped).toEqual([
      {
        dok_id: 'B1',
        designation: 'Bet. 2026/27:CU1',
        reason: "not present in the candidate's evidence (the betänkande is not decided yet)",
      },
    ]);
  });

  it('a pair blocked by verdict history never enters evidence', async () => {
    const history: VerdictHistoryFile = {
      entries: [
        buildReviewerRevertEntry({
          id: 'val2026-x',
          date: '2026-11-01',
          fromVerdict: 'in_progress',
          toVerdict: 'unassessed',
          rejectedPairs: [{ dok_id: 'P1' }],
          reason: 'evidence mismatch found on an earlier review',
          categories: ['evidence_mismatch'],
        }),
      ],
    };
    const outcome = await buildCandidate(
      input({ history, relabel: relabel({ kept: [kept('P1', 'full'), kept('S1', 'full')] }) }),
    );
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    expect(riksdagIds(outcome.record)).not.toContain('P1');
    expect(riksdagIds(outcome.record)).toEqual(['S1']);
    expect(outcome.dropped).toEqual([
      {
        dok_id: 'P1',
        designation: 'Prop. 2026/27:12',
        reason: "not present in the candidate's evidence (blocked by the verdict history)",
      },
    ]);
  });

  it('fails (never a candidate) when the reasoning validator is exhausted, and never writes a placeholder', async () => {
    const outcome = await buildCandidate(
      input({
        base: basePromise({ title: 'FAKE_REASONING_FORCE_INVALID' }),
        head: basePromise({
          title: 'FAKE_REASONING_FORCE_INVALID',
          evidence: [PROP, SOU],
          verdict: {
            value: 'in_progress',
            assessedBy: 'ai',
            reasoning: 'x',
            date: TODAY,
            history: [],
          },
        }),
      }),
    );
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') throw new Error('expected failed');
    expect(outcome.reason).toContain('reasoning validator exhausted');
    expect(outcome.cost_usd).toBeGreaterThan(0);
  });

  it("fails when applyLinksIncremental would raise a document above head's own relevance (an unreachable forged input defensively caught)", async () => {
    // P1 is on BASE already at relevance `partial`, kept at `partial` by an earlier AI verdict
    // (`assessedBy: 'ai'`, so applyLinksIncremental recomputes it rather than treating it as
    // hand-curated); the relabel forges it up to `full`, which the invariant in
    // `assertCandidateInvariants` must catch.
    const unchangedPartialProp = { ...PROP, relevance: 'partial' as const };
    const aiVerdict = {
      value: 'in_progress' as const,
      assessedBy: 'ai' as const,
      reasoning: 'x',
      date: TODAY,
      history: [],
    };
    const outcome = await buildCandidate(
      input({
        base: basePromise({ evidence: [unchangedPartialProp], verdict: aiVerdict }),
        head: basePromise({
          evidence: [unchangedPartialProp, SOU],
          verdict: aiVerdict,
        }),
        relabel: relabel({ kept: [kept('P1', 'full'), kept('S1', 'full')] }),
      }),
    );
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') throw new Error('expected failed');
    expect(outcome.reason).toContain('re-grounding invariant violated');
  });
});

describe('buildObjectionNotes', () => {
  it('surfaces a note only for the three reasoning-text categories', () => {
    const objections: RelabelObjection[] = [
      { category: 'false_absence_claim', detail: 'a' },
      { category: 'unit_error', detail: 'b' },
      { category: 'false_decision_claim', detail: 'c' },
      { category: 'planned_not_decided', detail: 'd' },
      { category: 'evidence_mismatch', detail: 'e' },
      { category: 'other_rule_violation', detail: 'f' },
      { category: 'minor', detail: 'g' },
    ];
    const notes = buildObjectionNotes(objections);
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain('a');
    expect(notes[1]).toContain('b');
    expect(notes[2]).toContain('c');
    for (const n of notes) {
      expect(n).toContain('En oberoende granskare invände');
      expect(n).toContain('invändningen kan vara fel');
    }
  });

  it('returns an empty list when there are no reasoning-text objections', () => {
    expect(buildObjectionNotes([{ category: 'minor', detail: 'x' }])).toEqual([]);
    expect(buildObjectionNotes([])).toEqual([]);
  });
});

describe('parseDesignation', () => {
  it('round-trips every supported kind', () => {
    expect(parseDesignation('prop', 'Prop. 2026/27:12')).toEqual({
      rm: '2026/27',
      beteckning: '12',
    });
    expect(parseDesignation('bet', 'Bet. 2026/27:CU1')).toEqual({
      rm: '2026/27',
      beteckning: 'CU1',
    });
    expect(parseDesignation('dir', 'Dir. 2026/27:5')).toEqual({ rm: '2026/27', beteckning: '5' });
    expect(parseDesignation('sou', 'SOU 2026:5')).toEqual({ rm: '2026', beteckning: '5' });
    expect(parseDesignation('ds', 'Ds 2026:5')).toEqual({ rm: '2026', beteckning: '5' });
  });

  it('throws on an unparseable designation (wrong prefix or no colon)', () => {
    expect(() => parseDesignation('prop', 'Bet. 2026/27:12')).toThrow();
    expect(() => parseDesignation('prop', 'Prop. 2026/27-12')).toThrow();
    expect(() => parseDesignation('sfs', 'SFS 2026:12')).toThrow();
  });
});

describe('assertCandidateInvariants', () => {
  const base = basePromise({ evidence: [] });
  const head = basePromise({
    evidence: [PROP, SOU],
    verdict: { value: 'in_progress', assessedBy: 'ai', reasoning: 'x', date: TODAY, history: [] },
  });

  it("accepts a candidate that keeps a subset of head's documents at or below head's relevance", () => {
    expect(() => assertCandidateInvariants(base, head, [SOU], 'in_progress')).not.toThrow();
    expect(() => assertCandidateInvariants(base, head, [], 'unassessed')).not.toThrow();
  });

  it("rejects a document that is neither on base nor among head's added documents", () => {
    const invented = riksdagEvidence({
      kind: 'prop',
      dok_id: 'INVENTED',
      designation: 'Prop. 2026/27:99',
      relevance: 'full',
    });
    expect(() => assertCandidateInvariants(base, head, [invented], 'in_progress')).toThrow(
      /neither on base nor among head's added documents/,
    );
  });

  it('rejects a relevance above what head claimed for the same document', () => {
    const raised = riksdagEvidence({
      kind: 'sou',
      dok_id: 'S1',
      designation: 'SOU 2026:5',
      relevance: 'full',
    });
    const headPartial = basePromise({
      evidence: [
        riksdagEvidence({
          kind: 'sou',
          dok_id: 'S1',
          designation: 'SOU 2026:5',
          relevance: 'partial',
        }),
      ],
      verdict: { value: 'in_progress', assessedBy: 'ai', reasoning: 'x', date: TODAY, history: [] },
    });
    expect(() => assertCandidateInvariants(base, headPartial, [raised], 'in_progress')).toThrow(
      /relevance full exceeds the ceiling partial/,
    );
  });

  it('rejects an sfs entry that was not already on base', () => {
    const sfsEntry = {
      kind: 'sfs',
      dok_id: 'sfs-2026-100',
      designation: 'SFS 2026:100',
      title: 'En lag',
      date: '2026-07-01',
      url: 'https://svenskforfattningssamling.se/doc/2026100.html',
      relevance: 'full' as const,
      note: null,
    } as Evidence;
    const headWithSfs = basePromise({
      evidence: [sfsEntry],
      verdict: { value: 'fulfilled', assessedBy: 'ai', reasoning: 'x', date: TODAY, history: [] },
    });
    expect(() => assertCandidateInvariants(base, headWithSfs, [sfsEntry], 'fulfilled')).toThrow(
      /sfs entry not already on base/,
    );
  });

  it("rejects a candidate verdict that outranks head's own verdict", () => {
    const unassessedHead = basePromise({ evidence: [] });
    expect(() => assertCandidateInvariants(base, unassessedHead, [], 'fulfilled')).toThrow(
      /outranks head's unassessed/,
    );
  });
});

describe('buildCandidate property-style: exhaustive kept subsets of a 3-document head', () => {
  const BET_DECIDED_XML =
    '<dokumentstatus><dokument><dok_id>B1</dok_id><doktyp>bet</doktyp></dokument>' +
    '<dokuppgift><uppgift><kod>rdbeslut</kod><text>Kammaren biföll utskottets förslag.</text></uppgift></dokuppgift>' +
    '</dokumentstatus>';
  const BET = riksdagEvidence({
    kind: 'bet',
    dok_id: 'B1',
    designation: 'Bet. 2026/27:CU1',
    relevance: 'full',
    date: '2026-10-20',
  });
  const docs = [PROP, SOU, BET];
  const head = basePromise({
    evidence: docs,
    verdict: { value: 'in_progress', assessedBy: 'ai', reasoning: 'x', date: TODAY, history: [] },
  });
  const base = basePromise({ evidence: [] });

  // All 8 subsets of {P1, S1, B1} kept at their head relevance, the rest dropped.
  const allIds = ['P1', 'S1', 'B1'];
  const subsets: string[][] = [];
  for (let mask = 0; mask < 1 << allIds.length; mask++) {
    subsets.push(allIds.filter((_, i) => (mask & (1 << i)) !== 0));
  }

  it.each(subsets.map((s) => [s] as const))(
    'kept subset %j stays within head and ranks at or below it',
    async (subset) => {
      const keptDocs = subset.map((id) => kept(id, 'full'));
      const droppedDocs = allIds
        .filter((id) => !subset.includes(id))
        .map((id) => ({ dok_id: id, reason: 'labelled no_match' }));
      const outcome = await buildCandidate(
        input({
          base,
          head,
          relabel: relabel({ kept: keptDocs, dropped: droppedDocs }),
          textByDokId: { B1: BET_DECIDED_XML },
        }),
      );
      expect(outcome.kind).not.toBe('failed');
      if (outcome.kind !== 'candidate') return;
      const ids = riksdagIds(outcome.record);
      for (const id of ids) expect(allIds).toContain(id);
      // A lone betänkande left over is `no_evidence` in a running term (hemsida-chul).
      expect([
        'unassessed',
        'no_evidence',
        'in_progress',
        'partially_fulfilled',
        'fulfilled',
      ]).toContain(outcome.record.verdict.value);
      // promiseSchema.parse (inside buildCandidate) already throws -> failed on a schema violation,
      // so reaching `candidate` here already proves the record parses; re-parsing is a cheap extra check.
      expect(() => promiseSchema.parse(outcome.record)).not.toThrow();
    },
  );
});

// Code review round 1 on PR #348 (hemsida-rbfg.4): three blocking findings, each reproduced below
// from the reviewer's own probe (adapted into real assertions rather than the `expect.fail` probes
// themselves, which were only meant to print the current behaviour for inspection).
describe('code review round 1 fixes', () => {
  it('a head-added contradicts document is never silently dropped (finding 3)', async () => {
    const C1 = riksdagEvidence({
      kind: 'prop',
      dok_id: 'C1',
      designation: 'Prop. 2026/27:13',
      relevance: 'contradicts',
    });
    const outcome = await buildCandidate(
      input({
        base: basePromise({ evidence: [] }),
        head: basePromise({
          evidence: [PROP, C1],
          verdict: {
            value: 'in_progress',
            assessedBy: 'ai',
            reasoning: 'x',
            date: TODAY,
            history: [],
          },
        }),
        relabel: relabel({ kept: [kept('P1', 'partial')] }),
      }),
    );
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    const riksdag = outcome.record.evidence.filter(isRiksdagEvidence);
    const c1 = riksdag.find((e) => e.dok_id === 'C1');
    expect(c1).toBeDefined();
    expect(c1?.relevance).toBe('contradicts');
    const p1 = riksdag.find((e) => e.dok_id === 'P1');
    expect(p1?.relevance).toBe('partial');
  });

  it("carries the relabel's real confidence through, letting an inquiry promise reach fulfilled on a new high-confidence dir (finding 2)", async () => {
    const DIR = riksdagEvidence({
      kind: 'dir',
      dok_id: 'D1',
      designation: 'Dir. 2026:40',
      relevance: 'full',
    });
    const outcome = await buildCandidate(
      input({
        base: basePromise({ type: 'inquiry', evidence: [] }),
        head: basePromise({
          type: 'inquiry',
          evidence: [DIR],
          verdict: {
            value: 'fulfilled',
            assessedBy: 'ai',
            reasoning: 'En kommitté har tillsatts för att utreda frågan.',
            date: TODAY,
            history: [],
          },
        }),
        relabel: relabel({ kept: [kept('D1', 'full', 'x', 'high')] }),
      }),
    );
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    expect(outcome.record.verdict.value).toBe('fulfilled');
  });

  it('an inquiry retry at only medium confidence stays in_progress rather than claiming fulfilled', async () => {
    const DIR = riksdagEvidence({
      kind: 'dir',
      dok_id: 'D1',
      designation: 'Dir. 2026:40',
      relevance: 'full',
    });
    const outcome = await buildCandidate(
      input({
        base: basePromise({ type: 'inquiry', evidence: [] }),
        head: basePromise({
          type: 'inquiry',
          evidence: [DIR],
          verdict: {
            value: 'fulfilled',
            assessedBy: 'ai',
            reasoning: 'En kommitté har tillsatts för att utreda frågan.',
            date: TODAY,
            history: [],
          },
        }),
        relabel: relabel({ kept: [kept('D1', 'full', 'x', 'medium')] }),
      }),
    );
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    expect(outcome.record.verdict.value).toBe('in_progress');
  });

  it('rejects a manifesto in_progress candidate whose reasoning claims full coverage (finding 1)', async () => {
    const forcedFullCoverageJudge = {
      kind: 'fake',
      async write() {
        return { reasoning: 'Propositionen genomför hela löftet om fler bostäder.' };
      },
    };
    const outcome = await buildCandidate(
      input({
        base: basePromise({ source: { id: 'val2026-m' }, evidence: [] }),
        head: basePromise({
          source: { id: 'val2026-m' },
          evidence: [PROP],
          verdict: {
            value: 'in_progress',
            assessedBy: 'ai',
            reasoning: 'x',
            date: TODAY,
            history: [],
          },
        }),
        relabel: relabel({ kept: [kept('P1', 'full')] }),
        reasoningJudge: forcedFullCoverageJudge,
      }),
    );
    // The CLI's own validator (reasoningInstructions/reasoningProblems) would reject a manifesto
    // in_progress text that claims full coverage; `createFakeReasoningJudge`'s own fallback text
    // ("Regeringen har arbetat vidare... Detta är obekräftat så här dags.") was deliberately written
    // to also satisfy the stricter `coverage: 'partial'` rule, so it is NOT used here — a judge
    // forced to always return the overclaiming text exhausts the retry budget instead of producing
    // a candidate with an invalid text.
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') throw new Error('expected failed');
    expect(outcome.reason).toContain('reasoning validator exhausted');
  });

  it("a document only on base (head dropped it entirely) cannot be raised past base's own relevance", () => {
    const base = basePromise({
      evidence: [
        riksdagEvidence({
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2026/27:12',
          relevance: 'partial',
        }),
      ],
    });
    const headWithoutIt = basePromise({ evidence: [] });
    expect(() => assertCandidateInvariants(base, headWithoutIt, [PROP], 'unassessed')).toThrow(
      /relevance full exceeds the ceiling partial/,
    );
  });

  it('rejects a candidate verdict value applyLinks never produces, even when it would otherwise rank low enough', () => {
    const head = basePromise({
      evidence: [PROP],
      verdict: { value: 'in_progress', assessedBy: 'ai', reasoning: 'x', date: TODAY, history: [] },
    });
    const base = basePromise({ evidence: [] });
    expect(() => assertCandidateInvariants(base, head, [PROP], 'broken')).toThrow(
      /is not one of the values applyLinks ever produces/,
    );
    expect(() => assertCandidateInvariants(base, head, [PROP], 'bogus')).toThrow(
      /is not one of the values applyLinks ever produces/,
    );
  });

  it('never recomputes a law-backed fulfilled legislative promise without sfs input (same_as_base, a known v1 limitation)', async () => {
    // hemsida-rbfg.4 never passes `sfs` to applyLinksIncremental (judge-sfs is out of scope for v1,
    // design R-3), and apply-links.ts's own guard refuses to recompute an already fulfilled/
    // partially_fulfilled legislative promise without it (recomputing would otherwise silently
    // downgrade a law-backed verdict). So a retry on such a promise can only ever be `same_as_base`
    // today, even when the newly-added document itself is unrelated to the law — not a bug in this
    // bead, but a real scope boundary worth a follow-up bead if retry demand on these shows up.
    const P0 = riksdagEvidence({
      kind: 'prop',
      dok_id: 'P0',
      designation: 'Prop. 2025/26:50',
      relevance: 'full',
    });
    const SFS = riksdagEvidence({
      kind: 'sfs',
      dok_id: 'sfs-2026-100',
      designation: 'SFS 2026:100',
      relevance: 'full',
    });
    const fulfilledVerdict = {
      value: 'fulfilled' as const,
      assessedBy: 'ai' as const,
      reasoning: 'Lagen SFS 2026:100 har utfärdats och genomför löftet enligt Prop. 2025/26:50.',
      date: TODAY,
      history: [],
    };
    const outcome = await buildCandidate(
      input({
        base: basePromise({ evidence: [P0, SFS], verdict: fulfilledVerdict }),
        head: basePromise({ evidence: [P0, SFS, PROP], verdict: fulfilledVerdict }),
        relabel: relabel({ kept: [kept('P1', 'full')] }),
      }),
    );
    expect(outcome).toEqual({ kind: 'same_as_base' });
  });
});

// Code review round 2 on PR #348 (hemsida-rbfg.4): buildDocsMap built its StoreDocument map from
// head's evidence alone, so a document head REMOVED relative to base was invisible to
// synthesizeBaselinePairs and resurfaced through applyLinks's own "unjudged, carry over unchanged"
// passthrough instead, at whatever relevance it had on base — regardless of what head decided.
describe('code review round 2 fix: a document head removed relative to base', () => {
  it('never resurfaces and drives an inconsistent candidate (an inquiry promise whose directive head dropped)', async () => {
    const DIR = riksdagEvidence({
      kind: 'dir',
      dok_id: 'D1',
      designation: 'Dir. 2026:40',
      relevance: 'full',
    });
    const SOU = riksdagEvidence({
      kind: 'sou',
      dok_id: 'S1',
      designation: 'SOU 2026:10',
      relevance: 'partial',
    });
    const base = basePromise({
      type: 'inquiry',
      evidence: [DIR],
      verdict: {
        value: 'fulfilled',
        assessedBy: 'ai',
        reasoning: 'En kommitté har tillsatts för att utreda frågan.',
        date: TODAY,
        history: [],
      },
    });
    // head's own pipeline run dropped the directive entirely and added an unrelated SOU instead.
    const head = basePromise({
      type: 'inquiry',
      evidence: [SOU],
      verdict: { value: 'in_progress', assessedBy: 'ai', reasoning: 'x', date: TODAY, history: [] },
    });
    const outcome = await buildCandidate(
      input({ base, head, relabel: relabel({ kept: [kept('S1', 'partial')] }) }),
    );
    // Before the fix this came out `candidate` with the removed directive still listed as a full
    // match (verdict `in_progress`, evidence still showing fulfilled-grade evidence) — an
    // inconsistent result. After the fix, the directive is resolved by the baseline synthesis
    // (`synthesizeBaselinePairs`) rather than silently carried over, which correctly makes the
    // candidate's verdict rank as high as what that directive alone would support (`fulfilled`) —
    // above head's own `in_progress` — so the invariant in `assertCandidateInvariants` catches it
    // and the whole attempt fails rather than ever producing the inconsistent candidate.
    expect(outcome.kind).toBe('failed');
    if (outcome.kind !== 'failed') throw new Error('expected failed');
    expect(outcome.reason).toContain('outranks');
    // `./apply.ts`'s `sanitizeRetryStatus` keys off this exact prefix.
    expect(outcome.reason.startsWith('unexpected error: ')).toBe(true);
  });
});
