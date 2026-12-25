import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { evaluateCondition, type GhaContext, type GhaValue } from './lib/gha-expression.ts';
import {
  OUTCOME_REASONS,
  OUTCOME_STATES,
  renderOutcomeMarker,
} from './lib/submission/outcome-marker.ts';

// The web-submission path (bead hemsida-taop, docs/design/submission-flow.md section 4.2 items
// 3-5). These tests EVALUATE the real `if:` expressions from the workflow files with GitHub's
// expression semantics (`./lib/gha-expression.ts`), so "inert while SUBMISSION_WEB_BOT_LOGIN is
// unset" is checked as behaviour, not as the presence of some text.

const WORKFLOWS = resolve(import.meta.dirname, '..', '.github/workflows');

type Workflow = {
  on: Record<string, unknown>;
  jobs: Record<
    string,
    { if?: string; steps?: Array<{ name?: string; id?: string; if?: string; run?: string }> }
  >;
};

function load(name: string): { text: string; doc: Workflow } {
  const text = readFileSync(resolve(WORKFLOWS, name), 'utf8');
  return { text, doc: parse(text) as Workflow };
}

const intake = load('submission-intake.yml');
const processWf = load('submission-process.yml');
const review = load('submission-review.yml');
const reviewTrigger = load('submission-review-trigger.yml');

function jobIf(wf: { doc: Workflow }, job: string): string {
  const cond = wf.doc.jobs[job]?.if;
  expect(cond, `job ${job} has an if:`).toBeTypeOf('string');
  return cond!;
}

function stepIf(wf: { doc: Workflow }, job: string, stepName: string): string {
  const step = wf.doc.jobs[job]?.steps?.find((s) => s.name === stepName);
  expect(step, `step "${stepName}" exists in ${job}`).toBeDefined();
  expect(step!.if, `step "${stepName}" has an if:`).toBeTypeOf('string');
  return step!.if!;
}

const APP = 'brutna-inskick[bot]';
const HUMAN = 'octocat';

interface EventOpts {
  action: 'opened' | 'edited';
  login?: string;
  type?: string;
  sender?: string;
  labels?: string[];
  state?: string;
}

function issuesEvent(opts: EventOpts, vars: Record<string, string> = {}): GhaContext {
  const login = opts.login ?? APP;
  const user: GhaValue = { login, type: opts.type ?? (login.endsWith('[bot]') ? 'Bot' : 'User') };
  return {
    github: {
      event_name: 'issues',
      event: {
        action: opts.action,
        sender: { login: opts.sender ?? login },
        issue: {
          number: 412,
          state: opts.state ?? 'open',
          user,
          labels: (opts.labels ?? ['user-submission', 'web-submission']).map((name) => ({ name })),
        },
      },
    },
    vars,
  };
}

/** Both shapes an unset repository variable can take in the `vars` context. */
const UNSET_VARS: Array<[string, Record<string, string>]> = [
  ['absent', {}],
  ['empty', { SUBMISSION_WEB_BOT_LOGIN: '' }],
];
const SET_VARS = { SUBMISSION_WEB_BOT_LOGIN: APP };

describe('web-submission path is inert while SUBMISSION_WEB_BOT_LOGIN is unset', () => {
  for (const [label, vars] of UNSET_VARS) {
    it(`submission-process gate never starts for an App-opened issue (variable ${label})`, () => {
      const cond = jobIf(processWf, 'gate');
      expect(evaluateCondition(cond, issuesEvent({ action: 'opened' }, vars))).toBe(false);
      // Not for a human-opened issue either: `opened` only ever means the web path.
      expect(evaluateCondition(cond, issuesEvent({ action: 'opened', login: HUMAN }, vars))).toBe(
        false,
      );
    });

    it(`submission-intake treats an App-opened issue like any other submission (variable ${label})`, () => {
      const cond = jobIf(intake, 'validate');
      expect(evaluateCondition(cond, issuesEvent({ action: 'opened' }, vars))).toBe(true);
      expect(evaluateCondition(cond, issuesEvent({ action: 'opened', login: HUMAN }, vars))).toBe(
        true,
      );
    });

    it(`the existing confirming-edit path is unchanged (variable ${label})`, () => {
      const cond = jobIf(processWf, 'gate');
      expect(evaluateCondition(cond, issuesEvent({ action: 'edited', login: HUMAN }, vars))).toBe(
        true,
      );
      expect(
        evaluateCondition(
          cond,
          issuesEvent({ action: 'edited', login: HUMAN, sender: 'someone-else' }, vars),
        ),
      ).toBe(false);
    });
  }
});

describe('web-submission path once SUBMISSION_WEB_BOT_LOGIN is set', () => {
  const gate = () => jobIf(processWf, 'gate');

  it('starts the gate for an open, App-authored issue with both labels', () => {
    expect(evaluateCondition(gate(), issuesEvent({ action: 'opened' }, SET_VARS))).toBe(true);
  });

  it('refuses a human author, a non-Bot account with the same login, or a different App', () => {
    for (const opts of [
      { login: HUMAN },
      { login: APP, type: 'User' },
      { login: 'other-app[bot]' },
      { login: 'github-actions[bot]' },
    ]) {
      expect(evaluateCondition(gate(), issuesEvent({ action: 'opened', ...opts }, SET_VARS))).toBe(
        false,
      );
    }
  });

  it('refuses a missing label or a closed issue', () => {
    for (const opts of [
      { labels: ['user-submission'] },
      { labels: ['web-submission'] },
      { labels: [] },
      { state: 'closed' },
    ]) {
      expect(evaluateCondition(gate(), issuesEvent({ action: 'opened', ...opts }, SET_VARS))).toBe(
        false,
      );
    }
  });

  it('never lets the edited path fire for an App-authored issue (the two paths cannot be confused)', () => {
    expect(evaluateCondition(gate(), issuesEvent({ action: 'edited' }, SET_VARS))).toBe(false);
    // ...while a human's own confirming edit still passes the pre-filter.
    expect(
      evaluateCondition(gate(), issuesEvent({ action: 'edited', login: HUMAN }, SET_VARS)),
    ).toBe(true);
  });

  it('submission-intake skips the App-authored issue (no checkbox to post), and only that one', () => {
    const cond = jobIf(intake, 'validate');
    expect(evaluateCondition(cond, issuesEvent({ action: 'opened' }, SET_VARS))).toBe(false);
    expect(evaluateCondition(cond, issuesEvent({ action: 'edited' }, SET_VARS))).toBe(false);
    expect(evaluateCondition(cond, issuesEvent({ action: 'opened', login: HUMAN }, SET_VARS))).toBe(
      true,
    );
    expect(
      evaluateCondition(
        cond,
        issuesEvent({ action: 'opened', login: APP, type: 'User' }, SET_VARS),
      ),
    ).toBe(true);
  });
});

describe('submission-process gate steps', () => {
  it('runs the genuine-confirmation check only for edits, and the web-App check only for opened issues', () => {
    const confirm = stepIf(processWf, 'gate', 'Check genuine confirmation');
    const writeBodies = stepIf(processWf, 'gate', 'Write event bodies to files');
    const web = stepIf(processWf, 'gate', 'Check web-App authorship');
    const opened = issuesEvent({ action: 'opened' }, SET_VARS);
    const edited = issuesEvent({ action: 'edited', login: HUMAN }, SET_VARS);
    expect(evaluateCondition(confirm, opened)).toBe(false);
    expect(evaluateCondition(writeBodies, opened)).toBe(false);
    expect(evaluateCondition(web, opened)).toBe(true);
    expect(evaluateCondition(confirm, edited)).toBe(true);
    expect(evaluateCondition(writeBodies, edited)).toBe(true);
    expect(evaluateCondition(web, edited)).toBe(false);
  });

  it('the web-App check re-fetches the issue and decides with isWebSubmissionIssue on the variable', () => {
    const step = processWf.doc.jobs.gate!.steps!.find(
      (s) => s.name === 'Check web-App authorship',
    )!;
    expect(step.run).toContain('gh api "repos/$REPO/issues/$ISSUE_NUMBER"');
    expect(step.run).toContain('isWebSubmissionIssue(issue, process.env.WEB_BOT_LOGIN)');
    expect(processWf.text).toContain('WEB_BOT_LOGIN: ${{ vars.SUBMISSION_WEB_BOT_LOGIN }}');
  });

  it('proceeds on a dispatch, a genuine confirmation, or a confirmed web issue -- nothing else', () => {
    const step = processWf.doc.jobs.gate!.steps!.find(
      (s) => s.name === 'Determine whether to proceed',
    )!;
    expect(step.run).toContain(
      'if [ "$EVENT_NAME" = "workflow_dispatch" ] || [ "$GENUINE" = "true" ] || [ "$WEB" = "true" ]; then',
    );
  });

  it('triggers on issues opened and edited', () => {
    expect(processWf.doc.on.issues).toEqual({ types: ['opened', 'edited'] });
  });
});

describe('future submitter replies (App-authored comments) cannot trigger anything', () => {
  it('a Bot-authored PR comment never starts a re-review', () => {
    const cond = jobIf(reviewTrigger, 'trigger');
    const ctx = (type: string): GhaContext => ({
      github: {
        event_name: 'issue_comment',
        event: {
          issue: { number: 7, pull_request: { url: 'x' }, labels: [{ name: 'user-submission' }] },
          comment: { user: { login: APP, type } },
        },
      },
      vars: SET_VARS,
    });
    expect(evaluateCondition(cond, ctx('Bot'))).toBe(false);
    expect(evaluateCondition(cond, ctx('User'))).toBe(true);
  });

  it('no submission workflow listens to comments on issues, only on PRs', () => {
    for (const wf of [intake, processWf, review])
      expect(wf.doc.on).not.toHaveProperty('issue_comment');
  });
});

describe('outcome markers in the workflows', () => {
  const MARKER_RE = /<!-- submission-outcome v1 state=([a-z_]+) reason=([a-z_]+) -->/g;

  function markers(text: string): Array<[string, string]> {
    return [...text.matchAll(MARKER_RE)].map((m) => [m[1]!, m[2]!]);
  }

  it('every marker literal in the workflows is one renderOutcomeMarker would produce', () => {
    const all = [...markers(processWf.text), ...markers(review.text)];
    expect(all.length).toBeGreaterThan(0);
    for (const [state, reason] of all) {
      expect(OUTCOME_STATES).toContain(state);
      expect(OUTCOME_REASONS).toContain(reason);
      // Throws on anything outside the closed lists.
      renderOutcomeMarker(state as never, reason as never);
    }
  });

  it('submission-process marks each of its own inline comments', () => {
    const found = markers(processWf.text).map(([s, r]) => `${s}/${r}`);
    expect(found).toEqual(
      expect.arrayContaining([
        'deferred/daily_budget',
        'rejected/resubmission_blocked',
        'proposal/pr_open',
        'needs_human/pipeline_failure',
      ]),
    );
  });

  it('submission-review marks the review comment (every branch), the cap/budget refusals and the escalation', () => {
    const found = markers(review.text).map(([s, r]) => `${s}/${r}`);
    expect(found).toEqual(
      expect.arrayContaining([
        'deferred/daily_budget',
        'needs_human/review_cap',
        'needs_human/review_escalated',
        'proposal/merging',
        'proposal/awaiting_merge',
      ]),
    );
    const decide = review.doc.jobs.review!.steps!.find(
      (s) => s.name === 'Decide the outcome and post the review comment',
    )!;
    // The marker is appended after the cost marker, as the comment's last line.
    const run = decide.run!;
    expect(run.indexOf('echo "$OUTCOME_MARKER" >> "$COMMENT_FILE"')).toBeGreaterThan(
      run.indexOf('submission-cost usd=$SPENT_USD'),
    );
    expect(run.indexOf('echo "$OUTCOME_MARKER" >> "$COMMENT_FILE"')).toBeLessThan(
      run.indexOf('gh pr comment "$PR_NUMBER" --body-file "$COMMENT_FILE"'),
    );
  });

  it('marker comments are posted with github.token, the only author a reader trusts', () => {
    for (const wf of [processWf, review]) {
      for (const job of Object.values(wf.doc.jobs)) {
        for (const step of job.steps ?? []) {
          if (!step.run?.includes('<!-- submission-outcome v1 ')) continue;
          const env = (step as { env?: Record<string, string> }).env ?? {};
          expect(env.GH_TOKEN, `${step.name}`).toBe('${{ github.token }}');
        }
      }
    }
  });
});
