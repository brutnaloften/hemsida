import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// The YAML and its shell scripts: the scripts are run with stand-ins for node and gh.
const yaml = readFileSync(
  resolve(import.meta.dirname, '..', '.github/workflows/local-ingest.yml'),
  'utf8',
);
const workflow = parse(yaml);
interface Step {
  name: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
}
const steps: Step[] = workflow.jobs.ingest.steps;
const step = (name: string) => steps.find((s) => s.name === name)!;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'local-ingest-wf-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function stub(name: string, body: string) {
  mkdirSync(join(dir, 'bin'), { recursive: true });
  writeFileSync(join(dir, 'bin', name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(dir, 'bin', name), 0o755);
}

/** Runs a step's script as Actions does, `${{ ... }}` replaced by a number. */
function runStep(name: string, env: Record<string, string>, cwd = dir) {
  const script = step(name).run!.replace(/\$\{\{[^}]*\}\}/g, '1');
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const result = spawnSync('bash', ['-e', '-c', script], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      RUNNER_TEMP: dir,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: join(dir, 'summary'),
      ...env,
    },
  });
  return { status: result.status, log: result.stdout, output: readFileSync(output, 'utf8') };
}

describe('local-ingest.yml', () => {
  it('runs weekly and by hand with a place list, one run at a time, and never merges', () => {
    expect(Object.keys(workflow.on)).toEqual(['schedule', 'workflow_dispatch']);
    expect(workflow.on.schedule[0].cron).toMatch(/^\d+ \d+ \* \* \d$/);
    expect(workflow.on.workflow_dispatch.inputs.places.type).toBe('string');
    expect(workflow.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
    expect(yaml).not.toMatch(/gh pr merge|--admin|automerge/i);
  });

  it('passes the secrets to the fetch step only', () => {
    expect(yaml).not.toMatch(/JEV_TOKEN|CLAUDE_CODE|OAUTH/);
    const secrets = [...yaml.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]);
    expect(secrets).toEqual(['LOCAL_PROXY_URL', 'LOCAL_PROXY_KEY', 'ANTHROPIC_API_KEY']);
    expect(workflow.jobs.ingest.environment).toBe('pipeline');
    expect(
      steps.filter((s) => s.env?.['ANTHROPIC_API_KEY'] || s.env?.['BRUTNA_CI_API_BILLING']),
    ).toEqual([step('Fetch minutes')]);
    expect(workflow.env).toBeUndefined();
    expect(workflow.jobs.ingest.env).toBeUndefined();
    const withSecrets = steps.filter((s) => s.env?.['LOCAL_PROXY_URL']);
    expect(withSecrets.map((s) => s.name)).toEqual(['Fetch minutes']);
  });

  function fetchArgs(event: string, places: string, exit = 0) {
    stub(
      'node',
      `echo "$@" > "$RUNNER_TEMP/args"; touch "$RUNNER_TEMP/local-report.json"; exit ${exit}`,
    );
    const result = runStep('Fetch minutes', { GITHUB_EVENT_NAME: event, PLACES: places });
    const args = result.status === 0 ? readFileSync(join(dir, 'args'), 'utf8') : '';
    return { ...result, args: args.split('ingest-local.ts ')[1]?.split(' --judge')[0] };
  }

  it('caps the billed model pass so that five runs a month stay under 2 USD', () => {
    const cap = /--judge api --ci-api-billing --max-cost ([\d.]+)/.exec(step('Fetch minutes').run!);
    expect(Number(cap![1]) * 5).toBeLessThan(2);
  });

  it('takes a scheduled run over all places on the cron, whatever else is set', () => {
    expect(fetchArgs('schedule', 'region/dalarna').args).toBe('--all --scheduled');
  });

  it('names the places of a dispatch without --scheduled, so ask-first ones are fetched', () => {
    expect(fetchArgs('workflow_dispatch', 'kommun/malmo, region/dalarna').args).toBe(
      '--place kommun/malmo --place region/dalarna',
    );
    expect(fetchArgs('workflow_dispatch', '').args).toBe('--all');
  });

  it('refuses a place list that is not a list of places', () => {
    expect(fetchArgs('workflow_dispatch', '--offline').status).toBe(1);
    expect(fetchArgs('workflow_dispatch', 'kommun/malmo;ls').status).toBe(1);
  });

  it('keeps going after unread documents, and fails the job at the end', () => {
    const result = fetchArgs('schedule', '', 1);
    expect(result.status).toBe(0);
    expect(result.output).toBe('code=1\n');
    expect(step('Fail on unread documents').if).toContain("steps.fetch.outputs.code != '0'");
    expect(steps.at(-1)!.name).toBe('Fail on unread documents');
  });

  it('fails when the ingest writes no report', () => {
    stub('node', 'exit 2');
    expect(runStep('Fetch minutes', { GITHUB_EVENT_NAME: 'schedule' }).status).toBe(1);
  });

  it('skips everything with a warning while a local-ingest PR is open', () => {
    stub('gh', 'echo 1');
    const open = runStep('Check for an already-open PR', {});
    expect(open.output).toBe('count=1\n');
    expect(open.log).toContain('::warning');
    stub('gh', 'echo 0');
    expect(runStep('Check for an already-open PR', {}).log).not.toContain('::warning');
    expect(step('Check for an already-open PR').run).toContain('.name == "local-ingest"');

    const after = steps.slice(steps.indexOf(step('Check for an already-open PR')) + 1);
    const own = ['Fail on unread documents', 'Save model answers'];
    for (const s of after.filter((s) => !own.includes(s.name))) {
      // The later steps hang on an output that only exists when the fetch ran.
      expect(s.if, s.name).toMatch(
        /steps\.existing_pr\.outputs\.count == '0'|steps\.summary\.outputs\.changed == 'true'/,
      );
    }
  });

  it('gates the changes before the PR', () => {
    for (const name of ['Build', 'Format check', 'Test', 'Open PR']) {
      expect(step(name).if).toBe("steps.summary.outputs.changed == 'true' && success()");
    }
  });

  function repo() {
    const root = join(dir, 'repo');
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env } });
    mkdirSync(root);
    git('init', '-q');
    git('config', 'core.hooksPath', '/dev/null');
    git('config', 'commit.gpgsign', 'false');
    write('src/data/freshness.json', '{}\n');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
    git('init', '-q', '--bare', join(dir, 'remote.git'));
    git('remote', 'add', 'origin', join(dir, 'remote.git'));
    return { root, write, git };
  }

  it('stages only local data and freshness.json', () => {
    const { root, write, git } = repo();
    const meeting = 'src/data/2026-2030/local/kommun/malmo/meetings/2026-11-25.json';
    write(meeting, '{}\n');
    write('src/data/freshness.json', '{ }\n');
    write('src/data/places/kommun-malmo.json', '{}\n');
    write('src/data/2026-2030/promises/x.json', '{}\n');
    write('stray.txt', 'x\n');
    stub('gh', 'echo "$@" >> "$RUNNER_TEMP/gh-calls"');

    expect(runStep('Open PR', {}, root).status).toBe(0);
    expect(git('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean)).toEqual([
      meeting,
      'src/data/freshness.json',
    ]);
    expect(readFileSync(join(dir, 'gh-calls'), 'utf8')).toContain('pr create --label local-ingest');
  });

  it('refuses to commit when something else is already staged', () => {
    const { root, write, git } = repo();
    write('src/data/2026-2030/local/kommun/malmo/meetings/2026-11-25.json', '{}\n');
    write('stray.txt', 'x\n');
    git('add', 'stray.txt');
    stub('gh', 'true');

    const result = runStep('Open PR', {}, root);
    expect(result.status).toBe(1);
    expect(result.log).toContain('outside the local data');
    expect(git('log', '--oneline').trim().split('\n')).toHaveLength(1);
  });
});
