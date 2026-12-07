import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// hemsida-4bjn: submission-review.yml used to declare `issue_comment`/`workflow_dispatch`
// directly, alongside `workflow_call` and a `permissions:` block -- GitHub Actions rejected the
// ENTIRE calling workflow outright (zero jobs, startup_failure) the instant anything invoked that
// file via `workflow_call`, confirmed via live bisection on a scratch branch (now deleted). This
// new file owns those two direct triggers instead, with its own job declaring `permissions:` at
// JOB level (the one shape confirmed to work) and immediately calling `submission-review.yml` --
// mirroring exactly how `submission-process.yml`'s own `trigger_review` job already does.
const yamlPath = resolve(
  import.meta.dirname,
  '..',
  '.github/workflows/submission-review-trigger.yml',
);
const yaml = readFileSync(yamlPath, 'utf8');

function jobBlock(): string {
  const idx = yaml.indexOf('\n  trigger:');
  expect(idx, 'the trigger job should exist').toBeGreaterThan(-1);
  return yaml.slice(idx);
}

describe('submission-review-trigger.yml', () => {
  it('triggers on issue_comment created and workflow_dispatch with pr_number/max_cost_usd', () => {
    const onBlock = yaml.slice(yaml.indexOf('\non:'), yaml.indexOf('\njobs:'));
    expect(onBlock).toMatch(/issue_comment:\s*\n\s*types:\s*\[created\]/);
    expect(onBlock).toMatch(/workflow_dispatch:/);
    const dispatchBlock = onBlock.slice(onBlock.indexOf('workflow_dispatch:'));
    expect(dispatchBlock).toMatch(/pr_number:/);
    expect(dispatchBlock).toMatch(/required:\s*true/);
    expect(dispatchBlock).toMatch(/max_cost_usd:/);
  });

  it('has no workflow_call trigger of its own (it is the direct-dispatch entry point, not a reusable callee)', () => {
    const onBlock = yaml.slice(yaml.indexOf('\non:'), yaml.indexOf('\njobs:'));
    expect(onBlock).not.toMatch(/workflow_call:/);
  });

  it('has exactly one job, with a cheap pre-filter mirroring the one submission-review.yml used to carry for these two triggers', () => {
    const block = jobBlock();
    expect(block).toMatch(/if:\s*>/);
    expect(block).toContain("github.event_name == 'workflow_dispatch'");
    expect(block).toContain("github.event_name == 'issue_comment'");
    expect(block).toMatch(/github\.event\.issue\.pull_request\s*!=\s*null/);
    expect(block).toMatch(
      /contains\(github\.event\.issue\.labels\.\*\.name,\s*'user-submission'\)/,
    );
    expect(block).toMatch(/github\.event\.comment\.user\.type\s*!=\s*'Bot'/);
    // Decision hemsida-fngu.2 Q2's FINAL answer is "keep anyone" -- never narrow this to the
    // issue author or author_association.
    expect(block).not.toMatch(/author_association/);
    expect(block).not.toMatch(/issue\.user\.login/);
  });

  it('declares permissions at JOB level (contents/pull-requests/issues/actions write) -- the shape confirmed to work, hemsida-4bjn', () => {
    const block = jobBlock();
    const permBlockMatch = /\n {4}permissions:\n((?:(?: {6,}.*)?\n)*)/.exec(block);
    expect(
      permBlockMatch,
      'the trigger job should have its own job-level permissions: block',
    ).not.toBeNull();
    const permBlock = permBlockMatch![0];
    expect(permBlock).toMatch(/contents:\s*write/);
    expect(permBlock).toMatch(/pull-requests:\s*write/);
    expect(permBlock).toMatch(/issues:\s*write/);
    expect(permBlock).toMatch(/actions:\s*write/);
  });

  it('does not declare environment: (GitHub rejects it on a job whose body is only a reusable-workflow call)', () => {
    const block = jobBlock();
    expect(block).not.toMatch(/^\s*environment:/m);
  });

  it('calls submission-review.yml, passing pr_number explicitly, called: false, and max_cost_usd through', () => {
    const block = jobBlock();
    expect(block).toContain('uses: ./.github/workflows/submission-review.yml');
    expect(block).toMatch(
      /pr_number:\s*\$\{\{\s*github\.event_name == 'workflow_dispatch' && inputs\.pr_number \|\| github\.event\.issue\.number\s*\}\}/,
    );
    // called: false (never the default true) -- this is what submission-review.yml's own job
    // if:/concurrency: use to route an issue_comment/workflow_dispatch-triggered run to the
    // SHARED user-submission group, never the per-PR group reserved for submission-process.yml's
    // own first-review call.
    expect(block).toMatch(/called:\s*false/);
    expect(block).toMatch(/max_cost_usd:\s*\$\{\{\s*inputs\.max_cost_usd\s*\}\}/);
  });

  it('passes the exact secrets submission-review.yml declares, never secrets: inherit', () => {
    const block = jobBlock();
    expect(block).not.toMatch(/secrets:\s*inherit/);
    expect(block).toMatch(
      /secrets:\s*\n\s*ANTHROPIC_API_KEY:\s*\$\{\{\s*secrets\.ANTHROPIC_API_KEY\s*\}\}/,
    );
    expect(block).toMatch(/RIKSDAG_PR_TOKEN:\s*\$\{\{\s*secrets\.RIKSDAG_PR_TOKEN\s*\}\}/);
  });
});
