import { describe, expect, it } from 'vitest';
import { promiseSchema, type PromiseRecord } from '../schema.ts';
import { buildReviewContext, type BuildReviewContextInput } from './context.ts';
import {
  createApiFileJudge,
  createFakeFileJudge,
  createJudge,
  decisionFor,
  FileJudgementError,
  finalizeJudgement,
  parseApiFileJudgement,
  reviewCacheKey,
  type FileJudgeInput,
  parseClaudeFileJudgement,
} from './judge.ts';
import type { Finding } from './types.ts';
import { isTransientJudgeError } from '../link/judge.ts';

const base = promiseSchema.parse({
  id: 'val2026-x',
  term: '2026-2030',
  title: 'X',
  description: 'Beskrivning.',
  source: { id: 'val2026' },
  parties: ['C'],
  roles: { C: 'government' },
  type: 'legislative',
  area: 'Arbetsmarknad',
  verdict: { value: 'unassessed', reasoning: '', date: '2026-11-01', history: [] },
});

function promise(overrides: Partial<PromiseRecord>): PromiseRecord {
  return { ...base, ...overrides } as PromiseRecord;
}

function contextInput(over: Partial<BuildReviewContextInput> = {}) {
  return buildReviewContext({
    path: 'src/data/2026-2030/promises/val2026-x.json',
    base: undefined,
    head: base,
    docMeta: {},
    rawTextByDokId: {},
    preflightFindings: [],
    ...over,
  });
}

// Not typed as the broad `Finding` (which includes `attention`): these two feed
// `finalizeJudgement`, whose `findings` is the narrower hard/minor-only shape the model's own
// tool schema reports (see judge.ts's module comment on why `attention` never reaches the model).
const hardFinding = {
  category: 'planned_not_decided' as const,
  severity: 'hard' as const,
  detail: 'not decided',
};
const minorFinding = { category: 'minor' as const, severity: 'minor' as const, detail: 'typo' };
const attentionFinding: Finding = {
  category: 'date_inconsistency',
  severity: 'attention',
  detail: 'odd date',
};

describe('decisionFor / finalizeJudgement', () => {
  it('is defensible when there are no findings', () => {
    expect(decisionFor([])).toBe('defensible');
  });

  it('is defensible with only minor findings', () => {
    expect(decisionFor([minorFinding])).toBe('defensible');
  });

  it('is indefensible with a hard finding', () => {
    expect(decisionFor([hardFinding])).toBe('indefensible');
  });

  // `attention` never reaches `decisionFor` from the model (its own tool schema only offers
  // `hard`/`minor`, see judge.ts's module comment) — confirming a preflight `attention` finding
  // means re-reporting it as `hard`, which the previous test already covers. A bare `attention`
  // finding (e.g. from a different caller) is treated like `minor`: not itself indefensible.
  it('does not flip on a bare attention finding (not a severity the model’s own schema reports)', () => {
    expect(decisionFor([attentionFinding])).toBe('defensible');
  });

  it('downgrades a low-confidence defensible decision to indefensible', () => {
    const result = finalizeJudgement({
      findings: [minorFinding],
      confidence: 'low',
      summary_en: 'not sure',
    });
    expect(result.decision).toBe('indefensible');
  });

  it('keeps a high-confidence defensible decision as defensible', () => {
    const result = finalizeJudgement({
      findings: [],
      confidence: 'high',
      summary_en: 'looks fine',
    });
    expect(result.decision).toBe('defensible');
  });

  it('a hard finding stays indefensible regardless of confidence', () => {
    const result = finalizeJudgement({
      findings: [hardFinding],
      confidence: 'high',
      summary_en: 'found a problem',
    });
    expect(result.decision).toBe('indefensible');
  });
});

describe('parseApiFileJudgement', () => {
  it('rejects a reply with no tool_use block but still carries its real cost (contrast hemsida-oc1c)', () => {
    expect(() =>
      parseApiFileJudgement(
        { content: [], usage: { input_tokens: 100, output_tokens: 50 } },
        'claude-opus-5-5',
      ),
    ).toThrow(/did not call the `file_findings` tool/);
    try {
      parseApiFileJudgement(
        { content: [{ type: 'text' }], usage: { input_tokens: 100, output_tokens: 50 } },
        'claude-opus-5-5',
      );
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toBeInstanceOf(FileJudgementError);
      expect((err as FileJudgementError).cost_usd).toBeCloseTo((100 * 4 + 50 * 20) / 1e6);
    }
  });

  it('rejects malformed tool input but still carries its real cost', () => {
    try {
      parseApiFileJudgement(
        {
          content: [{ type: 'tool_use', name: 'file_findings', input: { findings: 'nope' } }],
          usage: { input_tokens: 10, output_tokens: 10 },
        },
        'claude-opus-5-5',
      );
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toBeInstanceOf(FileJudgementError);
      expect((err as FileJudgementError).cost_usd).toBeCloseTo((10 * 4 + 10 * 20) / 1e6);
    }
  });

  it('parses a valid reply and computes the decision, never trusting a model-supplied one', () => {
    const result = parseApiFileJudgement(
      {
        content: [
          {
            type: 'tool_use',
            name: 'file_findings',
            input: { findings: [hardFinding], confidence: 'high', summary_en: 'ok' },
          },
        ],
        usage: { input_tokens: 10, output_tokens: 10 },
      },
      'claude-opus-5-5',
    );
    expect(result.decision).toBe('indefensible');
    expect(result.cost_usd).toBeCloseTo((10 * 4 + 10 * 20) / 1e6);
  });
});

describe('createApiFileJudge', () => {
  it('uses tool_choice auto with a strict tool and instructs the model to always call it', async () => {
    let capturedRequest: Record<string, unknown> | undefined;
    const create = async (req: Record<string, unknown>) => {
      capturedRequest = req;
      return {
        content: [
          {
            type: 'tool_use',
            name: 'file_findings',
            input: { findings: [], confidence: 'high', summary_en: 'ok' },
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    };
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiFileJudge('claude-opus-5-5', stub);
    const input: FileJudgeInput = { instructions: 'be a reviewer', context: contextInput() };
    const res = await judge.judge(input);
    expect(capturedRequest?.tool_choice).toEqual({ type: 'auto' });
    const tools = capturedRequest?.tools as Array<{ name: string; strict?: boolean }>;
    expect(tools[0]?.name).toBe('file_findings');
    expect(tools[0]?.strict).toBe(true);
    expect(capturedRequest?.system).toMatch(/always call/i);
    expect(res.decision).toBe('defensible');
  });

  it('raises a FileJudgementError carrying cost when the model never calls the tool', async () => {
    const create = async () => ({
      content: [{ type: 'text', text: 'no tool call' }],
      usage: { input_tokens: 20, output_tokens: 1 },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiFileJudge('claude-opus-5-5', stub);
    const input: FileJudgeInput = { instructions: 'be a reviewer', context: contextInput() };
    await expect(judge.judge(input)).rejects.toBeInstanceOf(FileJudgementError);
  });
});

describe('createFakeFileJudge', () => {
  it('flags a file iff a preflight finding is hard', async () => {
    const judge = createFakeFileJudge();
    const clean = await judge.judge({
      instructions: 'x',
      context: contextInput({ preflightFindings: [attentionFinding, minorFinding] }),
    });
    expect(clean.decision).toBe('defensible');

    const flagged = await judge.judge({
      instructions: 'x',
      context: contextInput({ preflightFindings: [hardFinding] }),
    });
    expect(flagged.decision).toBe('indefensible');
    expect(flagged.findings).toEqual([hardFinding]);
  });
});

describe('createJudge', () => {
  it('the claude kind refuses ANTHROPIC_API_KEY', () => {
    expect(() => createJudge('claude', 'claude-opus-5-5', { ANTHROPIC_API_KEY: 'sk-x' })).toThrow(
      /ANTHROPIC_API_KEY/,
    );
  });

  it('the claude kind refuses ANTHROPIC_AUTH_TOKEN', () => {
    expect(() => createJudge('claude', 'claude-opus-5-5', { ANTHROPIC_AUTH_TOKEN: 'tok' })).toThrow(
      /ANTHROPIC_AUTH_TOKEN/,
    );
  });

  it('the api kind is gated by assertCiApiBilling', () => {
    expect(() => createJudge('api', 'claude-opus-5-5', {}, { ciApiBilling: false })).toThrow(
      /ci-api-billing/,
    );
  });

  it('the api kind requires a priced model', () => {
    expect(() =>
      createJudge(
        'api',
        'unpriced-model',
        {
          BRUTNA_CI_API_BILLING: '1',
          GITHUB_ACTIONS: 'true',
          ANTHROPIC_API_KEY: 'sk-x',
        },
        { ciApiBilling: true },
      ),
    ).toThrow(/no price table entry/);
  });

  it('an unknown kind throws', () => {
    expect(() => createJudge('bogus', 'claude-opus-5-5', {})).toThrow(/unknown judge kind/);
  });
});

describe('reviewCacheKey', () => {
  it('is a stable sha256 hex that changes with the rules hash', () => {
    const ctx = contextInput();
    const a = reviewCacheKey('api', 'claude-opus-5-5', 'rules-hash-a', 'system', ctx);
    const b = reviewCacheKey('api', 'claude-opus-5-5', 'rules-hash-b', 'system', ctx);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(reviewCacheKey('api', 'claude-opus-5-5', 'rules-hash-a', 'system', ctx)).toBe(a);
  });
});

describe('parseClaudeFileJudgement on error_max_turns', () => {
  it('marks the error as transient', () => {
    let error: unknown;
    try {
      parseClaudeFileJudgement({
        subtype: 'error_max_turns',
        is_error: true,
        errors: ['max turns'],
      } as unknown as Parameters<typeof parseClaudeFileJudgement>[0]);
    } catch (e) {
      error = e;
    }
    expect(isTransientJudgeError(error)).toBe(true);
  });
});
