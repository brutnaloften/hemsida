import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Source } from '../../../src/schema/promise.ts';
import { createBudget } from '../run-budget.ts';
import {
  draftNewPromise,
  estimatePromiseDraftCostUsd,
  type DraftNewPromiseInput,
} from './promise-draft.ts';
import {
  buildPromiseDraftSystemPrompt,
  buildPromiseDraftUserMessage,
  extractPromiseFieldRules,
  loadPromiseFieldRules,
  type PromiseDraftContext,
} from './promise-prompt.ts';
import { SWEDISH_COPY_RULES } from '../swedish-copy-rules.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from './untrusted.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('extractPromiseFieldRules', () => {
  it('extracts from "## Promise" up to (not including) "### Verdict"', () => {
    const markdown = [
      '# Data model',
      '## Source',
      'source stuff',
      '## Promise',
      'promise field table',
      '### Promise types',
      'type table',
      '### Verdict',
      'verdict stuff should not appear',
    ].join('\n');
    const out = extractPromiseFieldRules(markdown);
    expect(out).toContain('## Promise');
    expect(out).toContain('promise field table');
    expect(out).toContain('### Promise types');
    expect(out).toContain('type table');
    expect(out).not.toContain('verdict stuff');
    expect(out).not.toContain('## Source');
  });

  it('throws when "## Promise" is missing', () => {
    expect(() => extractPromiseFieldRules('# x\n### Verdict\ny')).toThrow(/## Promise/);
  });

  it('throws when "### Verdict" is missing after "## Promise"', () => {
    expect(() => extractPromiseFieldRules('## Promise\nx')).toThrow(/### Verdict/);
  });
});

describe('loadPromiseFieldRules', () => {
  it('reads the real docs/data-model.md and contains the promise types table', () => {
    const rules = loadPromiseFieldRules(root);
    expect(rules).toContain('Promise types');
    expect(rules).toContain('legislative');
    expect(rules).not.toContain('### Verdict');
  });
});

describe('buildPromiseDraftSystemPrompt', () => {
  it('includes UNTRUSTED_DATA_RULE and NO_CREDENTIALS_RULE and the field rules', () => {
    const prompt = buildPromiseDraftSystemPrompt('SOME FIELD RULES TEXT');
    expect(prompt).toContain(UNTRUSTED_DATA_RULE);
    expect(prompt).toContain(NO_CREDENTIALS_RULE);
    expect(prompt).toContain('SOME FIELD RULES TEXT');
  });

  it('ends with the swedish-copy hard rules for the Swedish fields (hemsida-ol3f)', () => {
    const prompt = buildPromiseDraftSystemPrompt('SOME FIELD RULES TEXT');
    expect(prompt.endsWith(SWEDISH_COPY_RULES)).toBe(true);
  });
});

describe('buildPromiseDraftUserMessage', () => {
  const context: PromiseDraftContext = {
    party: 'M',
    source: {
      id: 'valmanifest-2022-m',
      title: 'M:s valmanifest 2022',
      kind: 'manifesto',
      date: '2022-08-01',
    },
    page: 5,
    pageText: 'Detta är sidans text med ett åtagande om att bygga fler bostäder i hela landet.',
  };

  it('wraps the page text with renderUntrusted and states party/source metadata in plain text', () => {
    const msg = buildPromiseDraftUserMessage(context);
    expect(msg).toContain('Party: M');
    expect(msg).toContain('M:s valmanifest 2022');
    expect(msg).toContain('<untrusted label="valmanifest-2022-m p.5">');
    expect(msg).toContain(context.pageText);
  });

  it('includes a neighbouring page when provided, also wrapped as untrusted', () => {
    const withNeighbour: PromiseDraftContext = {
      ...context,
      neighbour: { label: 'sida 4', text: 'Föregående sidas text.' },
    };
    const msg = buildPromiseDraftUserMessage(withNeighbour);
    expect(msg).toContain('Föregående sidas text.');
    expect(msg).toContain('<untrusted label="valmanifest-2022-m sida 4">');
  });

  it('omits any PR-comment block when prComment is not given', () => {
    const msg = buildPromiseDraftUserMessage(context);
    expect(msg).not.toContain('PR comment');
  });

  it('wraps a given prComment with renderUntrusted (epic S-2, --revise only)', () => {
    const withComment: PromiseDraftContext = {
      ...context,
      prComment: 'Please double-check this draft.',
    };
    const msg = buildPromiseDraftUserMessage(withComment);
    expect(msg).toContain('<untrusted label="PR comment asking for reconsideration">');
    expect(msg).toContain('Please double-check this draft.');
  });
});

describe('draftNewPromise (S-2: the submitter text never reaches the prompt)', () => {
  const SOURCE: Pick<Source, 'id' | 'title' | 'kind' | 'parties' | 'date'> = {
    id: 'valmanifest-2022-m',
    title: 'M:s valmanifest 2022',
    kind: 'manifesto',
    parties: ['M'],
    date: '2022-08-01',
  };

  // The source's OWN text uses a plain straight quote and single spacing.
  const SOURCE_QUOTE =
    'Vi lovar att "bygga fler bostäder i hela landet" under hela mandatperioden framöver.';
  // The submitter pastes the SAME passage, but typed with curly quote marks and extra inner
  // spacing -- a realistic copy-paste variant, not a different passage. `locateQuote` still finds
  // it (quoteMatchKind normalises both), but the raw string below must never reach the judge.
  const SUBMITTED_QUOTE =
    'Vi lovar att “bygga  fler bostäder i hela landet” under hela mandatperioden framöver.';

  function pages(): string[] {
    return ['Sida ett, inget intressant här.', `Inledande text. ${SOURCE_QUOTE} Avslutande text.`];
  }

  const FIELD_RULES = loadPromiseFieldRules(root);
  const SYSTEM_PROMPT = buildPromiseDraftSystemPrompt(FIELD_RULES);

  it('passes the judge exactly the expected context keys and never the raw submitted string', async () => {
    let capturedInstructions: string | undefined;
    let capturedContext: PromiseDraftContext | undefined;
    const spyJudge = {
      kind: 'fake',
      judge: async (i: { instructions: string; context: PromiseDraftContext }) => {
        capturedInstructions = i.instructions;
        capturedContext = i.context;
        return {
          output: {
            title: 'Bygg fler bostäder',
            description: 'Partiet vill bygga fler bostäder i hela landet.',
            type: 'other_action' as const,
            area: 'Bostäder och samhällsbyggnad' as const,
            committee: 'CU' as const,
            keywords: ['bostäder'],
            quote_confirms_position: true,
            confidence: 'high' as const,
            reason_en: 'clear commitment',
          },
          tokens: 10,
        };
      },
    };

    const input: DraftNewPromiseInput = {
      party: 'M',
      source: SOURCE,
      pages: pages(),
      submittedQuote: SUBMITTED_QUOTE,
      term: '2022-2026',
      existingPromises: [],
      rejectedCandidates: [],
      existingIds: new Set(),
      verdictDate: '2026-12-06',
    };
    const deps = {
      judge: spyJudge,
      systemPrompt: SYSTEM_PROMPT,
      estimateCostUsd: (sp: string, ctx: PromiseDraftContext) =>
        estimatePromiseDraftCostUsd(sp, ctx, 'claude-sonnet-5-5'),
      budget: createBudget(5),
    };

    const outcome = await draftNewPromise(input, deps);
    expect(outcome.kind).toBe('drafted');
    expect(capturedContext).toBeDefined();

    // Exactly the expected keys: party, source metadata, page, page text, neighbour page --
    // nothing else, and certainly no submitter-text field.
    expect(Object.keys(capturedContext!).sort()).toEqual(
      ['neighbour', 'page', 'pageText', 'party', 'source'].sort(),
    );
    expect(Object.keys(capturedContext!.source).sort()).toEqual(
      ['date', 'id', 'kind', 'title'].sort(),
    );

    const userMessage = buildPromiseDraftUserMessage(capturedContext!);
    // The distinguishing spacing/quote-mark variant must never appear anywhere sent to the judge.
    expect(capturedInstructions).not.toContain(SUBMITTED_QUOTE);
    expect(userMessage).not.toContain(SUBMITTED_QUOTE);
    expect(userMessage).not.toContain('“');
    expect(userMessage).not.toContain('  ');
    // Only the source's own clean text appears.
    expect(userMessage).toContain(SOURCE_QUOTE);
  });
});
