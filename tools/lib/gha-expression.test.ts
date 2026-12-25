import { describe, expect, it } from 'vitest';
import { evaluateCondition, evaluateExpression } from './gha-expression.ts';

describe('evaluateExpression', () => {
  const ctx = {
    github: {
      event_name: 'issues',
      event: {
        action: 'opened',
        issue: {
          labels: [{ name: 'user-submission' }, { name: 'Web-Submission' }],
          user: { login: 'octocat', type: 'User' },
        },
      },
    },
    vars: { SET: 'value' },
  };

  it('reads context properties and returns null for missing ones', () => {
    expect(evaluateExpression('github.event.issue.user.login', ctx)).toBe('octocat');
    expect(evaluateExpression('github.event.nope.deeper', ctx)).toBeNull();
    expect(evaluateExpression('vars.UNSET', ctx)).toBeNull();
    expect(evaluateExpression('unknown_context', ctx)).toBeNull();
  });

  it('compares strings case-insensitively, like GitHub', () => {
    expect(evaluateCondition("github.event.issue.user.login == 'OctoCat'", ctx)).toBe(true);
    expect(evaluateCondition("github.event.issue.user.login != 'someone'", ctx)).toBe(true);
  });

  it("treats null and '' as equal (both coerce to 0), so an unset variable equals ''", () => {
    expect(evaluateCondition("vars.UNSET == ''", ctx)).toBe(true);
    expect(evaluateCondition("vars.UNSET != ''", ctx)).toBe(false);
    expect(evaluateCondition("vars.SET != ''", ctx)).toBe(true);
    expect(evaluateCondition('vars.UNSET == null', ctx)).toBe(true);
  });

  it('never matches a non-empty login against an unset variable', () => {
    expect(evaluateCondition('github.event.issue.user.login == vars.UNSET', ctx)).toBe(false);
  });

  it('evaluates contains() over the object filter, case-insensitively', () => {
    expect(
      evaluateCondition("contains(github.event.issue.labels.*.name, 'user-submission')", ctx),
    ).toBe(true);
    expect(
      evaluateCondition("contains(github.event.issue.labels.*.name, 'web-submission')", ctx),
    ).toBe(true);
    expect(evaluateCondition("contains(github.event.issue.labels.*.name, 'other')", ctx)).toBe(
      false,
    );
    expect(evaluateCondition("contains('Hello world', 'WORLD')", ctx)).toBe(true);
  });

  it('handles !, &&, || and parentheses with operand-returning semantics', () => {
    expect(evaluateCondition("!(vars.SET == 'value')", ctx)).toBe(false);
    expect(evaluateCondition("vars.UNSET || 'fallback'", ctx)).toBe(true);
    expect(evaluateExpression("vars.UNSET || 'fallback'", ctx)).toBe('fallback');
    expect(evaluateExpression("vars.SET && 'second'", ctx)).toBe('second');
    expect(evaluateCondition("false || (true && !false) && 'x' == 'X'", ctx)).toBe(true);
  });

  it("unescapes '' inside string literals and strips a ${{ }} wrapper", () => {
    expect(evaluateExpression("'it''s'", ctx)).toBe("it's");
    expect(evaluateCondition("${{ github.event_name == 'issues' }}", ctx)).toBe(true);
  });

  it('throws on status functions and other unsupported syntax instead of guessing', () => {
    expect(() => evaluateCondition('success()', ctx)).toThrow(/unsupported function/);
    expect(() => evaluateCondition("github.event_name >= 'a'", ctx)).toThrow();
    expect(() => evaluateCondition("'unterminated", ctx)).toThrow(/unterminated/);
  });
});
