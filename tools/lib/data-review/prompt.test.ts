import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildReviewSystemPrompt,
  extractVerdictRules,
  loadVerdictRules,
  rulesHash,
} from './prompt.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('extractVerdictRules', () => {
  it('extracts docs/data-model.md’s verdict-rules section verbatim', () => {
    const markdown = readFileSync(resolve(root, 'docs/data-model.md'), 'utf8');
    const rules = extractVerdictRules(markdown);
    // A sentence from "Rules for setting a verdict from evidence" (design D-3's own anchor).
    expect(rules).toContain('Prefer `unassessed` over a guess.');
    // Starts at the first heading, ends inside/at the "Motverkar" section, before the next one.
    expect(rules.startsWith('#### Evidence constraints on the verdict')).toBe(true);
    expect(rules).toContain('#### Documents that work against a promise ("Motverkar")');
    expect(rules).not.toContain('### Evidence\n');
  });

  it('throws when the start heading is missing', () => {
    expect(() =>
      extractVerdictRules(
        '# Doc\n\n#### Documents that work against a promise ("Motverkar")\n\ntext',
      ),
    ).toThrow(/Evidence constraints on the verdict/);
  });

  it('throws when the end heading is missing', () => {
    expect(() => extractVerdictRules('#### Evidence constraints on the verdict\n\ntext')).toThrow(
      /Motverkar/,
    );
  });
});

describe('loadVerdictRules / rulesHash', () => {
  it('loads the real file and hashes change with the text', () => {
    const rules = loadVerdictRules(root);
    const hash1 = rulesHash(rules);
    const hash2 = rulesHash(rules + ' ');
    expect(hash1).toMatch(/^[0-9a-f]{64}$/);
    expect(hash1).not.toBe(hash2);
  });
});

describe('buildReviewSystemPrompt', () => {
  it('embeds the rules text and instructs the model to always call the tool', () => {
    const prompt = buildReviewSystemPrompt('RULES TEXT HERE');
    expect(prompt).toContain('RULES TEXT HERE');
    expect(prompt).toContain('file_findings');
  });
});
