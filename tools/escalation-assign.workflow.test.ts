/** Every step that asks a human to act assigns the owner, and never fails over it (hemsida-i2cz). */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const workflow = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, '../.github/workflows', name), 'utf8');

const step = (file: string, name: string): string => {
  const yaml = workflow(file);
  const start = yaml.indexOf(`- name: ${name}\n`);
  expect(start).toBeGreaterThan(-1);
  const end = yaml.indexOf('- name: ', start + 8);
  return yaml.slice(start, end < 0 ? undefined : end);
};

const script = (file: string, name: string): string =>
  step(file, name)
    .split('run: |\n')[1]!
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n');

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Runs a step's script with a fake `gh` whose assignment call always fails. */
const run = (body: string, files: Record<string, string> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'assign-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'tools/out'), { recursive: true });
  for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content);
  const gh = join(dir, 'bin/gh');
  writeFileSync(
    gh,
    `#!/bin/sh
echo "$GH_TOKEN $*" >> "${dir}/calls"
case "$*" in
  api*assignees*) exit 1 ;;
  "issue list"*invariant-report*) echo 7 ;;
  "issue create"*) echo https://github.com/o/r/issues/42 ;;
esac
`,
  );
  chmodSync(gh, 0o755);
  writeFileSync(join(dir, 'calls'), '');
  const stdout = execFileSync('bash', ['-e', '-c', body], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      PATH: `${join(dir, 'bin')}:${process.env['PATH']}`,
      RUNNER_TEMP: dir,
      GH_REPO: 'o/r',
      GH_TOKEN: 'pat',
      BOT_TOKEN: 'bot',
      PR_NUMBER: '5',
      RUN_URL: 'https://example.invalid/run',
      REVIEW_ACTION: 'escalate',
      ISSUE_NUMBER: '6',
      ESCALATION_ASSIGNEE: 'owner',
    },
  });
  return {
    stdout,
    calls: readFileSync(join(dir, 'calls'), 'utf8'),
    read: (path: string) => readFileSync(join(dir, path), 'utf8'),
  };
};

describe('escalations assign the owner', () => {
  it.each([
    ['riksdag-review.yml', 'Assign the owner to a PR awaiting a hand merge'],
    ['submission-process.yml', 'Label a budget-exceeded submission for human review'],
    ['submission-process.yml', 'Label an error submission for human review'],
    ['submission-process.yml', 'Comment and label on an unexpected failure'],
    ['submission-review.yml', 'Post the max-reviews-reached comment and stop'],
    ['submission-review.yml', 'Escalate'],
    ['submission-review.yml', 'Assign the owner to a PR awaiting a hand merge'],
  ])('%s: %s', (file, name) => {
    const s = step(file, name);
    expect(s).toContain("ESCALATION_ASSIGNEE: ${{ vars.ESCALATION_ASSIGNEE || 'coroiu' }}");
    expect(s).toMatch(/assignees\[\]=\$ESCALATION_ASSIGNEE.*\|\|\n\s+echo "::warning::/);
  });

  it('riksdag escalation assigns the new issue with the bot token and survives a failure', () => {
    let status = 0;
    let stdout = '';
    try {
      run(script('riksdag-review.yml', 'Escalate'));
    } catch (error) {
      const e = error as { status: number; stdout: string };
      status = e.status;
      stdout = e.stdout;
    }
    expect(stdout).toContain('::warning::could not assign owner to #42');
    // The step's own deliberate failure, after the assignment.
    expect(status).toBe(1);
  });

  const notify = script('invariants.yml', 'Notify about new findings');
  const report = JSON.stringify({ rules: [{ findings: [{ key: 'a:x' }, { key: 'b:y' }] }] });

  it('only records the findings on the first run', () => {
    const r = run(notify, { 'tools/out/invariants.json': report });
    expect(r.calls).toBe('');
    expect(r.read('tools/out/invariants-seen.txt')).toBe('a:x\nb:y\n');
  });

  it('comments and assigns for new findings only, without failing', () => {
    const r = run(notify, {
      'tools/out/invariants.json': report,
      'tools/out/invariants-seen.txt': 'a:x\nc:z\n',
    });
    expect(r.calls).toContain('issue comment 7');
    expect(r.calls).toContain('issues/7/assignees');
    expect(r.read('tools/out/new-comment.md')).toContain('- `b:y`');
    expect(r.read('tools/out/new-comment.md')).not.toContain('a:x');
    expect(r.read('tools/out/invariants-seen.txt')).toBe('a:x\nb:y\nc:z\n');
  });

  it('stays silent when nothing is new', () => {
    const r = run(notify, {
      'tools/out/invariants.json': report,
      'tools/out/invariants-seen.txt': 'a:x\nb:y\n',
    });
    expect(r.calls).not.toContain('issue comment');
    expect(r.calls).not.toContain('assignees');
  });
});
