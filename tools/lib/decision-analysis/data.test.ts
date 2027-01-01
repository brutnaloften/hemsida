/** The committed Analys texts: figures and form against the decision file, for the current ones. */
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analysisProblems } from './checks.ts';
import { isCurrentAnalysis, loadAnalysisData } from './data.ts';

const root = resolve(import.meta.dirname, '../../..');

describe('committed decision analyses', () => {
  const { decisions, linked, texts } = loadAnalysisData(root);
  const byId = new Map(decisions.map((d) => [d.id, d]));

  // A stale Analys (its decision or its promises changed since) is not shown and not checked.
  it('match the votes in the decision file and pass the other checks', () => {
    const current = [...texts.values()].filter((t) =>
      isCurrentAnalysis(byId.get(t.id)!, linked.get(t.id) ?? [], t),
    );
    const failed = current.flatMap((t) =>
      analysisProblems(t.analysis!, byId.get(t.id)!).map((reason) => `${t.id}: ${reason}`),
    );
    expect(failed).toEqual([]);
  });
});
