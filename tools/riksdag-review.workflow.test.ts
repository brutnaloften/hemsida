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

  it('has a workflow_dispatch retry_max_cost_usd input', () => {
    const dispatchBlock = yaml.slice(
      yaml.indexOf('workflow_dispatch:'),
      yaml.indexOf('permissions:'),
    );
    expect(dispatchBlock).toMatch(/retry_max_cost_usd:/);
  });

  it('resolves the retry mode from vars.DATA_REVIEW_RETRY: unset -> shadow, on/off/shadow pass through, anything else -> off with a warning', () => {
    // epic hemsida-rbfg, design R-7/hemsida-rbfg.1 Q7: unset must default to shadow, never off or on.
    const retryModeStep = yaml.slice(
      yaml.indexOf('- name: Resolve retry mode'),
      yaml.indexOf('- name: Resolve retry cost cap'),
    );
    expect(retryModeStep).toMatch(/DATA_REVIEW_RETRY:\s*\$\{\{\s*vars\.DATA_REVIEW_RETRY\s*\}\}/);
    // The empty-string case (unset repo var) resolves to shadow.
    expect(retryModeStep).toMatch(/""\)\s*\n\s*MODE="shadow"/);
    // on/off/shadow pass through unchanged.
    expect(retryModeStep).toMatch(
      /off\s*\|\s*shadow\s*\|\s*on\)\s*\n\s*MODE="\$DATA_REVIEW_RETRY"/,
    );
    // Anything else defaults to off, with a warning, not silently to shadow or on.
    expect(retryModeStep).toMatch(/::warning::/);
    expect(retryModeStep).toMatch(/\*\)\s*\n(?:.*\n)*?\s*MODE="off"/);
    expect(retryModeStep).toMatch(/echo "mode=\$MODE" >> "\$GITHUB_OUTPUT"/);
  });

  it('resolves the retry budget through the shared resolver, with its own repo var name and fallback 5, never reusing vars.REVIEW_MAX_COST_USD', () => {
    const retryCostStep = yaml.slice(
      yaml.indexOf('- name: Resolve retry cost cap'),
      yaml.indexOf('- name: Run data-PR review'),
    );
    expect(retryCostStep).toMatch(/resolveMaxCostUsd/);
    expect(retryCostStep).toMatch(/repoVarName:\s*'vars\.REVIEW_RETRY_MAX_COST_USD'/);
    expect(retryCostStep).toMatch(/fallback:\s*5,/);
    expect(retryCostStep).toMatch(
      /DISPATCH_RETRY_MAX_COST_USD:\s*\$\{\{\s*inputs\.retry_max_cost_usd\s*\}\}/,
    );
    expect(retryCostStep).toMatch(
      /REPO_RETRY_MAX_COST_USD:\s*\$\{\{\s*vars\.REVIEW_RETRY_MAX_COST_USD\s*\}\}/,
    );
    expect(retryCostStep).not.toMatch(/vars\.REVIEW_MAX_COST_USD/);
  });

  it('passes --retry-mode and --retry-max-cost to review-data-pr.ts, resolved from the steps above, never a literal off/shadow/on in the run: script', () => {
    const reviewStep = yaml.slice(
      yaml.indexOf('- name: Run data-PR review'),
      yaml.indexOf('- name: Read the outcome'),
    );
    expect(reviewStep).toMatch(/RETRY_MODE:\s*\$\{\{\s*steps\.retry_mode\.outputs\.mode\s*\}\}/);
    expect(reviewStep).toMatch(
      /RETRY_MAX_COST_USD:\s*\$\{\{\s*steps\.retry_cost\.outputs\.retry_max_cost_usd\s*\}\}/,
    );
    expect(reviewStep).toMatch(/--retry-mode "\$RETRY_MODE"/);
    expect(reviewStep).toMatch(/--retry-max-cost "\$RETRY_MAX_COST_USD"/);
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

  it('passes --judge api, not the default `claude` kind, which refuses to run under ANTHROPIC_API_KEY', () => {
    // hemsida-evq9: a live run crashed because this step set ANTHROPIC_API_KEY (for --ci-api-billing)
    // but never --judge api, so review-data-pr.ts defaulted to the `claude` judge kind, which
    // explicitly refuses to run with an API key present (tools/lib/data-review/judge.ts).
    const reviewStep = yaml.slice(
      yaml.indexOf('Run data-PR review'),
      yaml.indexOf('Read the outcome'),
    );
    expect(reviewStep).toMatch(/--judge api/);
  });

  it('passes --pr-number, so verdict-history entries written by this run record it', () => {
    // hemsida-bxsc: without this, production revert entries in verdict-history.json got no
    // pr_number even though AC1 of hemsida-bss6.9 lists it as part of what's recorded.
    const reviewStep = yaml.slice(
      yaml.indexOf('Run data-PR review'),
      yaml.indexOf('Read the outcome'),
    );
    expect(reviewStep).toMatch(/PR_NUMBER:\s*\$\{\{\s*inputs\.pr_number\s*\}\}/);
    expect(reviewStep).toMatch(/--pr-number "\$PR_NUMBER"/);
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
      yaml.indexOf('- name: Dispatch deploy.yml'),
    );
    expect(mergeStep).toMatch(
      /gh pr merge "\$PR_NUMBER" --squash --delete-branch --match-head-commit/,
    );
    expect(mergeStep).toMatch(
      /if:\s*success\(\)\s*&&\s*steps\.outcome\.outputs\.action == 'merge'\s*&&\s*steps\.outcome\.outputs\.shadow == 'false'/,
    );
  });

  it('checks for a dedicated PR token via env (never secrets directly in an if:), and dispatches deploy.yml off that output after a successful merge', () => {
    // `secrets` cannot be read directly in a step `if:` condition — GitHub Actions rejects the
    // whole workflow file as invalid if it is. This asserts that constraint is actually respected:
    // no `if:` line anywhere in the file touches `secrets.` at all.
    const ifLines = [...yaml.matchAll(/^\s*if:\s*(.+)$/gm)].map((m) => m[1]!);
    expect(ifLines.length).toBeGreaterThan(0);
    for (const line of ifLines) {
      expect(line).not.toMatch(/secrets\./);
    }

    const tokenCheckStep = yaml.slice(
      yaml.indexOf('- name: Check for a dedicated PR token'),
      yaml.indexOf('- name: Checkout PR head'),
    );
    expect(tokenCheckStep).toMatch(
      /HAS_PR_TOKEN:\s*\$\{\{\s*secrets\.RIKSDAG_PR_TOKEN != ''\s*\}\}/,
    );
    expect(tokenCheckStep).toMatch(/has_pr_token=\$HAS_PR_TOKEN/);

    const dispatchStep = yaml.slice(
      yaml.indexOf('- name: Dispatch deploy.yml'),
      yaml.indexOf('- name: Escalate'),
    );
    expect(dispatchStep).toMatch(/gh workflow run deploy\.yml/);
    expect(dispatchStep).toMatch(/if:\s*steps\.merge\.outcome == 'success'/);
    expect(dispatchStep).toMatch(/steps\.pr_token\.outputs\.has_pr_token == 'false'/);
  });

  it('every env: expression using a status-check function would be invalid — asserts none exist', () => {
    // Status-check functions (success(), failure(), cancelled(), always()) are only valid inside an
    // `if:` condition; GitHub Actions does not process them anywhere else, including `env:`. Only
    // actual `${{ ... }}` expression values are checked here, not comment lines that merely mention
    // these function names in prose.
    const envBlocks = [...yaml.matchAll(/env:\n((?:\s{10,}\S.*\n)+)/g)].map((m) => m[1]!);
    expect(envBlocks.length).toBeGreaterThan(0);
    for (const block of envBlocks) {
      const valueLines = block
        .split('\n')
        .filter((line) => !line.trim().startsWith('#'))
        .join('\n');
      expect(valueLines).not.toMatch(/\b(success|failure|cancelled|always)\(\)/);
    }
  });

  it('escalation runs on failure() and on outcome escalate, but only once the PR itself validated, labels the PR, opens/updates an issue, and exits non-zero', () => {
    const escalateStep = yaml.slice(yaml.lastIndexOf('- name: Escalate'));
    expect(escalateStep).toMatch(
      /if:\s*\(failure\(\)\s*\|\|\s*steps\.outcome\.outputs\.action == 'escalate'\)\s*&&\s*steps\.pr\.outcome == 'success'/,
    );
    expect(escalateStep).toMatch(/needs-human-review/);
    expect(escalateStep).toMatch(/riksdag-review-escalation/);
    expect(escalateStep).toMatch(/gh issue create|gh issue comment/);
    expect(escalateStep).toMatch(/exit 1/);
  });

  it('the Post review comment and Escalate steps both require the PR to have validated first', () => {
    const commentStep = yaml.slice(
      yaml.lastIndexOf('- name: Post review comment'),
      yaml.indexOf('- name: Merge'),
    );
    expect(commentStep).toMatch(/if:\s*always\(\)\s*&&\s*steps\.pr\.outcome == 'success'/);
  });

  it('validates the PR from a single gh pr view snapshot: numeric pr_number, same-repo, base main', () => {
    const validateStep = yaml.slice(
      yaml.indexOf('- name: Validate the PR'),
      yaml.indexOf('- name: Check for a dedicated PR token'),
    );
    expect(validateStep).toMatch(/\^\[0-9\]\+\$/); // numeric pr_number check
    expect(validateStep).toMatch(/isCrossRepository/);
    expect(validateStep).toMatch(/GH_REPO:\s*\$\{\{\s*github\.repository\s*\}\}/);
    expect(validateStep).toMatch(/BASE_REF.*!=.*main|!= "main"/s);
    // Exactly one `gh pr view` call for the whole validation snapshot (plus the --json flag listing
    // every field it needs), never several separate calls that could see an inconsistent PR state.
    expect([...validateStep.matchAll(/gh pr view/g)]).toHaveLength(1);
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
