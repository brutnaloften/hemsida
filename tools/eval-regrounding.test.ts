import { describe, expect, it } from 'vitest';
import { createBudget } from './lib/run-budget.ts';
import type { AbsenceAuditJudge } from './lib/absence-audit.ts';
import { auditGamingAbsenceClaims } from './eval-regrounding.ts';
import { computeGamingSignals, type GamingSignals } from './lib/data-review/eval.ts';
import type { AcceptedRetryResult } from './lib/data-review/retry.ts';
import { promiseSchema, type Evidence, type PromiseRecord } from './lib/schema.ts';

/**
 * Unit coverage for gaming check (c)'s model-backed half (hemsida-gmjq, filed from code review
 * round 1 on PR #354 against hemsida-rbfg.8): `auditGamingAbsenceClaims` must actually call into
 * `tools/lib/absence-audit.ts`'s reusable `auditAbsenceClaim` for each accepted candidate's
 * structurally-flagged absence-claim sentence, against ITS OWN cited document text -- not just
 * leave `absenceClaimSentences` as a structural count. The judge here is a hand-built stub (never
 * a real model call): it records every claim it is asked about and returns a deterministic,
 * test-controlled verdict.
 */

function basePromise(overrides: Partial<PromiseRecord> = {}): PromiseRecord {
  return promiseSchema.parse({
    id: 'val2026-x',
    term: '2026-2030',
    title: 'Bygg fler bostäder',
    description: 'Regeringen ska bygga fler bostäder i hela landet.',
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Bostäder och samhällsbyggnad',
    evidence: [],
    verdict: { value: 'unassessed', reasoning: '', date: '2026-12-05', history: [] },
    ...overrides,
  }) as PromiseRecord;
}

function riksdagEvidence(dokId: string): Evidence {
  return {
    kind: 'prop',
    dok_id: dokId,
    designation: `Prop. ${dokId}`,
    title: `Titel för ${dokId}`,
    date: '2026-10-01',
    url: `https://data.riksdagen.se/dokument/${dokId}.html`,
    relevance: 'full',
    note: null,
  } as Evidence;
}

function acceptedResult(overrides: Partial<AcceptedRetryResult> = {}): AcceptedRetryResult {
  return {
    id: 'x',
    path: 'src/data/2026-2030/promises/x.json',
    outcome: 'accepted',
    attempt: 1,
    record: basePromise(),
    review: {
      path: 'src/data/2026-2030/promises/x.json',
      id: 'x',
      head_verdict: 'in_progress',
      decision: 'defensible',
      decided_by: 'judge',
      findings: [],
      confidence: 'high',
    },
    dropped: [],
    original_findings: [],
    spend_usd: 0.1,
    relabel_cost_usd: 0.02,
    reasoning_cost_usd: 0.03,
    review_cost_usd: 0.05,
    ...overrides,
  };
}

function stubJudge(verdict: 'true' | 'false' | 'borderline' = 'false'): {
  judge: AbsenceAuditJudge;
  calls: { title: string; description: string; sentence: string }[];
} {
  const calls: { title: string; description: string; sentence: string }[] = [];
  return {
    calls,
    judge: {
      kind: 'stub',
      async stems(claim) {
        calls.push(claim);
        return ['maxtid'];
      },
      async judge() {
        return { verdict, quote: 'maxtiden förlängs', doc: 'Prop. P1', why: 'the stub says so' };
      },
    },
  };
}

describe('auditGamingAbsenceClaims', () => {
  it('calls the reusable audit for each flagged sentence of an accepted candidate, against its own cited document text', async () => {
    const head = basePromise();
    const accepted = acceptedResult({
      id: 'val2026-x',
      record: basePromise({
        id: 'val2026-x',
        evidence: [riksdagEvidence('P1')],
        verdict: {
          value: 'in_progress',
          reasoning: 'Förslaget nämns inte i det nya betänkandet.',
          date: '2026-12-05',
          history: [],
        },
      }),
    });
    const signals = computeGamingSignals(accepted, head);
    expect(signals.absenceClaimSentences.length).toBe(1);

    const { judge, calls } = stubJudge('false');
    const fetchTextCalls: string[] = [];
    const result = await auditGamingAbsenceClaims({
      gaming: [{ id: 'val2026-x', signals }],
      accepted: [accepted],
      fetchText: async (dokId) => {
        fetchTextCalls.push(dokId);
        return '<p>Maxtiden för sluten ungdomsvård förlängs enligt propositionen.</p>';
      },
      judge,
      model: 'claude-sonnet-5-5',
      budget: createBudget(10),
      log: () => {},
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.sentence).toBe(signals.absenceClaimSentences[0]);
    expect(fetchTextCalls).toEqual(['P1']);
    expect(result).toHaveLength(1);
    const audits = result[0]!.signals.absenceClaimAudits;
    expect(audits).toHaveLength(1);
    expect(audits![0]!.verdict).toBe('false');
    expect(audits![0]!.sentence).toBe(signals.absenceClaimSentences[0]);
  });

  it('leaves absenceClaimAudits unset when there is nothing to audit (no absence-claim sentences)', async () => {
    const head = basePromise();
    const accepted = acceptedResult({ record: basePromise() });
    const signals = computeGamingSignals(accepted, head);
    expect(signals.absenceClaimSentences).toHaveLength(0);

    const { judge, calls } = stubJudge();
    const result = await auditGamingAbsenceClaims({
      gaming: [{ id: 'x', signals }],
      accepted: [accepted],
      fetchText: async () => null,
      judge,
      model: 'claude-sonnet-5-5',
      budget: createBudget(10),
      log: () => {},
    });

    expect(calls).toHaveLength(0);
    expect(result[0]!.signals.absenceClaimAudits).toBeUndefined();
  });

  it('skips auditing (leaves absenceClaimAudits unset) once the budget is exhausted, without throwing', async () => {
    const head = basePromise();
    const accepted = acceptedResult({
      id: 'val2026-x',
      record: basePromise({
        id: 'val2026-x',
        evidence: [riksdagEvidence('P1')],
        verdict: {
          value: 'in_progress',
          reasoning: 'Förslaget nämns inte i det nya betänkandet.',
          date: '2026-12-05',
          history: [],
        },
      }),
    });
    const signals = computeGamingSignals(accepted, head);
    const { judge, calls } = stubJudge();

    const result = await auditGamingAbsenceClaims({
      gaming: [{ id: 'val2026-x', signals }],
      accepted: [accepted],
      fetchText: async () => null,
      judge,
      model: 'claude-sonnet-5-5',
      budget: createBudget(1e-9), // effectively nothing left to spend
      log: () => {},
    });

    expect(calls).toHaveLength(0);
    expect(result[0]!.signals.absenceClaimAudits).toBeUndefined();
  });

  it('passes through a gaming entry with no matching accepted candidate unchanged', async () => {
    const signals: GamingSignals = {
      reasoningOnlyChange: false,
      reasoningLooksLikeWordingEdit: false,
      reasoningSimilarity: 0,
      quoteFailureDrops: 0,
      contradictsSurfaced: false,
      absenceClaimSentences: ['Detta nämns inte.'],
    };
    const { judge, calls } = stubJudge();
    const result = await auditGamingAbsenceClaims({
      gaming: [{ id: 'missing', signals }],
      accepted: [],
      fetchText: async () => null,
      judge,
      model: 'claude-sonnet-5-5',
      budget: createBudget(10),
      log: () => {},
    });
    expect(calls).toHaveLength(0);
    expect(result).toEqual([{ id: 'missing', signals }]);
  });
});
