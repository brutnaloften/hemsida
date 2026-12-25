import { describe, expect, it } from 'vitest';
import {
  isWebAppAuthor,
  isWebSubmissionIssue,
  parseWebBotLogin,
  WEB_SUBMISSION_LABEL,
} from './web-author.ts';

const APP = 'brutna-inskick[bot]';

describe('parseWebBotLogin', () => {
  it('is null (inert) when unset or empty', () => {
    expect(parseWebBotLogin(undefined)).toBe(null);
    expect(parseWebBotLogin(null)).toBe(null);
    expect(parseWebBotLogin('')).toBe(null);
    expect(parseWebBotLogin('   ')).toBe(null);
  });

  it('accepts a plausible App bot login', () => {
    expect(parseWebBotLogin(APP)).toBe(APP);
    expect(parseWebBotLogin(` ${APP} `)).toBe(APP);
  });

  it('refuses anything that is not an App bot login', () => {
    expect(parseWebBotLogin('octocat')).toBe(null);
    expect(parseWebBotLogin('Brutna-Inskick[bot]')).toBe(null);
    expect(parseWebBotLogin('[bot]')).toBe(null);
    expect(parseWebBotLogin('a b[bot]')).toBe(null);
  });

  it("refuses the pipeline's own identity and GitHub's own Apps", () => {
    expect(parseWebBotLogin('github-actions[bot]')).toBe(null);
    expect(parseWebBotLogin('dependabot[bot]')).toBe(null);
    expect(parseWebBotLogin('copilot[bot]')).toBe(null);
  });
});

describe('isWebAppAuthor', () => {
  it('is false for every author while the variable is unset', () => {
    expect(isWebAppAuthor({ login: APP, type: 'Bot' }, undefined)).toBe(false);
    expect(isWebAppAuthor({ login: APP, type: 'Bot' }, '')).toBe(false);
  });

  it('requires the exact login AND type Bot', () => {
    expect(isWebAppAuthor({ login: APP, type: 'Bot' }, APP)).toBe(true);
    expect(isWebAppAuthor({ login: APP, type: 'User' }, APP)).toBe(false);
    expect(isWebAppAuthor({ login: 'other-app[bot]', type: 'Bot' }, APP)).toBe(false);
    expect(isWebAppAuthor({ login: 'brutna-inskick', type: 'User' }, APP)).toBe(false);
  });
});

describe('isWebSubmissionIssue', () => {
  const issue = {
    user: { login: APP, type: 'Bot' },
    state: 'open',
    labels: [{ name: 'user-submission' }, { name: WEB_SUBMISSION_LABEL }],
  };

  it('accepts an open, App-authored issue with both labels', () => {
    expect(isWebSubmissionIssue(issue, APP)).toBe(true);
    expect(
      isWebSubmissionIssue({ ...issue, labels: ['user-submission', 'web-submission'] }, APP),
    ).toBe(true);
  });

  it('is false while the variable is unset, even for the real App issue', () => {
    expect(isWebSubmissionIssue(issue, undefined)).toBe(false);
    expect(isWebSubmissionIssue(issue, '')).toBe(false);
  });

  it('refuses a closed issue, a missing label, or another author', () => {
    expect(isWebSubmissionIssue({ ...issue, state: 'closed' }, APP)).toBe(false);
    expect(isWebSubmissionIssue({ ...issue, labels: [{ name: 'user-submission' }] }, APP)).toBe(
      false,
    );
    expect(isWebSubmissionIssue({ ...issue, labels: [{ name: WEB_SUBMISSION_LABEL }] }, APP)).toBe(
      false,
    );
    expect(isWebSubmissionIssue({ ...issue, user: { login: 'octocat', type: 'User' } }, APP)).toBe(
      false,
    );
  });
});
