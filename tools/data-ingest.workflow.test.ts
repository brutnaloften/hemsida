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

  it('branch name includes the run id, so a same-month re-dispatch never collides with a merged/closed branch of the same name', () => {
    expect(yaml).toMatch(
      /chore\/data-\$\{\{\s*matrix\.dataset\s*\}\}-\$\(date -u \+%Y-%m\)-\$\{\{\s*github\.run_id\s*\}\}/,
    );
  });

  it("runs the ingest tool under bash with pipefail, so a failed tool cannot hide behind tee's always-zero exit code", () => {
    const stepIdx = yaml.indexOf('- name: Run ingest tool');
    expect(stepIdx).toBeGreaterThan(-1);
    const nextStepIdx = yaml.indexOf('\n      - name:', stepIdx + 1);
    const stepBlock = yaml.slice(stepIdx, nextStepIdx === -1 ? undefined : nextStepIdx);
    expect(stepBlock, 'the ingest step must pipe through tee, the thing pipefail protects').toMatch(
      /\|\s*tee/,
    );
    expect(stepBlock, 'the ingest step must set shell: bash explicitly').toMatch(/shell:\s*bash/);
    expect(
      stepBlock,
      "the ingest step must set -o pipefail before the piped command, otherwise the step exit code is tee's (always 0) and a crashed ingest tool never fails the step",
    ).toMatch(/set -o pipefail/);
  });

  it('checks for an already-open PR by head branch prefix, not a loose title substring search that could match an unrelated PR', () => {
    const existingPrIdx = yaml.indexOf('Check for an already-open PR');
    const nextStepIdx = yaml.indexOf('\n      - name:', existingPrIdx + 1);
    const stepBlock = yaml.slice(existingPrIdx, nextStepIdx === -1 ? undefined : nextStepIdx);
    expect(stepBlock).not.toMatch(/in:title/);
    expect(stepBlock).toMatch(/startswith\("chore\/data-\$\{\{\s*matrix\.dataset\s*\}\}-"\)/);
  });

  it('saves the riksdag store cache keyed on both run_id and run_attempt, so a job re-run can still save its cache', () => {
    const saveIdx = yaml.indexOf('name: Save riksdag store');
    const nextStepIdx = yaml.indexOf('\n      - name:', saveIdx + 1);
    const stepBlock = yaml.slice(saveIdx, nextStepIdx === -1 ? undefined : nextStepIdx);
    expect(stepBlock).toMatch(
      /key:.*\$\{\{\s*github\.run_id\s*\}\}-\$\{\{\s*github\.run_attempt\s*\}\}/,
    );
  });
});
