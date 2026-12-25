import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  envHoldsSecret,
  envMappingText,
  parseWorkflowSteps,
} from './lib/workflow-secrets-check.ts';

// The workflow YAML itself (hemsida-fngu.10), same style as submission-intake.workflow.test.ts /
// riksdag-review.workflow.test.ts: the bead's acceptance criteria require specific properties of
// the YAML, not just of the tools it calls.
const yamlPath = resolve(import.meta.dirname, '..', '.github/workflows/submission-process.yml');
const yaml = readFileSync(yamlPath, 'utf8');

/** Slices from `- name: <stepName>` to the next `- name:` at the same indentation (or EOF). */
function stepBlock(name: string): string {
  const idx = yaml.indexOf(`- name: ${name}`);
  expect(idx, `step "${name}" should exist`).toBeGreaterThan(-1);
  const nextIdx = yaml.indexOf('\n      - name:', idx + name.length);
  return yaml.slice(idx, nextIdx === -1 ? undefined : nextIdx);
}

/** Every step block in the `process` job, in order (used for the cross-cutting secret-isolation
 * check below, epic design S-11). */
function allStepBlocks(): string[] {
  const jobsIdx = yaml.indexOf('\njobs:');
  const body = yaml.slice(jobsIdx);
  const starts = [...body.matchAll(/\n      - name: /g)].map((m) => m.index!);
  return starts.map((start, i) =>
    body.slice(start, i + 1 < starts.length ? starts[i + 1] : undefined),
  );
}

/** Extracts just a step block's `env:` mapping (actual `KEY: value` entries, excluding comment
 * lines) -- never the surrounding prose, which may mention a secret's name without granting it
 * (e.g. "NO ANTHROPIC_API_KEY anywhere in this block"). Step-level keys (`name`/`id`/`if`/`env`/
 * `run`/...) sit at 8-space indentation; `env:`'s own entries sit at 10+. */
function stepEnvMapping(block: string): string {
  const match = /\n {8}env:\n((?:(?: {10,}.*)?\n)*)/.exec(block);
  if (!match) return '';
  return match[1]
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
}

describe('submission-process.yml', () => {
  it('triggers on issues opened (web submissions only, hemsida-taop) and edited, and workflow_dispatch with issue_number/max_cost_usd', () => {
    const onBlock = yaml.slice(yaml.indexOf('\non:'), yaml.indexOf('\npermissions:'));
    expect(onBlock).toMatch(/issues:\s*\n\s*types:\s*\[opened, edited\]/);
    expect(onBlock).toMatch(/workflow_dispatch:/);
    expect(onBlock).toMatch(/issue_number:/);
    expect(onBlock).toMatch(/max_cost_usd:/);
  });

  it('gates the gate job on the user-submission label, open state, and sender == issue author (or a manual dispatch)', () => {
    // hemsida-zfj0: the real genuine-confirmation check now lives in the ungrouped `gate` job,
    // not inside the grouped `process` job body -- this cheap pre-filter `if:` is evaluated
    // before `gate` even starts, so a wrong-label/closed-issue/wrong-sender edit never gets far
    // enough to run the confirmation check at all, let alone enter the concurrency group.
    const jobsBlock = yaml.slice(yaml.indexOf('\n  gate:'), yaml.indexOf('\n  process:'));
    expect(jobsBlock).toContain("github.event_name == 'workflow_dispatch'");
    expect(jobsBlock).toMatch(
      /contains\(github\.event\.issue\.labels\.\*\.name,\s*'user-submission'\)/,
    );
    expect(jobsBlock).toContain("github.event.issue.state == 'open'");
    expect(jobsBlock).toContain('github.event.sender.login == github.event.issue.user.login');
  });

  it('splits the single process job into an UNGROUPED gate job (cheap pre-filter + the real genuine-confirmation check) and a GROUPED process job that only runs once gate passes (hemsida-zfj0)', () => {
    // The `gate` job has NO concurrency: block at all -- a non-confirming edit (a typo fix, an
    // unticking/reticking that never becomes genuine) is turned away here, cheaply, before it
    // could ever enter the shared group and potentially cancel a different submitter's
    // genuinely-pending confirmation run (the race window this bead closes).
    const gateBlock = yaml.slice(yaml.indexOf('\n  gate:'), yaml.indexOf('\n  process:'));
    expect(gateBlock).not.toMatch(/\n {4}concurrency:/);
    expect(gateBlock).toContain('isGenuineConfirmation');

    // The `process` job is the ONLY job carrying the shared `user-submission` concurrency group,
    // depends on `gate`, and only runs once `gate` has decided to proceed (a genuine confirmation,
    // or a manual workflow_dispatch) -- so only a genuinely-confirmed submission ever joins the
    // group.
    const processBlock = yaml.slice(
      yaml.indexOf('\n  process:'),
      yaml.indexOf('\n  trigger_review:'),
    );
    expect(processBlock).toMatch(
      /\n {4}concurrency:\s*\n\s*group:\s*user-submission\s*\n\s*cancel-in-progress:\s*false\s*\n\s*queue:\s*max/,
    );
    expect(processBlock).toMatch(/\n {4}needs:\s*gate\b/);
    expect(processBlock).toMatch(/\n {4}if:\s*needs\.gate\.outputs\.proceed\s*==\s*'true'/);
    // The real confirmation check must NOT also live inside `process` -- it belongs exclusively
    // to `gate`, which is the whole point of the split.
    expect(processBlock).not.toContain('isGenuineConfirmation');

    // No workflow-level (or any job other than `process`) concurrency group named user-submission.
    expect(yaml).not.toMatch(/\nconcurrency:\s*\n\s*group:\s*user-submission/);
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

  it('checks for a GENUINE confirmation (isGenuineConfirmation), never isConfirmTransition alone -- a submitter-forgeable body marker must not be trusted on its own', () => {
    const step = stepBlock('Check genuine confirmation');
    expect(step).toContain('isGenuineConfirmation');
    // isGenuineConfirmation itself calls isConfirmTransition internally, but this workflow must
    // never import/call isConfirmTransition directly as a shortcut around the bot-comment check.
    expect(step).not.toMatch(/\bisConfirmTransition\b/);

    const writeStep = stepBlock('Write event bodies to files');
    expect(writeStep).toContain('BODY_BEFORE');
    expect(writeStep).toContain('BODY_AFTER');
    expect(writeStep).toMatch(/github\.event\.changes\.body\.from/);
  });

  it('fetches issue comments via gh api for the genuine-confirmation check, using only github.token (no model/git-PAT secret)', () => {
    const step = stepBlock('Check genuine confirmation');
    expect(step).toContain('gh api');
    expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
    expect(step).not.toContain('ANTHROPIC_API_KEY');
    expect(step).not.toContain('RIKSDAG_PR_TOKEN');
  });

  it('decides a single proceed output in the gate job, true for workflow_dispatch or a genuine confirmation, and gates the whole process job on it (hemsida-zfj0)', () => {
    const step = stepBlock('Determine whether to proceed');
    expect(step).toContain('EVENT_NAME');
    expect(step).toContain('GENUINE');
    expect(step).toMatch(/workflow_dispatch/);

    // `gate` exposes it as a job output ...
    const gateBlock = yaml.slice(yaml.indexOf('\n  gate:'), yaml.indexOf('\n  process:'));
    expect(gateBlock).toMatch(
      /outputs:\s*\n\s*proceed:\s*\$\{\{\s*steps\.gate\.outputs\.proceed\s*\}\}/,
    );

    // ... and `process` (the whole job, at job level -- not any individual step inside it) is
    // gated on that one output, so a false `proceed` means `process` never even starts and never
    // joins the shared concurrency group.
    const processBlock = yaml.slice(
      yaml.indexOf('\n  process:'),
      yaml.indexOf('\n  trigger_review:'),
    );
    expect(processBlock).toMatch(/\n {4}if:\s*needs\.gate\.outputs\.proceed\s*==\s*'true'/);
    // No step inside `process` should ALSO re-check `steps.gate.outputs.proceed` -- that step id
    // doesn't even exist in this job; the job-level `if:` above is the only gate now.
    expect(processBlock).not.toContain('steps.gate.outputs.proceed');
  });

  it('strips the confirmation block before building issue.json, so the bot-appended text can never fold into the parsed notes field', () => {
    const step = stepBlock('Strip the confirmation block and build issue.json');
    expect(step).toContain('stripConfirmationBlock');
    expect(step).toMatch(/gh issue view "\$ISSUE_NUMBER"/);
  });

  it('re-fetches the CURRENT issue body for processing and the ledger, never trusting the event payload snapshot', () => {
    const fetchStep = stepBlock('Fetch recent submission activity and the current issue body');
    expect(fetchStep).toMatch(/gh issue view "\$ISSUE_NUMBER" --json body --jq '\.body'/);
    const jsonStep = stepBlock('Strip the confirmation block and build issue.json');
    expect(jsonStep).toMatch(
      /gh issue view "\$ISSUE_NUMBER" --json number,title,body,author,labels,state/,
    );
  });

  it('checks the daily-cost ledger and the 90-day resubmission memory before any model spend', () => {
    const step = stepBlock('Check the ledger');
    expect(step).toContain('sumRecentCost');
    expect(step).toContain('exceedsDailyCap');
    expect(step).toContain('computeEscapedSubmissionKey');
    expect(step).toContain('findActiveRejection');
  });

  it('refuses (no model spend) when the daily budget would be exceeded, with a Swedish comment', () => {
    const step = stepBlock('Post daily-budget-exceeded comment');
    expect(step).toContain("steps.ledger.outputs.budget_exceeded == 'true'");
    expect(step).toMatch(/budget.*slut|slut.*budget/i);
    expect(step).not.toContain('ANTHROPIC_API_KEY');
    // The issue number comes from the `gate` job's own output now (hemsida-zfj0) -- this job has
    // no "Determine issue number" step of its own any more.
    expect(step).toContain('needs.gate.outputs.issue_number');
  });

  it('refuses (no model spend) a resubmission matching an active 90-day rejection', () => {
    const step = stepBlock('Post resubmission-blocked comment');
    expect(step).toContain("steps.ledger.outputs.rejection_number != ''");
    expect(step).not.toContain('ANTHROPIC_API_KEY');
    expect(step).toContain('needs.gate.outputs.issue_number');
  });

  it('runs process-submission.ts with --judge api --ci-api-billing and the resolved per-submission cap', () => {
    const step = stepBlock('Run process-submission');
    expect(step).toMatch(/node --experimental-strip-types tools\/process-submission\.ts/);
    expect(step).toContain('--judge api');
    expect(step).toContain('--ci-api-billing');
    expect(step).toContain('--max-cost "$MAX_COST_USD"');
  });

  it('opens the PR on branch data/user-submission-<N> with the user-submission label', () => {
    const existingStep = stepBlock('Check for an existing branch/PR');
    expect(existingStep).toMatch(/BRANCH="data\/user-submission-\$ISSUE_NUMBER"/);

    const step = stepBlock('Open the PR');
    expect(step).toMatch(/git checkout -B "\$BRANCH"/);
    expect(step).toContain('--label user-submission');
    expect(step).toContain('gh label create user-submission');
    const commitLine = /git commit -m "([^"]*)"/.exec(step)?.[1] ?? '';
    expect(commitLine).toMatch(/^feat\(data\): user submission #\$ISSUE_NUMBER/);
    // The bead ID must never appear in this tool's own generated commit message.
    expect(commitLine).not.toMatch(/hemsida-fngu/);
  });

  it('refuses to overwrite an existing open PR on the same branch instead of silently superseding it', () => {
    const existing = stepBlock('Check for an existing branch/PR');
    expect(existing).toContain('gh pr list --head');
    const pointAt = stepBlock('Point at the existing open PR instead of opening a new one');
    expect(pointAt).toContain("steps.existing.outputs.count != '0'");
  });

  it('runs the existing-PR check with fields `gh pr list --json` actually returns, and the real jq filter keeps same-repo PRs while dropping forks', () => {
    const existing = stepBlock('Check for an existing branch/PR');

    // `gh pr list --json headRepository` returns only `{id, name}` for that field -- no owner
    // sub-field -- so a filter on `.headRepository.nameWithOwner` is always false and silently
    // matches zero PRs, whether or not one actually exists. `isCrossRepository` is the field that
    // actually distinguishes a fork PR from this repo's own.
    expect(existing).not.toContain('nameWithOwner');
    expect(existing).toContain('--json number,isCrossRepository');

    const jqMatch = /--jq '([^'\n]+)'/.exec(existing);
    expect(jqMatch, 'the --jq filter should exist as a single-quoted argument').not.toBeNull();
    const jqFilter = jqMatch![1];
    expect(jqFilter).toContain('isCrossRepository');

    const hasJq = (() => {
      try {
        execFileSync('jq', ['--version'], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    })();

    // Fixture shaped exactly like `gh pr list --json number,isCrossRepository` really returns:
    // one same-repo PR, one cross-repo (fork) PR.
    const fixture = JSON.stringify([
      { number: 368, isCrossRepository: false },
      { number: 999, isCrossRepository: true },
    ]);

    if (!hasJq) {
      // jq isn't installed in this sandbox, but every GitHub Actions ubuntu runner ships it, so
      // this still exercises the real filter in CI.
      return;
    }
    const result = execFileSync('jq', [jqFilter], { input: fixture, encoding: 'utf8' }).trim();
    expect(result).toBe('1');
  });

  it('checks for an existing open PR BEFORE the model runs, not after, so a resubmission with an already-open PR spends nothing', () => {
    // A submitter can repeatedly untick/re-tick their confirmation checkbox; without this check
    // running before the model step, every such retrigger would re-run (and re-spend on) the
    // model even when a PR for this submission is already open.
    const existingIdx = yaml.indexOf('- name: Check for an existing branch/PR');
    const issueJsonIdx = yaml.indexOf('- name: Strip the confirmation block and build issue.json');
    const runProcessIdx = yaml.indexOf('- name: Run process-submission');
    expect(existingIdx).toBeGreaterThan(-1);
    expect(existingIdx).toBeLessThan(issueJsonIdx);
    expect(issueJsonIdx).toBeLessThan(runProcessIdx);

    const issueJsonStep = stepBlock('Strip the confirmation block and build issue.json');
    expect(issueJsonStep).toContain("steps.existing.outputs.count == '0'");
  });

  it('closes and labels a rejected submission, and labels (without closing) a budget-exceeded one', () => {
    const rejectStep = stepBlock('Close and label a rejected submission');
    expect(rejectStep).toContain('submission-rejected');
    expect(rejectStep).toContain('gh issue close');

    const budgetStep = stepBlock('Label a budget-exceeded submission for human review');
    expect(budgetStep).toContain('needs-human-review');
    expect(budgetStep).not.toContain('gh issue close');
  });

  it('labels (without closing) an error outcome for human review too', () => {
    const errorStep = stepBlock('Label an error submission for human review');
    expect(errorStep).toContain("steps.outcome.outputs.action == 'error'");
    expect(errorStep).toContain('needs-human-review');
    expect(errorStep).not.toContain('gh issue close');
  });

  it('posts the rendered comment (including an error outcome, with its cost marker) by branching on the outcome action, never purely on the model step exiting successfully', () => {
    // `process-submission.ts` exits 0 on EVERY structured
    // outcome (including `action: 'error'`), so gating this step only on
    // `steps.run_process.outcome == 'success'` is correct precisely because that step can no
    // longer fail just because the outcome was `error` -- but the condition must not ALSO require
    // `steps.outcome.outputs.action == 'open_pr'` to be false via some exit-code-only check that
    // would silently drop the error comment. Assert the step fires for every non-open_pr action by
    // checking it is not additionally gated on anything the tool's own exit code alone would flip.
    const step = stepBlock('Post the rendered comment (reject / budget_exceeded / error)');
    expect(step).toContain("steps.run_process.outcome == 'success'");
    expect(step).toContain("steps.outcome.outputs.action != 'open_pr'");
    // The step must NOT be additionally conditioned on the outcome action excluding 'error' --
    // that would be the exact regression this finding described.
    expect(step).not.toMatch(/action\s*!=\s*'error'/);
  });

  it('calls submission-review.yml only when a PR was actually opened, in its own job', () => {
    const triggerJobIdx = yaml.indexOf('\n  trigger_review:');
    expect(triggerJobIdx).toBeGreaterThan(-1);
    const triggerJob = yaml.slice(triggerJobIdx);
    expect(triggerJob).toContain('needs: process');
    expect(triggerJob).toContain("needs.process.outputs.pr_number != ''");
    expect(triggerJob).toContain('uses: ./.github/workflows/submission-review.yml');
    expect(triggerJob).toContain('pr_number: ${{ needs.process.outputs.pr_number }}');
    // Explicit secrets, never `secrets: inherit` (review on hemsida-nfdp, blocking finding #2):
    // a reusable workflow call gets NO secrets at all unless the caller passes them, and naming
    // exactly the two secrets submission-review.yml's own `workflow_call.secrets:` declares
    // (ANTHROPIC_API_KEY, RIKSDAG_PR_TOKEN) means a future repoint of this `uses:` to an
    // unreviewed workflow can never silently inherit every secret in the repo --
    // `tools/submission-secrets.workflow.test.ts` bans `secrets: inherit` outright across this
    // trio. This does not violate step-level least-privilege (epic design S-11):
    // submission-review.yml itself still grants each secret only to the specific steps that need
    // it, never at job level. The job does NOT declare `environment: pipeline` itself (review
    // round 3, blocking finding #1): GitHub rejects `environment:` on a job whose body is only a
    // reusable-workflow call (`uses:`/`with:`/`secrets:`), and the CALLED workflow's own `review`
    // job already declares that environment and reads the environment-scoped
    // `ANTHROPIC_API_KEY` there when it runs -- the caller doesn't need it to pass the value
    // through.
    expect(triggerJob).not.toMatch(/secrets:\s*inherit/);
    expect(triggerJob).not.toMatch(/^\s*environment:/m);
    expect(triggerJob).toMatch(
      /secrets:\s*\n\s*ANTHROPIC_API_KEY:\s*\$\{\{\s*secrets\.ANTHROPIC_API_KEY\s*\}\}/,
    );
    expect(triggerJob).toMatch(/RIKSDAG_PR_TOKEN:\s*\$\{\{\s*secrets\.RIKSDAG_PR_TOKEN\s*\}\}/);
  });

  // hemsida-4bjn: submission-review.yml itself no longer declares permissions: anywhere (doing
  // so while ALSO declaring other direct triggers alongside workflow_call made GitHub Actions
  // reject this entire calling workflow outright, zero jobs, startup_failure, confirmed via live
  // bisection) -- the trigger_review job that actually calls it via uses: now supplies the
  // permissions instead, at JOB level (the shape confirmed to work).
  it('grants contents/pull-requests/issues/actions write at JOB level on trigger_review (hemsida-4bjn: submission-review.yml itself must declare none)', () => {
    const triggerJobIdx = yaml.indexOf('\n  trigger_review:');
    const triggerJob = yaml.slice(triggerJobIdx);
    const permBlockMatch = /\n {4}permissions:\n((?:(?: {6,}.*)?\n)*)/.exec(triggerJob);
    expect(
      permBlockMatch,
      'trigger_review should have its own job-level permissions: block',
    ).not.toBeNull();
    const permBlock = permBlockMatch![0];
    expect(permBlock).toMatch(/contents:\s*write/);
    expect(permBlock).toMatch(/pull-requests:\s*write/);
    expect(permBlock).toMatch(/issues:\s*write/);
    expect(permBlock).toMatch(/actions:\s*write/);
  });

  it('both Checkout steps (gate and process) do not persist credentials, and the push step supplies its own token explicitly and masks the derived auth header', () => {
    // hemsida-zfj0: `gate` now has its own Checkout step too (it needs the repo code to import
    // `tools/lib/submission/confirm.ts`), so this must hold for BOTH jobs' Checkout steps, not
    // just the first one found in the file.
    const checkoutSteps = [
      ...yaml.matchAll(/- name: Checkout\n([\s\S]*?)(?=\n {6}- name:|\n {4}[a-z]|\n*$)/g),
    ].map((m) => m[0]);
    expect(checkoutSteps.length).toBe(2);
    for (const checkoutStep of checkoutSteps) {
      expect(checkoutStep).toMatch(/persist-credentials:\s*false/);
      expect(checkoutStep).not.toMatch(/\n {10}token:/);
    }

    const pushStep = stepBlock('Open the PR');
    expect(pushStep).toContain('PUSH_TOKEN');
    expect(pushStep).toMatch(/http\.extraheader/);
    // The base64-encoded auth header is computed at runtime from a secret, so GitHub Actions'
    // automatic secret masking (which only covers the literal secret value) does not cover it --
    // the step must mask it explicitly before it can appear in any log output (e.g. `set -x`).
    expect(pushStep).toMatch(/::add-mask::\$AUTH_HEADER/);
    expect(pushStep.indexOf('::add-mask::$AUTH_HEADER')).toBeLessThan(
      pushStep.indexOf('http.extraheader'),
    );
  });

  it('validates the workflow_dispatch issue_number input is a positive integer before use', () => {
    const step = stepBlock('Determine issue number');
    expect(step).toMatch(/\^\[0-9\]\+\$/);
  });

  it('installs both root and tools/ dependencies before any step that needs the repo code', () => {
    expect(yaml).toMatch(/run:\s*pnpm install --frozen-lockfile/);
    expect(yaml).toMatch(/working-directory:\s*tools\s*\n\s*run:\s*pnpm install --frozen-lockfile/);
  });

  it('has a job-level timeout-minutes', () => {
    expect(yaml).toMatch(/timeout-minutes:/);
  });

  // --- epic design S-11: step-level secret isolation -----------------------------------------
  describe('secret isolation (epic design S-11)', () => {
    const ANTHROPIC_RE = /ANTHROPIC_API_KEY/;
    const GIT_TOKEN_RE = /RIKSDAG_PR_TOKEN|GH_TOKEN|github\.token/;

    it('ANTHROPIC_API_KEY appears in exactly one step env mapping: "Run process-submission"', () => {
      const withKey = allStepBlocks().filter((b) => ANTHROPIC_RE.test(stepEnvMapping(b)));
      expect(withKey).toHaveLength(1);
      expect(withKey[0]).toContain('- name: Run process-submission');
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

    it('the PR-opening step env mapping has no ANTHROPIC_API_KEY', () => {
      expect(stepEnvMapping(stepBlock('Open the PR'))).not.toContain('ANTHROPIC_API_KEY');
    });
  });

  // --- hemsida-fngu.16 red-team hardening: the same S-11 invariants, re-checked with a REAL YAML
  // parser instead of the text regexes above. `allStepBlocks`/`stepEnvMapping` above have three
  // known gaps (quoted "env" key, flow-style/anchored/tagged env mapping, persist-credentials
  // matched outside its real with: block -- see `./lib/workflow-secrets-check.ts`'s module doc and
  // `./lib/workflow-secrets-check.redteam.test.ts` for a demonstration against crafted YAML) that a
  // future edit to THIS file could slip through undetected. These checks read the actual parsed
  // `env:`/`with:` of the actual step, so none of those three gaps apply to them, regardless of
  // which YAML form a future edit uses.
  describe('secret isolation (epic design S-11), re-checked with a real YAML parser', () => {
    it('ANTHROPIC_API_KEY appears in exactly one step across the whole workflow: "Run process-submission"', () => {
      // Checked by VALUE (`envHoldsSecret`), not by the literal env key name: a step that renamed
      // the key but still threaded `${{ secrets.ANTHROPIC_API_KEY }}` as its value would otherwise
      // slip past a key-name-only check (hemsida-fngu.16 PR review, blocking finding #3).
      const steps = parseWorkflowSteps(yaml);
      const withKey = steps.filter((s) => envHoldsSecret(s, 'ANTHROPIC_API_KEY'));
      expect(withKey.map((s) => s.name)).toEqual(['Run process-submission']);
    });

    it('no single step env mapping contains both an Anthropic-key-shaped secret and a git-token-shaped one', () => {
      const GIT_TOKEN_RE = /RIKSDAG_PR_TOKEN|GH_TOKEN|github\.token/;
      for (const step of parseWorkflowSteps(yaml)) {
        const hasAnthropic = envHoldsSecret(step, 'ANTHROPIC_API_KEY');
        const hasGitToken =
          Object.keys(step.env).some((k) => GIT_TOKEN_RE.test(k)) ||
          GIT_TOKEN_RE.test(envMappingText(step));
        expect(hasAnthropic && hasGitToken, `step "${step.name}"`).toBe(false);
      }
    });

    it("every Checkout step's real with: block sets persist-credentials: false (strict boolean) -- both gate and process (hemsida-zfj0)", () => {
      const checkouts = parseWorkflowSteps(yaml).filter((s) => s.name === 'Checkout');
      expect(checkouts.map((s) => s.jobId).sort()).toEqual(['gate', 'process']);
      for (const checkout of checkouts) {
        expect(checkout.with['persist-credentials']).toBe(false);
        expect(checkout.with['token']).toBeUndefined();
      }
    });

    it('ANTHROPIC_API_KEY-granting step belongs to the process job, not gate (hemsida-zfj0: gate needs no secrets at all)', () => {
      const steps = parseWorkflowSteps(yaml);
      const withKey = steps.filter((s) => envHoldsSecret(s, 'ANTHROPIC_API_KEY'));
      expect(withKey.map((s) => s.jobId)).toEqual(['process']);

      const gateSteps = steps.filter((s) => s.jobId === 'gate');
      expect(gateSteps.length).toBeGreaterThan(0);
      for (const step of gateSteps) {
        expect(envHoldsSecret(step, 'ANTHROPIC_API_KEY')).toBe(false);
        expect(envHoldsSecret(step, 'RIKSDAG_PR_TOKEN')).toBe(false);
      }
    });
  });
});
