import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from './untrusted.ts';
import {
  buildPromiseDraftSystemPrompt,
  buildPromiseDraftUserMessage,
  extractPromiseFieldRules,
  loadPromiseFieldRules,
  type PromiseDraftContext,
} from './promise-prompt.ts';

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

  it('never includes any submitter free text (there is none in the context type at all)', () => {
    const msg = buildPromiseDraftUserMessage(context);
    // Sanity: the context object itself cannot carry submitter notes/quote (S-2) -- this test
    // documents the invariant by construction rather than searching for a specific string.
    expect(Object.keys(context)).not.toContain('notes');
    expect(Object.keys(context)).not.toContain('submittedQuote');
    expect(msg).not.toContain('notes');
  });
});
