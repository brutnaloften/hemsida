import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { evaluateCondition, type GhaContext } from './lib/gha-expression.ts';
import { WITHDRAWN_BODY } from './lib/submission/withdrawal.ts';

// Withdrawal after a PR exists (hemsida-3oja) and the automatic retry of budget-deferred web
// submissions (hemsida-5g7r): the properties of the workflow files.

type Step = { name?: string; id?: string; if?: string; run?: string };
type Workflow = {
  on: Record<string, unknown>;
  jobs: Record<string, { if?: string; steps?: Step[] }>;
};

const load = (name: string) =>
  parse(
    readFileSync(resolve(import.meta.dirname, '..', '.github/workflows', name), 'utf8'),
  ) as Workflow;

const processWf = load('submission-process.yml');
const review = load('submission-review.yml');
const withdraw = load('submission-withdraw.yml');
const retry = load('submission-retry.yml');

const BOT = 'brutna-inskick[bot]';

function steps(wf: Workflow, job: string): Step[] {
  return wf.jobs[job]!.steps!;
}

function index(list: Step[], name: string): number {
  const i = list.findIndex((s) => s.name === name);
  expect(i, `step "${name}"`).toBeGreaterThan(-1);
  return i;
}

describe('submission-wanted.ts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wanted-'));
  const run = (body: string, login = BOT) => {
    const file = join(dir, 'issue.json');
    writeFileSync(
      file,
      JSON.stringify({ user: { login: BOT, type: 'Bot' }, state: 'closed', body }),
    );
    return execFileSync(
      process.execPath,
      [
        '--experimental-strip-types',
        resolve(import.meta.dirname, 'submission-wanted.ts'),
        '--issue-file',
        file,
      ],
      { encoding: 'utf8', env: { ...process.env, WEB_BOT_LOGIN: login } },
    ).trim();
  };

  it('prints false only for a withdrawn web issue', () => {
    expect(run(WITHDRAWN_BODY)).toBe('false');
    expect(run('### Typ')).toBe('true');
    expect(run(WITHDRAWN_BODY, '')).toBe('true');
  });
});

describe('submission-withdraw.yml', () => {
  const event = (login: string, vars: Record<string, string>): GhaContext => ({
    github: {
      event_name: 'issues',
      event: {
        issue: {
          user: { login, type: login.endsWith('[bot]') ? 'Bot' : 'User' },
          labels: [{ name: 'user-submission' }],
        },
      },
    },
    vars,
  });

  it('runs only for the configured web App, and is inert without the variable', () => {
    const cond = withdraw.jobs.close!.if!;
    const vars = { SUBMISSION_WEB_BOT_LOGIN: BOT };
    expect(evaluateCondition(cond, event(BOT, vars))).toBe(true);
    expect(evaluateCondition(cond, event('octocat', vars))).toBe(false);
    expect(evaluateCondition(cond, event(BOT, {}))).toBe(false);
  });
});

describe('a withdrawn submission is never published', () => {
  it('submission-process checks before the model run, before pushing and after creating the PR', () => {
    const list = steps(processWf, 'process');
    expect(index(list, 'Check the submission is still wanted')).toBeLessThan(
      index(list, 'Run process-submission'),
    );
    expect(index(list, 'Check again before opening the PR')).toBeLessThan(
      index(list, 'Open the PR'),
    );
    expect(list[index(list, 'Open the PR')]!.if).toContain("still_wanted.outputs.wanted == 'true'");
    const open = list[index(list, 'Open the PR')]!.run!;
    expect(open.indexOf('submission-wanted.ts')).toBeGreaterThan(open.indexOf('gh pr create'));
    expect(open.indexOf('pr_number=$PR_NUMBER')).toBeGreaterThan(open.indexOf('gh pr close'));
  });

  it('submission-review checks before any model spend and right before the merge', () => {
    const list = steps(review, 'review');
    expect(index(list, 'Check for withdrawal')).toBeLessThan(
      index(list, 'Run process-submission --revise'),
    );
    expect(index(list, 'Check for withdrawal before merging')).toBe(index(list, 'Merge') - 1);
    expect(list[index(list, 'Merge')]!.if).toBe(
      "steps.decide.outputs.mergeable == 'true' && steps.withdrawal_before_merge.outputs.wanted == 'true'",
    );
  });

  it("submission-review runs main's copy of the check, not the PR head's", () => {
    const list = steps(review, 'review');
    const runs = list.map((s) => s.run ?? '').filter((run) => run.includes('submission-wanted.ts'));
    expect(runs).toHaveLength(3);
    expect(runs[0]).toContain('git archive origin/main');
    for (const run of runs) {
      expect(run).toContain('"$RUNNER_TEMP/main-checks/tools/submission-wanted.ts" --issue-file');
    }
  });
});

describe('submission-retry.yml', () => {
  it('is scheduled, and inert without the web bot variable', () => {
    expect(retry.on).toHaveProperty('schedule');
    const cond = retry.jobs.retry!.if!;
    expect(evaluateCondition(cond, { github: {}, vars: {} })).toBe(false);
    expect(evaluateCondition(cond, { github: {}, vars: { SUBMISSION_WEB_BOT_LOGIN: BOT } })).toBe(
      true,
    );
  });

  it('submission-process accepts the auto_retry input', () => {
    expect(processWf.on.workflow_dispatch).toHaveProperty('inputs.auto_retry');
  });
});
