import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const yaml = readFileSync(
  resolve(import.meta.dirname, '..', '.github/workflows/promise-matching.yml'),
  'utf8',
);
const workflow = parse(yaml);
const steps: { name: string; run?: string; env?: Record<string, string> }[] =
  workflow.jobs.match.steps;

describe('promise-matching.yml', () => {
  it('runs on a schedule and by hand, and never merges', () => {
    expect(Object.keys(workflow.on)).toEqual(['schedule', 'workflow_dispatch']);
    expect(yaml).not.toMatch(/gh pr merge|--admin|automerge/i);
  });

  it('bills every tool through the gated api judge under a cap', () => {
    const model = steps.filter((s) => s.env?.['ANTHROPIC_API_KEY']);
    expect(model.map((s) => s.name)).toEqual([
      'Match promises',
      'Second-check the same pairs',
      'Rewrite changed card texts',
    ]);
    for (const step of model) {
      expect(step.run).toContain('--judge api --ci-api-billing --max-cost "$MAX_COST_USD"');
      expect(step.env!['BRUTNA_CI_API_BILLING']).toBe('1');
      expect(Object.keys(step.env!)).not.toContain('GH_TOKEN');
    }
    // Each later step gets what the one before left of the cap.
    expect(model[1]!.env!['MAX_COST_USD']).toContain('steps.match.outputs.remaining_usd');
    expect(model[2]!.env!['MAX_COST_USD']).toContain('steps.check.outputs.remaining_usd');
    // No new card texts from CI yet.
    expect(model[2]!.run).toContain('--stale-only');
  });
});
