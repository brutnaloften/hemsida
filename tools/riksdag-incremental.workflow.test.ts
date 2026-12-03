import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The workflow YAML itself, not just the script it calls: the bead's acceptance criteria require
// specific properties of riksdag-incremental.yml (hemsida-4np.21.8).
const yamlPath = resolve(import.meta.dirname, '..', '.github/workflows/riksdag-incremental.yml');
const yaml = readFileSync(yamlPath, 'utf8');

describe('riksdag-incremental.yml', () => {
  it('is workflow_dispatch only, with no schedule trigger', () => {
    expect(yaml).toMatch(/\bworkflow_dispatch:/);
    expect(yaml).not.toMatch(/^\s*schedule:/m);
  });

  it('references secrets.ANTHROPIC_API_KEY, vars.JUDGE_MAX_COST_USD and BRUTNA_CI_API_BILLING', () => {
    expect(yaml).toMatch(/secrets\.ANTHROPIC_API_KEY/);
    expect(yaml).toMatch(/vars\.JUDGE_MAX_COST_USD/);
    expect(yaml).toMatch(/BRUTNA_CI_API_BILLING/);
  });

  it('never persists candidates: no upload-artifact step and no release step', () => {
    expect(yaml).not.toMatch(/upload-artifact/);
    expect(yaml).not.toMatch(/\brelease\b/i);
  });

  it('has a timeout and a concurrency group, and never auto-merges', () => {
    expect(yaml).toMatch(/timeout-minutes:/);
    expect(yaml).toMatch(/concurrency:/);
    expect(yaml).not.toMatch(/--admin|gh pr merge|automerge/i);
  });

  it('grants exactly contents: write and pull-requests: write', () => {
    expect(yaml).toMatch(/permissions:\s*\n\s*contents:\s*write\s*\n\s*pull-requests:\s*write/);
  });

  it('passes --max-cost from the resolved cap, never a literal number, to the script', () => {
    expect(yaml).toMatch(/--max-cost "\$\{\{ steps\.cost\.outputs\.max_cost_usd \}\}"/);
  });
});
