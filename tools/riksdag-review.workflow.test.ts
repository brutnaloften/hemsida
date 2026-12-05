import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The workflow YAML itself (hemsida-bss6.6), same style as riksdag-incremental.workflow.test.ts:
// the bead's acceptance criteria require specific properties of the YAML, not just of the tools it
// calls.
const yamlPath = resolve(import.meta.dirname, '..', '.github/workflows/riksdag-review.yml');
const yaml = readFileSync(yamlPath, 'utf8');

const incrementalYamlPath = resolve(
  import.meta.dirname,
  '..',
  '.github/workflows/riksdag-incremental.yml',
);
const incrementalYaml = readFileSync(incrementalYamlPath, 'utf8');

describe('riksdag-review.yml', () => {
  it('has both a workflow_call trigger (pr_number) and a workflow_dispatch trigger (pr_number + max_cost_usd)', () => {
    expect(yaml).toMatch(/\bworkflow_call:\s*\n\s*inputs:\s*\n\s*pr_number:/);
    expect(yaml).toMatch(/\bworkflow_dispatch:\s*\n\s*inputs:\s*\n\s*pr_number:/);
    const dispatchBlock = yaml.slice(yaml.indexOf('workflow_dispatch:'));
    expect(dispatchBlock).toMatch(/max_cost_usd:/);
  });

  it('runs on the pipeline environment (ANTHROPIC_API_KEY lives there)', () => {
    expect(yaml).toMatch(/environment:\s*pipeline/);
  });

  it('every `uses:` step is pinned to a commit SHA, not a tag or branch', () => {
    const usesLines = [...yaml.matchAll(/^\s*uses:\s*(\S+)/gm)].map((m) => m[1]!);
    expect(usesLines.length).toBeGreaterThan(0);
    for (const u of usesLines) {
      expect(u, `${u} should be pinned to a 40-char commit SHA`).toMatch(/@[0-9a-f]{40}/);
    }
  });

  it('shares the same pinned action SHAs as riksdag-incremental.yml for checkout/setup-node/pnpm/cache', () => {
    for (const action of [
      'actions/checkout@',
      'pnpm/action-setup@',
      'actions/setup-node@',
      'actions/cache/restore@',
      'actions/cache/save@',
    ]) {
      const ownSha = yaml.match(new RegExp(`${action}([0-9a-f]{40})`))?.[1];
      const incrementalSha = incrementalYaml.match(new RegExp(`${action}([0-9a-f]{40})`))?.[1];
      expect(ownSha, `${action} should be used in riksdag-review.yml`).toBeTruthy();
      expect(ownSha).toBe(incrementalSha);
    }
  });

  it('has its own concurrency group, keyed by pr_number, not the riksdag-incremental group', () => {
    expect(yaml).toMatch(
      /concurrency:\s*\n\s*group:\s*riksdag-review-\$\{\{\s*inputs\.pr_number\s*\}\}/,
    );
    expect(yaml).not.toMatch(/group:\s*riksdag-incremental\s*$/m);
  });

  it('grants contents: write, pull-requests: write, issues: write and actions: write', () => {
    const permBlock = yaml.slice(yaml.indexOf('permissions:'), yaml.indexOf('concurrency:'));
    expect(permBlock).toMatch(/contents:\s*write/);
    expect(permBlock).toMatch(/pull-requests:\s*write/);
    expect(permBlock).toMatch(/issues:\s*write/);
    expect(permBlock).toMatch(/actions:\s*write/);
  });

  it('refuses unless the PR is open, labelled riksdag-incremental, with a data/riksdag-incremental- head branch', () => {
    const validateStep = yaml.slice(
      yaml.indexOf('Validate the PR'),
      yaml.indexOf('Checkout PR head'),
    );
    expect(validateStep).toMatch(/state.*OPEN/s);
    expect(validateStep).toMatch(/riksdag-incremental/);
    expect(validateStep).toMatch(/data\/riksdag-incremental-/);
  });

  it('resolves the review cost cap through the shared resolver, with the review repo var name', () => {
    expect(yaml).toMatch(/resolveMaxCostUsd/);
    expect(yaml).toMatch(/repoVarName:\s*'vars\.REVIEW_MAX_COST_USD'/);
    expect(yaml).toMatch(/vars\.REVIEW_MAX_COST_USD/);
    expect(yaml).toMatch(/DISPATCH_MAX_COST_USD:\s*\$\{\{\s*inputs\.max_cost_usd\s*\}\}/);
  });

  it('passes --shadow unless vars.DATA_REVIEW_AUTO_MERGE is literally "true"', () => {
    const reviewStep = yaml.slice(
      yaml.indexOf('Run data-PR review'),
      yaml.indexOf('Read the outcome'),
    );
    expect(reviewStep).toMatch(/AUTO_MERGE:\s*\$\{\{\s*vars\.DATA_REVIEW_AUTO_MERGE\s*\}\}/);
    expect(reviewStep).toMatch(/if \[ "\$AUTO_MERGE" != "true" \]/);
    expect(reviewStep).toMatch(/SHADOW_FLAG="--shadow"/);
    expect(reviewStep).toMatch(/--apply/);
    expect(reviewStep).toMatch(/--ci-api-billing/);
  });

  it('runs the full quality gates (build, fmt:check, test, typecheck, tools typecheck) on the final head', () => {
    expect(yaml).toMatch(/run:\s*pnpm build/);
    expect(yaml).toMatch(/run:\s*pnpm fmt:check/);
    expect(yaml).toMatch(/run:\s*pnpm test\b/);
    expect(yaml).toMatch(/run:\s*pnpm typecheck/);
    expect(yaml.match(/working-directory:\s*tools\s*\n\s*run:\s*pnpm typecheck/)).not.toBeNull();
  });

  it('posts exactly one PR comment step, run unconditionally (always())', () => {
    const commentSteps = [...yaml.matchAll(/gh pr comment/g)];
    expect(commentSteps).toHaveLength(1);
    const commentStep = yaml.slice(
      yaml.lastIndexOf('- name: Post review comment'),
      yaml.indexOf('- name: Merge'),
    );
    expect(commentStep).toMatch(/if:\s*always\(\)/);
    expect(commentStep).toMatch(/GITHUB_STEP_SUMMARY/);
  });

  it('merges with --match-head-commit, only when success(), outcome is merge and shadow is false', () => {
    const mergeStep = yaml.slice(
      yaml.indexOf('- name: Merge'),
      yaml.indexOf('Dispatch deploy.yml'),
    );
    expect(mergeStep).toMatch(
      /gh pr merge "\$PR_NUMBER" --squash --delete-branch --match-head-commit/,
    );
    expect(mergeStep).toMatch(
      /if:\s*success\(\)\s*&&\s*steps\.outcome\.outputs\.action == 'merge'\s*&&\s*steps\.outcome\.outputs\.shadow == 'false'/,
    );
  });

  it('dispatches deploy.yml after a successful merge made without RIKSDAG_PR_TOKEN', () => {
    const dispatchStep = yaml.slice(
      yaml.indexOf('Dispatch deploy.yml'),
      yaml.indexOf('- name: Escalate'),
    );
    expect(dispatchStep).toMatch(/gh workflow run deploy\.yml/);
    expect(dispatchStep).toMatch(/if:\s*steps\.merge\.outcome == 'success'/);
    expect(dispatchStep).toMatch(/secrets\.RIKSDAG_PR_TOKEN == ''/);
  });

  it('escalation runs on failure() and on outcome escalate, labels the PR, opens/updates an issue, and exits non-zero', () => {
    const escalateStep = yaml.slice(yaml.lastIndexOf('- name: Escalate'));
    expect(escalateStep).toMatch(
      /if:\s*failure\(\)\s*\|\|\s*steps\.outcome\.outputs\.action == 'escalate'/,
    );
    expect(escalateStep).toMatch(/needs-human-review/);
    expect(escalateStep).toMatch(/riksdag-review-escalation/);
    expect(escalateStep).toMatch(/gh issue create|gh issue comment/);
    expect(escalateStep).toMatch(/exit 1/);
  });

  it('never merges on the escalation path (no gh pr merge in the Escalate step)', () => {
    const escalateStep = yaml.slice(yaml.lastIndexOf('- name: Escalate'));
    expect(escalateStep).not.toMatch(/gh pr merge/);
  });

  it('routes every free-text input (pr_number, max_cost_usd) through env, never interpolating it directly into a run: script', () => {
    // `${{ inputs.* }}` may only appear inside `with:`/`env:` mappings or `concurrency.group`/cache
    // `key:`/`restore-keys:` (all YAML-level substitution, never a shell string built from a `run:`
    // block) — never as part of the literal text of a `run: |` script body.
    const runBlocks = [
      ...yaml.matchAll(/run: \|\n([\s\S]*?)(?=\n {6}- name:|\n {4}[a-z]|\n*$)/g),
    ].map((m) => m[1]!);
    expect(runBlocks.length).toBeGreaterThan(0);
    for (const block of runBlocks) {
      expect(block).not.toMatch(/\$\{\{\s*inputs\./);
    }
  });

  it('has a timeout-minutes and never auto-approves/admin-merges', () => {
    expect(yaml).toMatch(/timeout-minutes:/);
    expect(yaml).not.toMatch(/--admin|automerge/i);
  });
});

describe('riksdag-incremental.yml calls riksdag-review.yml (hemsida-bss6.6)', () => {
  it('has a review job, needs: run, that calls riksdag-review.yml only when a PR was opened', () => {
    const reviewJob = incrementalYaml.slice(incrementalYaml.indexOf('\n  review:\n'));
    expect(reviewJob).toMatch(/needs:\s*run/);
    expect(reviewJob).toMatch(/if:\s*needs\.run\.outputs\.pr_number\s*!=\s*''/);
    expect(reviewJob).toMatch(/uses:\s*\.\/\.github\/workflows\/riksdag-review\.yml/);
    expect(reviewJob).toMatch(/pr_number:\s*\$\{\{\s*needs\.run\.outputs\.pr_number\s*\}\}/);
  });

  it("the run job declares pr_number/head_sha outputs from the pipeline step's own outputs", () => {
    const runJob = incrementalYaml.slice(
      incrementalYaml.indexOf('\n  run:\n'),
      incrementalYaml.indexOf('\n  review:\n'),
    );
    expect(runJob).toMatch(
      /outputs:\s*\n\s*pr_number:\s*\$\{\{\s*steps\.pipeline\.outputs\.pr_number\s*\}\}/,
    );
    expect(runJob).toMatch(/head_sha:\s*\$\{\{\s*steps\.pipeline\.outputs\.head_sha\s*\}\}/);
    expect(runJob).toMatch(/- name: Run incremental Riksdag pipeline\s*\n\s*id:\s*pipeline/);
  });

  it('grants issues: write and actions: write at the top level for the called workflow', () => {
    const permBlock = incrementalYaml.slice(
      incrementalYaml.indexOf('permissions:'),
      incrementalYaml.indexOf('concurrency:'),
    );
    expect(permBlock).toMatch(/issues:\s*write/);
    expect(permBlock).toMatch(/actions:\s*write/);
  });
});
