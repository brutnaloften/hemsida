import { describe, expect, it, vi } from 'vitest';
import { applyLinksIncremental, type JudgedPair, type StoreDocument } from '../apply-links.ts';
import { EMPTY_HISTORY } from '../data-review/history.ts';
import type { KeptRelabelDocument, DroppedRelabelDocument } from '../data-review/types.ts';
import { isRiksdagEvidence, promiseSchema, type PromiseRecord } from '../schema.ts';
import { createFakeReasoningJudge, type ReasoningJudge } from '../write-reasoning.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from './untrusted.ts';
import {
  buildSubmissionEvidenceCandidate,
  buildSubmissionEvidenceCandidateBatch,
  type BuildSubmissionEvidenceCandidateBatchInput,
  type BuildSubmissionEvidenceCandidateInput,
  type SubmissionEvidenceBatchItem,
} from './evidence-candidate.ts';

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

function prop(overrides: Partial<StoreDocument> = {}): StoreDocument {
  return {
    dok_id: 'P1',
    doktyp: 'prop',
    rm: '2026/27',
    beteckning: '12',
    titel: 'Förslag om bostäder',
    datum: '2026-10-01',
    url: 'https://data.riksdagen.se/dokument/P1.html',
    ...overrides,
  };
}

function keptLabel(overrides: Partial<KeptRelabelDocument> = {}): KeptRelabelDocument {
  return {
    dok_id: 'P1',
    relevance: 'full',
    stage: 'definitive',
    confidence: 'high',
    note_en: 'Supports the promise in full.',
    ...overrides,
  };
}

function reasoningJudge(): ReasoningJudge {
  return createFakeReasoningJudge();
}

function input(
  overrides: Partial<BuildSubmissionEvidenceCandidateInput> = {},
): BuildSubmissionEvidenceCandidateInput {
  return {
    base: basePromise(),
    doc: prop(),
    text: 'Riksdagen föreslår åtgärder för fler bostäder i hela landet enligt propositionen.',
    label: { kind: 'kept', label: keptLabel() },
    history: EMPTY_HISTORY,
    today: TODAY,
    reasoningJudge: reasoningJudge(),
    term: TERM,
    ...overrides,
  };
}

function riksdagIds(p: PromiseRecord): string[] {
  return p.evidence.filter(isRiksdagEvidence).map((e) => e.dok_id);
}

function batchInput(
  overrides: Partial<BuildSubmissionEvidenceCandidateBatchInput> = {},
): BuildSubmissionEvidenceCandidateBatchInput {
  return {
    base: basePromise(),
    items: [],
    history: EMPTY_HISTORY,
    today: TODAY,
    reasoningJudge: reasoningJudge(),
    term: TERM,
    ...overrides,
  };
}

describe('buildSubmissionEvidenceCandidate', () => {
  it('a match yields a candidate whose evidence/verdict equal applyLinksIncremental for the same JudgedPair', async () => {
    const theInput = input();
    const outcome = await buildSubmissionEvidenceCandidate(theInput);
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    expect(riksdagIds(outcome.record)).toEqual(['P1']);
    expect(outcome.record.verdict.reasoning).not.toBe('');

    // Direct comparison (acceptance criterion 1): building the identical JudgedPair by hand and
    // calling applyLinksIncremental directly must agree on evidence and verdict value.
    const docs = new Map([['P1', theInput.doc]]);
    const pair: JudgedPair = {
      promise_id: theInput.base.id,
      document_id: 'P1',
      label: 'match',
      stage: 'definitive',
      confidence: 'high',
      proposed: true,
      reason: keptLabel().note_en,
    };
    const expected = applyLinksIncremental(
      theInput.base,
      [pair],
      docs,
      TODAY,
      new Map(),
      undefined,
      new Set(),
      [],
      'medium',
      new Set(),
    )!;
    expect(outcome.record.evidence).toEqual(expected.evidence);
    expect(outcome.record.verdict.value).toBe(expected.verdict.value);
  });

  it('a partial relevance label yields a partial evidence entry', async () => {
    const outcome = await buildSubmissionEvidenceCandidate(
      input({ label: { kind: 'kept', label: keptLabel({ relevance: 'partial' }) } }),
    );
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    const entry = outcome.record.evidence.find((e) => isRiksdagEvidence(e) && e.dok_id === 'P1');
    expect(entry && isRiksdagEvidence(entry) ? entry.relevance : undefined).toBe('partial');
  });

  it('a contradicts label adds a contradicts entry and sets no_evidence, not a progress verdict', async () => {
    const contradictsLabel: DroppedRelabelDocument = {
      dok_id: 'P1',
      reason: 'Drar tillbaka det utlovade stödet.',
    };
    const outcome = await buildSubmissionEvidenceCandidate(
      input({ label: { kind: 'contradicts', label: contradictsLabel } }),
    );
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind !== 'candidate') throw new Error('expected a candidate');
    const entry = outcome.record.evidence.find((e) => isRiksdagEvidence(e) && e.dok_id === 'P1');
    expect(entry && isRiksdagEvidence(entry) ? entry.relevance : undefined).toBe('contradicts');
    // A contradicts-only entry never counts toward a verdict (docs/data-model.md, "Motverkar"); in a
    // running term the promise gets no_evidence with apply-links' own reasoning (hemsida-chul).
    expect(outcome.record.verdict.value).toBe('no_evidence');
    expect(outcome.record.verdict.reasoning).toContain('går emot löftet');
  });

  it('an already-present dok_id yields no_change', async () => {
    const existing = basePromise({
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P1',
          designation: 'Prop. 2026/27:12',
          title: 'Förslag om bostäder',
          date: '2026-10-01',
          url: 'https://data.riksdagen.se/dokument/P1.html',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'En proposition visar att åtgärden pågår.',
        date: TODAY,
        history: [],
      },
    });
    const outcome = await buildSubmissionEvidenceCandidate(input({ base: existing }));
    expect(outcome).toEqual({ kind: 'no_change', reason: 'already_present' });
  });

  // Code review #367, blocking finding #2: `applyLinksIncremental` returns null for several
  // genuinely different reasons, never one generic cause — these two cover distinct guards.
  it('an expired promise yields no_change with reason "expired", not a generic cause', async () => {
    const existing = basePromise({
      verdict: {
        value: 'expired',
        assessedBy: 'ai',
        reasoning: 'Löftesperioden är slut.',
        date: TODAY,
        history: [],
      },
    });
    const outcome = await buildSubmissionEvidenceCandidate(input({ base: existing }));
    expect(outcome).toEqual({ kind: 'no_change', reason: 'expired' });
  });

  it('a hand-set verdict (not AI-assessed, not unassessed) yields no_change with reason "not_ai_assessed"', async () => {
    const existing = basePromise({
      evidence: [
        {
          kind: 'dir',
          dok_id: 'D1',
          designation: 'Dir. 2026/27:1',
          title: 'Kommittédirektiv om bostäder',
          date: '2026-09-01',
          url: 'https://data.riksdagen.se/dokument/D1.html',
          relevance: 'full',
          note: null,
        },
      ],
      // No `assessedBy`: a hand-set verdict, never recomputed by `applyLinksIncremental`.
      verdict: {
        value: 'in_progress',
        reasoning: 'En utredning har tillsatts (manuellt satt).',
        date: TODAY,
        history: [],
      },
    });
    const outcome = await buildSubmissionEvidenceCandidate(input({ base: existing }));
    expect(outcome).toEqual({ kind: 'no_change', reason: 'not_ai_assessed' });
  });

  // hemsida-e318: the remaining no_change reasons, so every one of the seven is covered.
  it('a budget promise yields no_change with reason "unmanaged_type"', async () => {
    const outcome = await buildSubmissionEvidenceCandidate(
      input({ base: basePromise({ type: 'budget' }) }),
    );
    expect(outcome).toEqual({ kind: 'no_change', reason: 'unmanaged_type' });
  });

  it('an individually assessed verdict yields no_change with reason "unreproducible_verdict"', async () => {
    // `unfulfilled` stays individual; a model-set `broken` is recomputed toward a delivered verdict
    // (hemsida-fu6g), which apply-links' own tests cover.
    const existing = {
      ...basePromise(),
      verdict: {
        value: 'unfulfilled',
        assessedBy: 'ai',
        reasoning: 'Regeringen har inte genomfört löftet.',
        date: TODAY,
        history: [],
      },
    } as PromiseRecord;
    const outcome = await buildSubmissionEvidenceCandidate(input({ base: existing }));
    expect(outcome).toEqual({ kind: 'no_change', reason: 'unreproducible_verdict' });
  });

  it('unassessed with curated planning evidence yields no_change with reason "curated_planning_evidence"', async () => {
    const existing = basePromise({
      evidence: [
        {
          kind: 'dir',
          dok_id: 'D1',
          designation: 'Dir. 2026/27:1',
          title: 'Kommittédirektiv om bostäder',
          date: '2026-09-01',
          url: 'https://data.riksdagen.se/dokument/D1.html',
          relevance: 'full',
          note: null,
        },
      ],
    });
    const outcome = await buildSubmissionEvidenceCandidate(input({ base: existing }));
    expect(outcome).toEqual({ kind: 'no_change', reason: 'curated_planning_evidence' });
  });

  it('an eligible promise whose only document is an undecided betänkande yields "no_actual_change"', async () => {
    // A bet with no recorded decision never becomes evidence, so nothing changes.
    const outcome = await buildSubmissionEvidenceCandidate(
      input({
        doc: prop({ dok_id: 'B1', doktyp: 'bet', beteckning: 'CU1', titel: 'Bostäder' }),
        text: 'Utskottet föreslår att riksdagen antar regeringens förslag om bostäder.',
        label: { kind: 'kept', label: keptLabel({ dok_id: 'B1' }) },
      }),
    );
    expect(outcome).toEqual({ kind: 'no_change', reason: 'no_actual_change' });
  });

  it('fails cleanly (never throws) on a term mismatch', async () => {
    const outcome = await buildSubmissionEvidenceCandidate(input({ term: '2022-2026' }));
    expect(outcome.kind).toBe('failed');
  });

  it('hemsida-oy0c: the reasoning system prompt carries UNTRUSTED_DATA_RULE/NO_CREDENTIALS_RULE, and the promise title/description reach the user prompt only wrapped with renderUntrusted', async () => {
    let seenInstructions = '';
    let seenPrompt = '';
    const capturingJudge: ReasoningJudge = {
      kind: 'fake',
      async write(prompt, instructions) {
        seenPrompt = prompt;
        seenInstructions = instructions;
        return (await createFakeReasoningJudge().write(prompt, instructions)) as {
          reasoning: string;
        };
      },
    };
    const theInput = input({ reasoningJudge: capturingJudge });
    const outcome = await buildSubmissionEvidenceCandidate(theInput);
    expect(outcome.kind).toBe('candidate');

    expect(seenInstructions).toContain(UNTRUSTED_DATA_RULE);
    expect(seenInstructions).toContain(NO_CREDENTIALS_RULE);

    // The promise title/description must reach the prompt only inside renderUntrusted()'s
    // <untrusted ...> delimiter, exactly as every other submission judge prompt wraps user-facing
    // text (evidence-prompt.ts, promise-prompt.ts).
    expect(seenPrompt).toContain(
      `<untrusted label="submitted promise title">\n${theInput.base.title}\n</untrusted>`,
    );
    expect(seenPrompt).toContain(
      `<untrusted label="submitted promise description">\n${theInput.base.description}\n</untrusted>`,
    );
  });

  it('hemsida-jail: gives the reasoning writer the date the promise was made', async () => {
    let seenPrompt = '';
    const capturingJudge: ReasoningJudge = {
      kind: 'fake',
      async write(prompt, instructions) {
        seenPrompt = prompt;
        return (await createFakeReasoningJudge().write(prompt, instructions)) as {
          reasoning: string;
        };
      },
    };
    await buildSubmissionEvidenceCandidate(
      input({ reasoningJudge: capturingJudge, madeOn: '2022-10-14' }),
    );
    expect(seenPrompt).toContain('Löftet gavs: 2022-10-14');
  });

  // Code review on PR #398, blocking finding #1: a failure AFTER the reasoning call has already
  // spent real money (here, `promiseSchema.parse` throwing on the resulting record) must still
  // report that real cost, not 0 — the exact contract code review #367 finding #1 established.
  it('reports the real spend when promiseSchema.parse throws after the reasoning call already spent money', async () => {
    const spendingJudge: ReasoningJudge = {
      kind: 'fake',
      async write() {
        return {
          reasoning:
            'Regeringen har arbetat vidare med frågan under den aktuella perioden. Detta är obekräftat så här dags.',
          cost_usd: 1.5,
        };
      },
    };
    const theInput = input({ reasoningJudge: spendingJudge });
    const parseSpy = vi.spyOn(promiseSchema, 'parse').mockImplementationOnce(() => {
      throw new Error('simulated downstream failure after the reasoning call spent money');
    });
    try {
      const outcome = await buildSubmissionEvidenceCandidate(theInput);
      expect(outcome.kind).toBe('failed');
      if (outcome.kind !== 'failed') throw new Error('expected failed');
      expect(outcome.cost_usd).toBe(1.5);
    } finally {
      parseSpy.mockRestore();
    }
  });
});

describe('buildSubmissionEvidenceCandidateBatch', () => {
  it('a batch mixing a document already present on the promise with a new one: the present one is reported already_present and the new one is included', async () => {
    const existing = basePromise({
      evidence: [
        {
          kind: 'prop',
          dok_id: 'P0',
          designation: 'Prop. 2026/27:5',
          title: 'Tidigare förslag',
          date: '2026-05-01',
          url: 'https://data.riksdagen.se/dokument/P0.html',
          relevance: 'full',
          note: null,
        },
      ],
      verdict: {
        value: 'in_progress',
        assessedBy: 'ai',
        reasoning: 'En proposition visar att åtgärden pågår.',
        date: TODAY,
        history: [],
      },
    });
    const items: SubmissionEvidenceBatchItem[] = [
      {
        doc: prop({ dok_id: 'P0' }),
        text: 'Text för P0.',
        label: { kind: 'kept', label: keptLabel({ dok_id: 'P0' }) },
      },
      {
        doc: prop({ dok_id: 'P1' }),
        text: 'Riksdagen föreslår åtgärder för fler bostäder i hela landet enligt propositionen.',
        label: { kind: 'kept', label: keptLabel({ dok_id: 'P1' }) },
      },
    ];
    const outcome = await buildSubmissionEvidenceCandidateBatch(
      batchInput({ base: existing, items }),
    );
    expect(outcome.perDoc.get('P0')).toEqual({ kind: 'already_present' });
    expect(outcome.perDoc.get('P1')).toEqual({ kind: 'included' });
    expect(outcome.record).toBeDefined();
    expect(riksdagIds(outcome.record!)).toContain('P1');
  });

  it('a batch where the call drops one submitted document from the result: that document is reported no_change (no_actual_change), the other is included', async () => {
    const items: SubmissionEvidenceBatchItem[] = [
      {
        doc: prop({ dok_id: 'P1' }),
        text: 'Riksdagen föreslår åtgärder för fler bostäder i hela landet enligt propositionen.',
        label: { kind: 'kept', label: keptLabel({ dok_id: 'P1' }) },
      },
      {
        // `stage: 'background'` is excluded from evidence by applyLinksIncremental's own rules
        // (tools/lib/apply-links.ts) even though the batch as a whole still changes the promise
        // because of P1 above — exactly the "call returns a record but drops one submitted
        // document" case.
        doc: prop({ dok_id: 'P2', beteckning: '13' }),
        text: 'Ett annat dokument som bara nämns i förbigående.',
        label: { kind: 'kept', label: keptLabel({ dok_id: 'P2', stage: 'background' }) },
      },
    ];
    const outcome = await buildSubmissionEvidenceCandidateBatch(batchInput({ items }));
    expect(outcome.perDoc.get('P1')).toEqual({ kind: 'included' });
    expect(outcome.perDoc.get('P2')).toEqual({ kind: 'no_change', reason: 'no_actual_change' });
    expect(outcome.record).toBeDefined();
    expect(riksdagIds(outcome.record!)).toEqual(['P1']);
  });

  it('a batch on an ineligible promise (the call returns nothing at all): every document in the batch gets the same reason', async () => {
    const existing = basePromise({
      verdict: {
        value: 'expired',
        assessedBy: 'ai',
        reasoning: 'Löftesperioden är slut.',
        date: TODAY,
        history: [],
      },
    });
    const items: SubmissionEvidenceBatchItem[] = [
      {
        doc: prop({ dok_id: 'P1' }),
        text: 'Riksdagen föreslår åtgärder för fler bostäder i hela landet enligt propositionen.',
        label: { kind: 'kept', label: keptLabel({ dok_id: 'P1' }) },
      },
      {
        doc: prop({ dok_id: 'P2', beteckning: '13' }),
        text: 'Ett annat dokument.',
        label: { kind: 'kept', label: keptLabel({ dok_id: 'P2' }) },
      },
    ];
    const outcome = await buildSubmissionEvidenceCandidateBatch(
      batchInput({ base: existing, items }),
    );
    expect(outcome.record).toBeUndefined();
    expect(outcome.perDoc.get('P1')).toEqual({ kind: 'no_change', reason: 'expired' });
    expect(outcome.perDoc.get('P2')).toEqual({ kind: 'no_change', reason: 'expired' });
  });
});
