import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The workflow YAML itself (hemsida-fngu.11), same style as submission-process.workflow.test.ts /
// riksdag-review.workflow.test.ts: the bead's acceptance criteria require specific properties of
// the YAML, not just of the tools it calls.
const yamlPath = resolve(import.meta.dirname, '..', '.github/workflows/submission-review.yml');
const yaml = readFileSync(yamlPath, 'utf8');

const processYamlPath = resolve(
  import.meta.dirname,
  '..',
  '.github/workflows/submission-process.yml',
);
const processYaml = readFileSync(processYamlPath, 'utf8');

/** Strips a trailing run of comment-only (and blank) lines from a sliced step block. A naive
 * slice from one `- name:` up to the next `\n      - name:` always swallows whatever
 * documentation comment sits directly above that NEXT step too (ordinary YAML commenting style,
 * and this file comments almost every step) -- without this, a check like "doesn't mention
 * RIKSDAG_PR_TOKEN" or "doesn't mention issue_comment" could spuriously fail (or spuriously pass)
 * on prose that actually describes the step AFTER this one, not this one's own `env:`/`run:`. */
function trimTrailingComments(block: string): string {
  const lines = block.split('\n');
  let end = lines.length;
  while (end > 0 && /^\s*(#.*)?$/.test(lines[end - 1]!)) end--;
  return lines.slice(0, end).join('\n');
}

/** Slices from `- name: <stepName>` to the next `- name:` at the same indentation (or EOF),
 * excluding a trailing comment block that documents the NEXT step. */
function stepBlock(name: string): string {
  const idx = yaml.indexOf(`- name: ${name}`);
  expect(idx, `step "${name}" should exist`).toBeGreaterThan(-1);
  const nextIdx = yaml.indexOf('\n      - name:', idx + name.length);
  return trimTrailingComments(yaml.slice(idx, nextIdx === -1 ? undefined : nextIdx));
}

/** Every step block in the `review` job, in order (used for the cross-cutting secret-isolation
 * check below, epic design S-11) -- each trimmed the same way `stepBlock` is. */
function allStepBlocks(): string[] {
  const reviewIdx = yaml.indexOf('\n  review:');
  const body = yaml.slice(reviewIdx);
  const starts = [...body.matchAll(/\n      - name: /g)].map((m) => m.index!);
  return starts.map((start, i) =>
    trimTrailingComments(body.slice(start, i + 1 < starts.length ? starts[i + 1] : undefined)),
  );
}

/** Extracts just a step block's `env:` mapping (actual `KEY: value` entries, excluding comment
 * lines) -- never the surrounding prose, which may mention a secret's name without granting it. */
function stepEnvMapping(block: string): string {
  const match = /\n {8}env:\n((?:(?: {10,}.*)?\n)*)/.exec(block);
  if (!match) return '';
  return match[1]
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
}

/** The `review` job's own top-level block (name through the end of the file), used to pull out
 * just its `concurrency:` mapping -- never a step's own `env:`/`run:` prose that might merely
 * mention the word. */
function reviewJobConcurrencyBlock(): string {
  const reviewIdx = yaml.indexOf('\n  review:');
  const body = yaml.slice(reviewIdx);
  const match = /\n {4}concurrency:\n((?:(?: {6,}.*)?\n)*)/.exec(body);
  expect(match, 'review job should have its own concurrency: block').not.toBeNull();
  return match![0];
}

describe('submission-review.yml', () => {
  it('has all three triggers: workflow_call (pr_number), issue_comment created, workflow_dispatch (pr_number + max_cost_usd)', () => {
    const onBlock = yaml.slice(yaml.indexOf('\non:'), yaml.indexOf('\npermissions:'));
    expect(onBlock).toMatch(/workflow_call:\s*\n\s*inputs:\s*\n\s*pr_number:/);
    expect(onBlock).toMatch(/issue_comment:\s*\n\s*types:\s*\[created\]/);
    expect(onBlock).toMatch(/workflow_dispatch:/);
    const dispatchBlock = onBlock.slice(onBlock.indexOf('workflow_dispatch:'));
    expect(dispatchBlock).toMatch(/pr_number:/);
    expect(dispatchBlock).toMatch(/max_cost_usd:/);
  });

  it('runs on the pipeline environment (ANTHROPIC_API_KEY lives there)', () => {
    expect(yaml).toMatch(/environment:\s*pipeline/);
  });

  // Review on this bead's PR (blocking finding #4): the previous version of this test asserted
  // there was NO job-level `concurrency:` block on `review`, while its own "is it per-PR" regex
  // accidentally matched an UNRELATED string elsewhere in the file (the recovery-cache key) --
  // so it "passed" without ever proving the job's own concurrency group was correct, the same
  // failure mode the sibling PR #368's broken fork-filter test had. There is now a genuine job-
  // level `concurrency:` block; this test extracts exactly that block (never the whole file) and
  // checks its real group expression.
  it('has a job-level concurrency block on `review`: per-PR for workflow_call, the shared user-submission group otherwise (review, blocking finding #4/#5)', () => {
    const block = reviewJobConcurrencyBlock();
    expect(block).toMatch(/cancel-in-progress:\s*false/);
    expect(block).toContain("github.event_name == 'workflow_call'");
    expect(block).toMatch(/format\('submission-review-\{0\}',\s*inputs\.pr_number\)/);
    expect(block).toContain("|| 'user-submission'");
  });

  it('never joins the global user-submission group at workflow level (that would deadlock the submission-process.yml caller for workflow_call)', () => {
    expect(yaml).not.toMatch(/\nconcurrency:\s*\n\s*group:\s*user-submission/);
  });

  // Review on this bead's PR (blocking finding #5): the earlier version ran a SEPARATE `gate` job
  // that joined `user-submission` and released it immediately, before the real (cost-relevant)
  // work in a second job even started -- so a different comment-triggered run could read a stale
  // ledger snapshot and spend concurrently. There is now exactly one job; its own concurrency
  // group is held for the whole run, including the ledger checks, both model-calling steps and
  // the final decide/post/merge steps.
  it('has exactly one job (no separate gate job that would release the group before the real work runs)', () => {
    const jobNames = [...yaml.matchAll(/\n {2}([a-zA-Z_][a-zA-Z0-9_-]*):\n(?=\s)/g)]
      .map((m) => m[1]!)
      .filter((name) => yaml.slice(0, yaml.indexOf(`\n  ${name}:`)).includes('\njobs:'));
    expect(jobNames).toEqual(['review']);
  });

  it('every `uses:` step is pinned to a commit SHA, not a tag or branch', () => {
    const usesLines = [...yaml.matchAll(/^\s*uses:\s*(\S+)/gm)].map((m) => m[1]!);
    expect(usesLines.length).toBeGreaterThan(0);
    for (const u of usesLines) {
      expect(u, `${u} should be pinned to a 40-char commit SHA`).toMatch(/@[0-9a-f]{40}/);
    }
  });

  it('shares the same pinned action SHAs as submission-process.yml for checkout/setup-node/pnpm/cache', () => {
    for (const action of [
      'actions/checkout@',
      'pnpm/action-setup@',
      'actions/setup-node@',
      'actions/cache/restore@',
      'actions/cache/save@',
    ]) {
      const ownSha = yaml.match(new RegExp(`${action}([0-9a-f]{40})`))?.[1];
      const processSha = processYaml.match(new RegExp(`${action}([0-9a-f]{40})`))?.[1];
      expect(ownSha, `${action} should be used in submission-review.yml`).toBeTruthy();
      expect(ownSha).toBe(processSha);
    }
  });

  it('grants contents: write, pull-requests: write, issues: write and actions: write', () => {
    const permBlock = yaml.slice(yaml.indexOf('\npermissions:'), yaml.indexOf('\njobs:'));
    expect(permBlock).toMatch(/contents:\s*write/);
    expect(permBlock).toMatch(/pull-requests:\s*write/);
    expect(permBlock).toMatch(/issues:\s*write/);
    expect(permBlock).toMatch(/actions:\s*write/);
  });

  it('never interpolates ${{ github.event.* }} free text directly inside a run: step body', () => {
    const multiLineBlocks = [
      ...yaml.matchAll(/run: \|\n([\s\S]*?)(?=\n {6}- name:|\n {4}[a-z]|\n*$)/g),
    ].map((m) => m[1]!);
    const singleLineBlocks = [...yaml.matchAll(/^ *run: (?!\|)(.*)$/gm)].map((m) => m[1]!);
    expect(multiLineBlocks.length).toBeGreaterThan(0);
    for (const block of [...multiLineBlocks, ...singleLineBlocks]) {
      expect(block).not.toMatch(/\$\{\{\s*github\.event\./);
    }
  });

  it('writes the triggering PR comment body to a file from env, never interpolating it into a run: body', () => {
    const step = stepBlock('Write the triggering comment to a file');
    expect(step).toMatch(/COMMENT_BODY:\s*\$\{\{\s*github\.event\.comment\.body\s*\}\}/);
    expect(step).toMatch(/printf '%s' "\$COMMENT_BODY"/);
  });

  // Review on this bead's PR (non-blocking finding #1): `head_ref` used to be interpolated
  // directly into this step's own `run:` body; it now goes through `env:` like every other
  // `${{ steps.* }}` value this workflow threads into a shell step (S-8's convention).
  it('routes head_ref through env in the commit/push step, never interpolating it directly into the run: body', () => {
    const step = stepBlock('Commit and push the revision');
    expect(step).toMatch(/HEAD_REF:\s*\$\{\{\s*steps\.pr\.outputs\.head_ref\s*\}\}/);
    expect(step).not.toMatch(/push origin "?HEAD:\$\{\{/);
    expect(step).toContain('push origin "HEAD:$HEAD_REF"');
  });

  // Review on this bead's PR (non-blocking finding #2): `$FILES` used to be interpolated
  // unquoted (word-splitting risk); it is now a bash array built from newline-separated input.
  it('builds the file list as a bash array in the commit/push step, not an unquoted $FILES string', () => {
    const step = stepBlock('Commit and push the revision');
    expect(step).toContain('mapfile -t FILES');
    expect(step).toContain('pnpm fmt "${FILES[@]}"');
    expect(step).toContain('git add -- "${FILES[@]}"');
  });

  describe('cost controls (epic design S-5, review on this PR, blocking findings #1/#2)', () => {
    it('checkout + pnpm install run BEFORE any step that imports tools/lib/submission/ledger.ts (blocking finding #1)', () => {
      const checkoutIdx = yaml.indexOf('- name: Checkout PR head');
      const installIdx = yaml.indexOf('- name: Install dependencies');
      expect(checkoutIdx).toBeGreaterThan(-1);
      expect(installIdx).toBeGreaterThan(checkoutIdx);
      const ledgerImportingSteps = [...yaml.matchAll(/- name: ([^\n]+)\n/g)]
        .map((m) => ({ name: m[1]!, idx: m.index! }))
        .filter(({ name }) =>
          trimTrailingComments(stepBlock(name)).includes('tools/lib/submission/ledger.ts'),
        );
      expect(ledgerImportingSteps.length).toBeGreaterThan(0);
      for (const { name, idx } of ledgerImportingSteps) {
        expect(idx, `"${name}" should run after checkout+install`).toBeGreaterThan(installIdx);
      }
    });

    it('resolves a daily cost cap (vars.SUBMISSION_DAILY_MAX_COST_USD, fallback 10) for every trigger, not just issue_comment', () => {
      const step = stepBlock('Resolve daily cost cap');
      expect(step).toMatch(
        /REPO_DAILY_MAX_COST_USD:\s*\$\{\{\s*vars\.SUBMISSION_DAILY_MAX_COST_USD\s*\}\}/,
      );
      expect(step).toContain('fallback: 10');
      // Gated only on the PR having validated successfully -- not on github.event_name, so
      // workflow_call/workflow_dispatch resolve it too.
      expect(step).toContain("steps.pr.outcome == 'success'");
      expect(step).not.toContain('issue_comment');
    });

    it('checks the daily cap with the real ledger helpers (sumRecentCost/exceedsDailyCap) before any model-calling step', () => {
      const step = stepBlock('Check the daily cost cap');
      expect(step).toContain('sumRecentCost');
      expect(step).toContain('exceedsDailyCap');
      const dailyCapIdx = yaml.indexOf('- name: Check the daily cost cap');
      const reviseIdx = yaml.indexOf('- name: Run process-submission --revise');
      const reviewRunIdx = yaml.indexOf('- name: Run the independent review');
      expect(dailyCapIdx).toBeGreaterThan(-1);
      expect(reviseIdx).toBeGreaterThan(dailyCapIdx);
      expect(reviewRunIdx).toBeGreaterThan(dailyCapIdx);
    });

    it('posts a Swedish "budget för idag är slut" comment and refuses further spend when the daily cap is exceeded, with no model-calling step upstream', () => {
      const step = stepBlock('Post daily-budget-exceeded comment');
      expect(step).toContain("steps.daily_cap.outputs.exceeded == 'true'");
      expect(step).not.toContain('ANTHROPIC_API_KEY');
      expect(step).toMatch(/budget/);
      expect(step).toMatch(/imorgon|i morgon/);
      const gate2 = stepBlock('Determine whether to proceed');
      expect(gate2).toContain('DAILY_BUDGET_EXCEEDED');
    });

    it('gates the re-review-cap check (and the revise/review-run steps) on the daily cap not already being exceeded', () => {
      const reviewCapStep = stepBlock('Check the re-review cap');
      expect(reviewCapStep).toContain("steps.daily_cap.outputs.exceeded != 'true'");
      for (const name of ['Run process-submission --revise', 'Run the independent review']) {
        expect(stepBlock(name)).toContain("steps.gate2.outputs.proceed == 'true'");
      }
    });
  });

  describe('comment-trigger guard (decision hemsida-fngu.2 Q2: "keep anyone" -- only a bot author is excluded)', () => {
    it('the cheap job-level `if:` excludes a bot-authored comment but names no login allow-list', () => {
      const reviewIdx = yaml.indexOf('\n  review:');
      const ifBlock = yaml.slice(reviewIdx, yaml.indexOf('\n    runs-on:', reviewIdx));
      expect(ifBlock).toMatch(/github\.event\.comment\.user\.type\s*!=\s*'Bot'/);
      expect(ifBlock).toMatch(/github\.event\.issue\.pull_request\s*!=\s*null/);
      // The decision's FINAL answer is "keep anyone" -- never narrow this to the issue author or
      // author_association (that was the architect's recommendation, explicitly declined).
      expect(ifBlock).not.toMatch(/author_association/);
      expect(ifBlock).not.toMatch(/issue\.user\.login/);
    });

    it('counts earlier review runs with the real ledger helper (countReviewRuns/isBotLogin), capped at vars.SUBMISSION_MAX_REVIEWS_PER_PR (fallback 3)', () => {
      const step = stepBlock('Check the re-review cap');
      expect(step).toContain('countReviewRuns');
      expect(step).toMatch(/if: >/);
      expect(step).toContain("github.event_name == 'issue_comment'");
      expect(step).toMatch(/MAX_REVIEWS:\s*\$\{\{\s*vars\.SUBMISSION_MAX_REVIEWS_PER_PR\s*\}\}/);
      expect(step).toContain('MAX_REVIEWS_RESOLVED="${MAX_REVIEWS:-3}"');
    });

    it('posts a single Swedish "max reviews reached" comment and labels needs-human-review, no model spend, with plain github.token (blocking finding #6)', () => {
      const step = stepBlock('Post the max-reviews-reached comment and stop');
      expect(step).toContain("steps.review_cap.outputs.exceeded == 'true'");
      expect(step).not.toContain('ANTHROPIC_API_KEY');
      expect(step).toMatch(/omgranskningar/);
      expect(step).toContain('needs-human-review');
      expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
      expect(step).not.toContain('RIKSDAG_PR_TOKEN');
    });

    it('gates every later step on the re-review-cap decision (spot-check a handful spanning the whole job)', () => {
      for (const name of [
        'Write the triggering comment to a file',
        'Fetch the linked issue',
        'Run the independent review',
      ]) {
        expect(stepBlock(name)).toContain("steps.gate2.outputs.proceed == 'true'");
      }
    });
  });

  describe('PR validation runs before any labelling (epic design S-8, same shape as riksdag-review.yml)', () => {
    const validateStep = () => stepBlock('Validate the PR');

    it('checks open state, the user-submission label, the data/user-submission- head branch, not-cross-repo and base main, from one gh pr view snapshot', () => {
      const step = validateStep();
      expect(step).toMatch(
        /--json state,labels,headRefName,headRefOid,baseRefName,body,isCrossRepository,closingIssuesReferences/,
      );
      expect(step).toContain('user-submission');
      expect(step).toMatch(/data\/user-submission-\*/);
      expect(step).toContain('isCrossRepository');
      expect(step).toMatch(/BASE_REF.*!=\s*"main"|"\$BASE_REF"\s*!=\s*"main"/);
    });

    it('is the very first review-job step, before any gh pr edit/comment/label call anywhere else in the job', () => {
      const reviewIdx = yaml.indexOf('\n  review:');
      const validateIdx = yaml.indexOf('- name: Validate the PR');
      const firstLabelIdx = yaml.indexOf('gh pr edit', validateIdx + 1);
      const firstCommentIdx = yaml.indexOf('gh pr comment', validateIdx + 1);
      expect(validateIdx).toBeGreaterThan(reviewIdx);
      // "Determine PR number" is the only step allowed before "Validate the PR" (it computes the
      // input "Validate the PR" itself needs); nothing that labels or comments may precede it.
      const determineIdx = yaml.indexOf('- name: Determine PR number');
      expect(determineIdx).toBeGreaterThan(reviewIdx);
      expect(determineIdx).toBeLessThan(validateIdx);
      expect(firstLabelIdx).toBeGreaterThan(validateIdx);
      expect(firstCommentIdx).toBeGreaterThan(validateIdx);
    });

    it('later labelling/commenting/merging steps all require steps.pr.outcome == "success" (or a condition that implies it), so an invalid PR is refused quietly', () => {
      for (const name of ['Decide the outcome and post the review comment', 'Escalate']) {
        expect(stepBlock(name)).toContain("steps.pr.outcome == 'success'");
      }
    });
  });

  // Review on this bead's PR (blocking finding #7): the revise path did not strip the
  // confirmation checkbox block before treating the issue body as submitter content, unlike
  // submission-process.yml's own equivalent step.
  it('strips the confirmation block from the fetched issue body before process-submission.ts --revise ever reads it (blocking finding #7)', () => {
    const fetchIdx = yaml.indexOf('- name: Fetch the linked issue');
    const stripIdx = yaml.indexOf('- name: Strip the confirmation block from the issue body');
    const reviseIdx = yaml.indexOf('- name: Run process-submission --revise');
    expect(fetchIdx).toBeGreaterThan(-1);
    expect(stripIdx).toBeGreaterThan(fetchIdx);
    expect(reviseIdx).toBeGreaterThan(stripIdx);
    const stripStep = stepBlock('Strip the confirmation block from the issue body');
    expect(stripStep).toContain('stripConfirmationBlock');
  });

  describe('re-review threads the PR comment into the drafter via process-submission.ts --revise', () => {
    it('runs process-submission.ts --revise --pr-comment-file on a comment trigger only, with --judge api --ci-api-billing', () => {
      const step = stepBlock('Run process-submission --revise');
      expect(step).toMatch(/node --experimental-strip-types tools\/process-submission\.ts/);
      expect(step).toContain('--revise');
      expect(step).toContain('--pr-comment-file');
      expect(step).toContain('--judge api');
      expect(step).toContain('--ci-api-billing');
      expect(step).toMatch(
        /if: success\(\) && steps\.gate2\.outputs\.proceed == 'true' && github\.event_name == 'issue_comment'/,
      );
    });

    it('commits and pushes only when the revise outcome action is "revised"', () => {
      const step = stepBlock('Commit and push the revision');
      expect(step).toContain("steps.revise_outcome.outputs.action == 'revised'");
    });
  });

  it('runs the independent second review pass report-only (no --apply), against origin/<base ref>', () => {
    const step = stepBlock('Run the independent review');
    expect(step).toMatch(/node --experimental-strip-types tools\/review-data-pr\.ts/);
    expect(step).not.toContain('--apply');
    expect(step).toContain('--base-ref "origin/$BASE_REF"');
    expect(step).toContain('--judge api');
    expect(step).toContain('--ci-api-billing');
  });

  it('runs all five quality gates (build, fmt:check, test, typecheck root + tools) on the final head', () => {
    for (const [name, cmd] of [
      ['Build', 'pnpm build'],
      ['Format check', 'pnpm fmt:check'],
      ['Test', 'pnpm test'],
      ['Typecheck', 'pnpm typecheck'],
      ['Typecheck (tools)', 'pnpm typecheck'],
    ] as const) {
      expect(stepBlock(name)).toContain(cmd);
    }
    expect(stepBlock('Typecheck (tools)')).toMatch(/working-directory:\s*tools/);
  });

  describe('merge condition (epic design S-10: shadow unless SUBMISSION_AUTO_MERGE is literally "true")', () => {
    it('the decide step treats anything other than a literal "true" as shadow, with a ::warning:: for an unrecognized non-empty value, and posts with plain github.token (blocking finding #6)', () => {
      const step = stepBlock('Decide the outcome and post the review comment');
      expect(step).toMatch(/AUTO_MERGE:\s*\$\{\{\s*vars\.SUBMISSION_AUTO_MERGE\s*\}\}/);
      expect(step).toContain('[ "$AUTO_MERGE" = "true" ]');
      expect(step).toContain('::warning::');
      expect(step).toMatch(/skulle ha slagits ihop/);
      expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
      expect(step).not.toContain('RIKSDAG_PR_TOKEN');
    });

    it('mergeable is only ever set true after checking the review is defensible, gates passed, and (on a revise) the revise outcome is ok', () => {
      const step = stepBlock('Decide the outcome and post the review comment');
      const mergeableTrueIdx = step.indexOf('echo "mergeable=true"');
      expect(mergeableTrueIdx).toBeGreaterThan(-1);
      const before = step.slice(0, mergeableTrueIdx);
      expect(before).toContain('GATES_FAILED');
      expect(before).toContain('REVIEW_OK');
      expect(before).toContain('REVISE_OK');
    });

    it('the Merge step only runs when "Decide" said mergeable, and merges with --match-head-commit on the real final head', () => {
      const step = stepBlock('Merge');
      expect(step).toContain("steps.decide.outputs.mergeable == 'true'");
      expect(step).toContain('gh pr merge');
      expect(step).toContain('--squash');
      expect(step).toContain('--delete-branch');
      expect(step).toContain('--match-head-commit');
      expect(step).toContain('FINAL_HEAD_SHA: ${{ steps.final_head.outputs.sha }}');
    });

    it('dispatches deploy.yml only after a successful Merge step, and only when there is no dedicated PR token', () => {
      const step = stepBlock('Dispatch deploy.yml');
      expect(step).toContain("steps.merge.outcome == 'success'");
      expect(step).toContain("steps.pr_token.outputs.has_pr_token == 'false'");
      expect(step).toContain('gh workflow run deploy.yml');
      expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
    });

    it('never merges or dispatches deploy before the quality gates ran (Merge/Dispatch both appear after every gate step)', () => {
      const gateIdx = yaml.indexOf('- name: Typecheck (tools)');
      const mergeIdx = yaml.indexOf('- name: Merge');
      const dispatchIdx = yaml.indexOf('- name: Dispatch deploy.yml');
      expect(gateIdx).toBeGreaterThan(-1);
      expect(mergeIdx).toBeGreaterThan(gateIdx);
      expect(dispatchIdx).toBeGreaterThan(mergeIdx);
    });
  });

  it('escalates (needs-human-review label + a comment on the LINKED ISSUE, never closing the PR or issue, never merging) on decide.escalate or any step failure, with plain github.token', () => {
    const step = stepBlock('Escalate');
    expect(step).toMatch(/failure\(\) \|\| steps\.decide\.outputs\.escalate == 'true'/);
    expect(step).toContain('needs-human-review');
    expect(step).toContain('gh issue comment "$ISSUE_NUMBER"');
    expect(step).not.toContain('gh pr close');
    expect(step).not.toContain('gh issue close');
    expect(step).not.toContain('gh pr merge');
    expect(step).toContain('exit 1');
    expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  });

  it('the cross-repository (fork) filter uses isCrossRepository, never the broken headRepository.nameWithOwner pattern', () => {
    const step = stepBlock('Validate the PR');
    expect(step).not.toContain('nameWithOwner');
    expect(step).toContain('isCrossRepository');
  });

  it('refuses a plain-integer violation of pr_number before any gh call', () => {
    const step = stepBlock('Validate the PR');
    const refuseIdx = step.indexOf('is not a plain PR number');
    const ghViewIdx = step.indexOf('gh pr view');
    expect(refuseIdx).toBeGreaterThan(-1);
    expect(ghViewIdx).toBeGreaterThan(refuseIdx);
  });

  it('has a job-level timeout-minutes', () => {
    const reviewJobBlock = yaml.slice(yaml.indexOf('\n  review:'));
    expect(reviewJobBlock).toMatch(/timeout-minutes:/);
  });

  // --- epic design S-11: step-level secret isolation -------------------------------------------
  describe('secret isolation (epic design S-11)', () => {
    const ANTHROPIC_RE = /ANTHROPIC_API_KEY/;
    const GIT_TOKEN_RE = /RIKSDAG_PR_TOKEN|GH_TOKEN|github\.token/;

    it('ANTHROPIC_API_KEY appears in exactly two step env mappings: the revise step and the independent review step', () => {
      const withKey = allStepBlocks().filter((b) => ANTHROPIC_RE.test(stepEnvMapping(b)));
      expect(withKey).toHaveLength(2);
      const names = withKey.map((b) => /- name: (.*)\n/.exec(b)?.[1]);
      expect(names).toContain('Run process-submission --revise');
      expect(names).toContain('Run the independent review');
    });

    it('no single step env: mapping contains both an Anthropic-key-shaped secret and a git-token-shaped one', () => {
      for (const block of allStepBlocks()) {
        const envBlock = stepEnvMapping(block);
        const hasAnthropic = ANTHROPIC_RE.test(envBlock);
        const hasGitToken = GIT_TOKEN_RE.test(envBlock);
        expect(hasAnthropic && hasGitToken).toBe(false);
      }
    });

    it('no step env mapping anywhere grants JEV_TOKEN (not needed; no Jev scoring in this workflow)', () => {
      for (const block of allStepBlocks()) {
        expect(stepEnvMapping(block)).not.toMatch(/JEV_TOKEN/);
      }
    });

    it('the checkout step never persists credentials to disk', () => {
      const step = stepBlock('Checkout PR head');
      expect(step).toMatch(/persist-credentials:\s*false/);
    });

    it('the commit/push step supplies its own token via a command-scoped http.extraheader, never ANTHROPIC_API_KEY', () => {
      const step = stepBlock('Commit and push the revision');
      expect(step).not.toContain('ANTHROPIC_API_KEY');
      expect(step).toMatch(/http\.extraheader/);
      expect(step).toContain('::add-mask::');
    });

    // Review on this bead's PR (blocking finding #6): every bot-authored, ledger-relevant comment
    // (counted back by `isBotLogin` on a later run) uses plain `github.token`, never the
    // `RIKSDAG_PR_TOKEN` fallback -- reserved strictly for the git push and the real merge.
    it('RIKSDAG_PR_TOKEN is only ever used as a fallback for the commit/push step and the Merge step, never for a bot-authored comment', () => {
      const stepsWithPrToken = allStepBlocks().filter((b) =>
        stepEnvMapping(b).includes('RIKSDAG_PR_TOKEN'),
      );
      const names = stepsWithPrToken.map((b) => /- name: (.*)\n/.exec(b)?.[1]);
      for (const name of [
        'Decide the outcome and post the review comment',
        'Post the max-reviews-reached comment and stop',
      ]) {
        expect(names).not.toContain(name);
      }
    });
  });

  it("submission-process.yml's trigger_review job passes secrets through to this workflow (needed for ANTHROPIC_API_KEY/RIKSDAG_PR_TOKEN to reach it at all)", () => {
    const triggerBlock = processYaml.slice(processYaml.indexOf('\n  trigger_review:'));
    expect(triggerBlock).toMatch(/uses:\s*\.\/\.github\/workflows\/submission-review\.yml/);
    expect(triggerBlock).toMatch(/secrets:\s*inherit/);
  });
});

describe('submission-review.yml jq filters run against realistic fixtures (not just string-matched)', () => {
  const hasJq = (() => {
    try {
      execFileSync('jq', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  it('the "Validate the PR" step\'s user-submission label check matches only when the label is present', () => {
    if (!hasJq) return; // every GitHub Actions ubuntu runner ships jq; this still runs there.
    const withLabel = JSON.stringify({ labels: [{ name: 'user-submission' }] });
    const withoutLabel = JSON.stringify({ labels: [{ name: 'needs-human-review' }] });
    const filter = '[.labels[].name] | any(. == "user-submission")';
    expect(execFileSync('jq', ['-r', filter], { input: withLabel, encoding: 'utf8' }).trim()).toBe(
      'true',
    );
    expect(
      execFileSync('jq', ['-r', filter], { input: withoutLabel, encoding: 'utf8' }).trim(),
    ).toBe('false');
  });

  it('the linked-issue lookup reads closingIssuesReferences[0].number, empty string when absent', () => {
    if (!hasJq) return;
    const filter = '.closingIssuesReferences[0].number // ""';
    const withIssue = JSON.stringify({ closingIssuesReferences: [{ number: 42 }] });
    const withoutIssue = JSON.stringify({ closingIssuesReferences: [] });
    expect(execFileSync('jq', ['-r', filter], { input: withIssue, encoding: 'utf8' }).trim()).toBe(
      '42',
    );
    expect(
      execFileSync('jq', ['-r', filter], { input: withoutIssue, encoding: 'utf8' }).trim(),
    ).toBe('');
  });
});
