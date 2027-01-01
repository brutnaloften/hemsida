import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runPrChecks } from '../data-review/checks.ts';
import { parseDecision } from '../decisions.ts';
import { decisionTextBasis } from '../schema.ts';
import { decisionTextProblem } from './validate.ts';

const decision = parseDecision(
  readFileSync(new URL('../fixtures/decisions/hb01mju5.xml', import.meta.url), 'utf8'),
)!;
const path = 'src/data/2022-2026/decision-texts/2023-24-mju5.json';
const headline = {
  present: 'Riksdagen sänker skatten',
  past: 'Riksdagen sänkte skatten',
  basis: decisionTextBasis(decision),
  model: 'm',
};
const text = (change: Record<string, unknown> = {}) =>
  JSON.stringify({ id: decision.id, headline: { ...headline, ...change } });
const problem = (head: string, base?: string, at = path) =>
  decisionTextProblem({ path: at, base, head, decision: JSON.stringify(decision) });

describe('decisionTextProblem', () => {
  it('accepts a checked headline from the current decision', () => {
    expect(problem(text())).toBeUndefined();
  });

  it('allows a headline left stale by new facts, but not a new stale one', () => {
    const stale = text({ basis: '0'.repeat(16) });
    expect(problem(stale, stale)).toBeUndefined();
    expect(problem(stale, text())).toMatch(/current decision/);
  });

  it.each([
    [
      'a figure that is not in the decision',
      { present: 'Riksdagen sänker skatten med 987 kronor' },
      /987/,
    ],
    [
      'a quote that is not in the decision',
      { present: 'Riksdagen sänker ”xyzzy”' },
      /quote "xyzzy"/,
    ],
  ])('refuses %s', (_what, change, reason) => {
    expect(problem(text(change))).toMatch(reason);
  });

  it('refuses a broken, misfiled or orphaned file and a dropped headline', () => {
    expect(problem('{')).toMatch(/schema/);
    expect(problem(text(), undefined, path.replace('mju5', 'mju6'))).toMatch(/does not match/);
    expect(
      decisionTextProblem({ path, base: undefined, head: text(), decision: undefined }),
    ).toMatch(/no valid decision/);
    expect(problem(JSON.stringify({ id: decision.id }), text())).toMatch(/dropped/);
  });

  it('is a PR-level finding in the data review, as is a deletion', () => {
    const check = (head: string | undefined) =>
      runPrChecks({
        changedPaths: [path],
        term: '',
        decisionTexts: [{ path, base: text(), head, decision: JSON.stringify(decision) }],
      }).map((f) => f.detail);
    expect(check(text())).toEqual([]);
    expect(check(undefined)).toEqual([expect.stringContaining('was deleted')]);
    expect(check('{}')).toEqual([expect.stringContaining('schema')]);
  });
});
