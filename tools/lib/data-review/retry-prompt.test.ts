import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadVerdictRules } from './prompt.ts';
import { relabelCacheKey } from './retry-judge.ts';
import {
  buildRelabelSystemPrompt,
  buildRelabelUserMessage,
  loadLinkInstructions,
} from './retry-prompt.ts';
import type { RelabelInput } from './types.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function input(overrides: Partial<RelabelInput> = {}): RelabelInput {
  return {
    promise: {
      id: 'val2026-x',
      title: 'Bygg fler bostäder',
      type: 'legislative',
      description: 'Beskrivning av löftet.',
      baseVerdict: 'unassessed',
    },
    candidates: [
      {
        dok_id: 'abc123',
        designation: 'Bet. 2026/27:CU10',
        kind: 'bet',
        title: 'Bostadsfrågor',
        date: '2026-10-01',
        headRelevance: 'full',
        documentText: 'Riksdagen biföll förslaget om fler bostäder i hela landet.',
      },
      {
        dok_id: 'def456',
        designation: 'Prop. 2026/27:50',
        kind: 'prop',
        title: 'Ökat bostadsbyggande',
        date: '2026-09-01',
        headRelevance: 'partial',
        headStage: 'preparatory',
        documentText: 'Regeringen föreslår ökade investeringar i bostadsbyggande.',
      },
    ],
    objections: [
      {
        category: 'false_decision_claim',
        detail: 'The bet is only planned, not yet decided.',
        designation: 'Bet. 2026/27:CU10',
      },
    ],
    ...overrides,
  };
}

describe('loadLinkInstructions', () => {
  it('loads the real term config’s instructions, never retyped', () => {
    const instructions = loadLinkInstructions(root, '2026-2030');
    expect(instructions).toContain('label (relevance');
    expect(instructions.length).toBeGreaterThan(100);
  });
});

describe('buildRelabelSystemPrompt', () => {
  it('embeds the link-config instructions and the verdict rules verbatim', () => {
    const prompt = buildRelabelSystemPrompt('LINK INSTRUCTIONS HERE', 'RULES TEXT HERE');
    expect(prompt).toContain('LINK INSTRUCTIONS HERE');
    expect(prompt).toContain('RULES TEXT HERE');
  });

  it('embeds the real docs/data-model.md rules and the real link-config instructions', () => {
    const rules = loadVerdictRules(root);
    const instructions = loadLinkInstructions(root, '2026-2030');
    const prompt = buildRelabelSystemPrompt(instructions, rules);
    expect(prompt).toContain(rules);
    expect(prompt).toContain(instructions);
  });

  it('instructs the model to re-judge every document and treat objections as hypotheses', () => {
    const prompt = buildRelabelSystemPrompt('x', 'y');
    expect(prompt).toMatch(/every document/i);
    expect(prompt).toMatch(/hypothes/i);
    expect(prompt).toMatch(/never keep or drop a document because an objection alone/i);
    expect(prompt).toContain('relabel');
  });
});

describe('buildRelabelUserMessage', () => {
  it('contains every candidate document', () => {
    const msg = buildRelabelUserMessage(input());
    expect(msg).toContain('abc123');
    expect(msg).toContain('Bet. 2026/27:CU10');
    expect(msg).toContain('Riksdagen biföll förslaget');
    expect(msg).toContain('def456');
    expect(msg).toContain('Prop. 2026/27:50');
    expect(msg).toContain('Regeringen föreslår ökade investeringar');
  });

  it('renders the objections in a clearly delimited block, as hypotheses', () => {
    const msg = buildRelabelUserMessage(input());
    expect(msg).toMatch(/Reviewer objections.*hypotheses only/i);
    expect(msg).toContain('false_decision_claim');
    expect(msg).toContain('The bet is only planned, not yet decided.');
  });

  it('says explicitly when there are no objections, rather than omitting the section', () => {
    const msg = buildRelabelUserMessage(input({ objections: [] }));
    expect(msg).toMatch(/Reviewer objections: \(none/i);
  });
});

describe('relabelCacheKey', () => {
  it('is a stable sha256 hex', () => {
    const a = relabelCacheKey('api', 'claude-sonnet-5-5', 'rules-hash-a', 'system', input());
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(relabelCacheKey('api', 'claude-sonnet-5-5', 'rules-hash-a', 'system', input())).toBe(a);
  });

  it('changes when the rules hash changes', () => {
    const a = relabelCacheKey('api', 'claude-sonnet-5-5', 'rules-hash-a', 'system', input());
    const b = relabelCacheKey('api', 'claude-sonnet-5-5', 'rules-hash-b', 'system', input());
    expect(a).not.toBe(b);
  });

  it('changes when an objection changes (the rendered prompt includes it)', () => {
    const a = relabelCacheKey('api', 'claude-sonnet-5-5', 'rules-hash-a', 'system', input());
    const b = relabelCacheKey(
      'api',
      'claude-sonnet-5-5',
      'rules-hash-a',
      'system',
      input({
        objections: [
          { category: 'false_decision_claim', detail: 'A different objection text entirely.' },
        ],
      }),
    );
    expect(a).not.toBe(b);
  });
});
