import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIRM_MARKER, renderConfirmation } from './lib/submission/confirm.ts';

// The workflow YAML itself (hemsida-fngu.9), same style as riksdag-review.workflow.test.ts: the
// bead's acceptance criteria require specific properties of the YAML, not just of the tools it
// calls.
const yamlPath = resolve(import.meta.dirname, '..', '.github/workflows/submission-intake.yml');
const yaml = readFileSync(yamlPath, 'utf8');

describe('submission-intake.yml', () => {
  it('triggers on issues opened and edited only', () => {
    const onBlock = yaml.slice(yaml.indexOf('\non:'), yaml.indexOf('\npermissions:'));
    expect(onBlock).toMatch(/issues:\s*\n\s*types:\s*\[opened,\s*edited\]/);
  });

  it('gates the job on the user-submission label', () => {
    const jobsBlock = yaml.slice(yaml.indexOf('\njobs:'));
    expect(jobsBlock).toMatch(
      /if:\s*contains\(github\.event\.issue\.labels\.\*\.name,\s*'user-submission'\)/,
    );
  });

  it('grants only issues: write and contents: read, nothing else', () => {
    const permBlock = yaml.slice(yaml.indexOf('\npermissions:'), yaml.indexOf('\nconcurrency:'));
    expect(permBlock).toMatch(/issues:\s*write/);
    expect(permBlock).toMatch(/contents:\s*read/);
    // No other permission scope anywhere in that block (e.g. no pull-requests, no actions, no
    // contents: write) -- this workflow never touches git or opens a PR.
    const scopeLines = permBlock
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^[a-z-]+:\s*(read|write|none)\s*$/.test(l));
    expect(scopeLines.sort()).toEqual(['contents: read', 'issues: write']);
  });

  it('has its own concurrency group, keyed by the issue number', () => {
    expect(yaml).toMatch(
      /concurrency:\s*\n\s*group:\s*submission-intake-\$\{\{\s*github\.event\.issue\.number\s*\}\}/,
    );
  });

  it('grants no ANTHROPIC_API_KEY, RIKSDAG_PR_TOKEN or JEV_TOKEN anywhere (epic design S-11): pure validation, github.token is enough', () => {
    expect(yaml).not.toMatch(/ANTHROPIC_API_KEY/);
    expect(yaml).not.toMatch(/RIKSDAG_PR_TOKEN/);
    expect(yaml).not.toMatch(/JEV_TOKEN/);
  });

  it('never interpolates ${{ github.event.* }} free text directly inside a run: step body', () => {
    // `${{ github.event.* }}` may appear inside `with:`/`env:` mappings, `if:` conditions and
    // `concurrency.group` (all YAML-level substitution) -- never as part of the literal text of a
    // `run:` script body, where it would be shell-injectable (S-8).
    const runBlocks = [
      ...yaml.matchAll(/run: \|\n([\s\S]*?)(?=\n {6}- name:|\n {4}[a-z]|\n*$)/g),
    ].map((m) => m[1]!);
    expect(runBlocks.length).toBeGreaterThan(0);
    for (const block of runBlocks) {
      expect(block).not.toMatch(/\$\{\{\s*github\.event\./);
    }
  });

  it('writes the issue body to a file from env, not inline in a run: script', () => {
    const writeStep = yaml.slice(
      yaml.indexOf('- name: Write issue body to a file'),
      yaml.indexOf('- name: Check for an existing confirmation marker'),
    );
    expect(writeStep).toMatch(
      /env:\s*\n\s*ISSUE_BODY:\s*\$\{\{\s*github\.event\.issue\.body\s*\}\}/,
    );
    expect(writeStep).toMatch(/printf '%s' "\$ISSUE_BODY" > \/tmp\/issue-body\.txt/);
  });

  it('guards validation, the problem comment and the confirmation append all on the marker not already being present', () => {
    for (const stepName of [
      '- name: Validate the submission',
      '- name: Post problem comment',
      '- name: Append the confirmation checkbox',
      '- name: Post confirmation instructions comment',
    ]) {
      const idx = yaml.indexOf(stepName);
      expect(idx, `${stepName} should exist`).toBeGreaterThan(-1);
      const nextStepIdx = yaml.indexOf('\n      - name:', idx + stepName.length);
      const step = yaml.slice(idx, nextStepIdx === -1 ? undefined : nextStepIdx);
      expect(step, `${stepName} should guard on already_confirmed == 'false'`).toMatch(
        /steps\.marker\.outputs\.already_confirmed == 'false'/,
      );
    }
  });

  it('only posts a problem comment when validation found problems, and only appends/announces the confirmation when validation was OK', () => {
    const problemStep = yaml.slice(
      yaml.indexOf('- name: Post problem comment'),
      yaml.indexOf('- name: Append the confirmation checkbox'),
    );
    expect(problemStep).toMatch(/steps\.validate\.outputs\.status == 'PROBLEMS'/);

    const appendStep = yaml.slice(
      yaml.indexOf('- name: Append the confirmation checkbox'),
      yaml.indexOf('- name: Post confirmation instructions comment'),
    );
    expect(appendStep).toMatch(/steps\.validate\.outputs\.status == 'OK'/);

    const announceStep = yaml.slice(yaml.indexOf('- name: Post confirmation instructions comment'));
    expect(announceStep).toMatch(/steps\.validate\.outputs\.status == 'OK'/);
  });

  it('posts both comments and the issue edit using github.token (so the author is github-actions[bot])', () => {
    for (const stepName of [
      '- name: Post problem comment',
      '- name: Append the confirmation checkbox',
      '- name: Post confirmation instructions comment',
    ]) {
      const idx = yaml.indexOf(stepName);
      const nextStepIdx = yaml.indexOf('\n      - name:', idx + stepName.length);
      const step = yaml.slice(idx, nextStepIdx === -1 ? undefined : nextStepIdx);
      expect(step, `${stepName} should use GH_TOKEN: github.token`).toMatch(
        /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/,
      );
    }
  });

  it('the appended checkbox block matches confirm.ts exactly (marker and rendered text)', () => {
    const appendStep = yaml.slice(
      yaml.indexOf('- name: Append the confirmation checkbox'),
      yaml.indexOf('- name: Post confirmation instructions comment'),
    );
    expect(appendStep).toContain(CONFIRM_MARKER);
    const expected = renderConfirmation();
    for (const line of expected.split('\n')) {
      expect(appendStep).toContain(line);
    }
  });

  it('checks for an existing confirmation marker using the real CONFIRM_MARKER string', () => {
    const markerStep = yaml.slice(
      yaml.indexOf('- name: Check for an existing confirmation marker'),
      yaml.indexOf('- name: Validate the submission'),
    );
    expect(markerStep).toContain(CONFIRM_MARKER);
  });

  it('installs both root and tools/ dependencies before running the validator', () => {
    expect(yaml).toMatch(/run:\s*pnpm install --frozen-lockfile/);
    expect(yaml).toMatch(/working-directory:\s*tools\s*\n\s*run:\s*pnpm install --frozen-lockfile/);
  });

  it('runs the no-model validator wrapper, not a model-calling tool', () => {
    expect(yaml).toMatch(/node --experimental-strip-types tools\/submission-validate\.ts/);
  });

  it('has a timeout-minutes', () => {
    expect(yaml).toMatch(/timeout-minutes:/);
  });
});
