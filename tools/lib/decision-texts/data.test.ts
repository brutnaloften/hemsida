/** The committed decision texts: schema, place and, for the current ones, the writer's checks. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decisionTextBasis } from '../schema.ts';
import { headlineFailures } from './checks.ts';
import { loadDecisionData, textPath } from './data.ts';
import { sourceText } from './prompt.ts';

const root = resolve(import.meta.dirname, '../../..');

describe('committed decision texts', () => {
  // Parses every file with the schema.
  const { decisions, texts } = loadDecisionData(root);
  const byId = new Map(decisions.map((d) => [d.id, d]));

  it('lie beside their decision', () => {
    expect(texts.size).toBeGreaterThan(0);
    for (const id of texts.keys()) {
      expect(byId.has(id), id).toBe(true);
      expect(existsSync(textPath(root, byId.get(id)!)), id).toBe(true);
    }
  });

  // A stale headline (its decision changed since) is not shown and not checked.
  it('pass the checks on figures, tense and length', () => {
    const failed = [...texts.values()].flatMap(({ id, headline }) => {
      const d = byId.get(id)!;
      if (!headline || headline.basis !== decisionTextBasis(d)) return [];
      return headlineFailures(headline, sourceText(d)).map((reason) => `${id}: ${reason}`);
    });
    expect(failed).toEqual([]);
  });
});
