import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The workflow YAML itself, not just the scripts it calls (hemsida-71s3): the bead's acceptance
// criteria require specific properties of data-ingest.yml, mirroring
// riksdag-incremental.workflow.test.ts's own approach of asserting against the YAML text directly.
const yamlPath = resolve(import.meta.dirname, '..', '.github/workflows/data-ingest.yml');
const yaml = readFileSync(yamlPath, 'utf8');

describe('data-ingest.yml', () => {
  it('is workflow_dispatch only -- no schedule yet (ships dispatch-only first, per precedent)', () => {
    expect(yaml).toMatch(/\bworkflow_dispatch:/);
    expect(yaml).not.toMatch(/\n\s*schedule:/);
  });

  it('runs all three ingest tools in a matrix, one per dataset', () => {
    expect(yaml).toMatch(/ingest-budget\.ts/);
    expect(yaml).toMatch(/ingest-macro\.ts/);
    expect(yaml).toMatch(/ingest-riksdag\.ts --term 2022-2026/);
  });

  it('has fail-fast: false so one dataset failing never blocks the others', () => {
    expect(yaml).toMatch(/fail-fast:\s*false/);
  });

  it('grants exactly contents: write and pull-requests: write', () => {
    expect(yaml).toMatch(/permissions:\s*\n\s*contents:\s*write\s*\n\s*pull-requests:\s*write/);
  });

  it('has a concurrency group scoped per dataset', () => {
    expect(yaml).toMatch(/group:\s*data-ingest-\$\{\{\s*matrix\.dataset\s*\}\}/);
  });

  it('never merges or auto-approves a PR', () => {
    expect(yaml).not.toMatch(/gh pr merge|--admin|automerge/i);
  });

  it('runs the quality gates (build, fmt:check, test) only when something changed', () => {
    for (const cmd of ['pnpm build', 'pnpm fmt:check', 'pnpm test']) {
      const re = new RegExp(
        `if: steps\\.diff\\.outputs\\.changed == 'true'[^\\n]*\\n\\s*run: ${cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
      );
      expect(
        yaml,
        `expected a gate step running ${cmd} gated on steps.diff.outputs.changed`,
      ).toMatch(re);
    }
  });

  it('computes the diff summary via tools/ingest-diff-summary.ts', () => {
    expect(yaml).toMatch(/tools\/ingest-diff-summary\.ts/);
  });

  it('skips the gates and PR steps after a failed prior step (success())', () => {
    // An explicit `if:` on a step overrides the implicit post-failure skip, so every gated step
    // after "Run ingest tool" must say `&& success()` itself.
    const guardedSteps = [
      ...yaml.matchAll(
        /- name: (Compute diff summary|Build|Format check|Test|Open PR)\s*\n(?:.*\n)*?\s*if: (.+)/g,
      ),
    ];
    expect(guardedSteps.length).toBeGreaterThanOrEqual(5);
    for (const [, name, condition] of guardedSteps) {
      expect(condition, `${name}'s if: should include success()`).toMatch(/success\(\)/);
    }
  });

  it('checks for an already-open PR before running the ingest tool, to avoid wasted requests', () => {
    const existingPrIdx = yaml.indexOf('Check for an already-open PR');
    const runIdx = yaml.indexOf('name: Run ingest tool');
    expect(existingPrIdx).toBeGreaterThan(-1);
    expect(runIdx).toBeGreaterThan(existingPrIdx);
  });

  it('caches tools/out/riksdag-store so an incremental dispatch is not a full backfill every time', () => {
    expect(yaml).toMatch(/path:\s*tools\/out\/riksdag-store/);
    expect(yaml).toMatch(/uses:\s*actions\/cache\/restore@/);
    expect(yaml).toMatch(/uses:\s*actions\/cache\/save@/);
  });

  it('branches as chore/data-<dataset>-<yyyy-mm>, the refresh-data skill convention', () => {
    expect(yaml).toMatch(/chore\/data-\$\{\{\s*matrix\.dataset\s*\}\}-\$\(date -u \+%Y-%m\)/);
  });
});
