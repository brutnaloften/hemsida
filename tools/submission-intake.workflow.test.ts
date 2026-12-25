import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONFIRM_MARKER,
  CONFIRM_POSTED_MARKER,
  renderConfirmation,
} from './lib/submission/confirm.ts';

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
    // `if: >` folded scalar since hemsida-taop (the web-App skip clause follows; its behaviour is
    // evaluated in tools/submission-web.workflow.test.ts).
    expect(jobsBlock).toMatch(
      /if:\s*>?\s*contains\(github\.event\.issue\.labels\.\*\.name,\s*'user-submission'\)/,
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
    // `run:` script body, where it would be shell-injectable (S-8). Covers both multi-line
    // `run: |` blocks and single-line `run: <command>` steps.
    const multiLineBlocks = [
      ...yaml.matchAll(/run: \|\n([\s\S]*?)(?=\n {6}- name:|\n {4}[a-z]|\n*$)/g),
    ].map((m) => m[1]!);
    const singleLineBlocks = [...yaml.matchAll(/^ *run: (?!\|)(.*)$/gm)].map((m) => m[1]!);
    expect(multiLineBlocks.length).toBeGreaterThan(0);
    expect(singleLineBlocks.length).toBeGreaterThan(0);
    for (const block of [...multiLineBlocks, ...singleLineBlocks]) {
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

  it('guards validation, the problem comment and the confirmation append all on confirm-state, not the marker alone', () => {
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
      expect(
        step,
        `${stepName} should guard on confirm-state's already_confirmed == 'false'`,
      ).toMatch(/steps\.confirm-state\.outputs\.already_confirmed == 'false'/);
      // Never the raw body-marker check alone -- that's exactly the forgeable shortcut this fix
      // removes (see tools/lib/submission/confirm.ts, "SECURITY").
      expect(step).not.toMatch(/steps\.marker\.outputs\.already_confirmed/);
    }
  });

  it('checks for a bot-authored confirmation comment before trusting the body marker, and never treats the body marker alone as already-confirmed', () => {
    // The "Check for a bot confirmation comment" step only runs once a body marker was found, and
    // queries the issue's own comments (via gh api) for one authored by github-actions[bot] --
    // not anything read out of the submitter-controlled body.
    const botCommentStep = yaml.slice(
      yaml.indexOf('- name: Check for a bot confirmation comment'),
      yaml.indexOf('- name: Determine confirmation state'),
    );
    expect(botCommentStep.length).toBeGreaterThan(0);
    expect(botCommentStep).toMatch(/steps\.marker\.outputs\.marker_in_body == 'true'/);
    expect(botCommentStep).toMatch(/github\.actions\[bot\]|github-actions\[bot\]/);
    expect(botCommentStep).toContain('gh api');
    expect(botCommentStep).toContain(CONFIRM_POSTED_MARKER);

    // "Determine confirmation state" is the only step allowed to set already_confirmed=true, and
    // it requires BOTH the body marker AND the bot-comment check, not the marker alone.
    const confirmStateStep = yaml.slice(
      yaml.indexOf('- name: Determine confirmation state'),
      yaml.indexOf('- name: Post invalid confirmation comment'),
    );
    expect(confirmStateStep).toMatch(
      /MARKER_IN_BODY[\s\S]*?steps\.marker\.outputs\.marker_in_body/,
    );
    expect(confirmStateStep).toMatch(
      /BOT_CONFIRMED[\s\S]*?steps\.bot-comment\.outputs\.bot_confirmed/,
    );
    expect(confirmStateStep).toMatch(
      /"\$MARKER_IN_BODY" = "true" ] && \[ "\$BOT_CONFIRMED" = "true"/,
    );

    // A marker with no matching bot comment is flagged, not silently trusted.
    const invalidStep = yaml.slice(
      yaml.indexOf('- name: Post invalid confirmation comment'),
      yaml.indexOf('- name: Validate the submission'),
    );
    expect(invalidStep).toMatch(/steps\.confirm-state\.outputs\.forged == 'true'/);
  });

  it('re-fetches the current issue body before appending, instead of trusting the event payload snapshot', () => {
    const appendStep = yaml.slice(
      yaml.indexOf('- name: Append the confirmation checkbox'),
      yaml.indexOf('- name: Post confirmation instructions comment'),
    );
    expect(appendStep).toMatch(/gh issue view "\$ISSUE_NUMBER" --json body --jq '\.body'/);
  });

  it('posts the bot-only marker in the confirmation instructions comment so later runs can detect a genuine confirmation', () => {
    const announceStep = yaml.slice(yaml.indexOf('- name: Post confirmation instructions comment'));
    expect(announceStep).toContain(CONFIRM_POSTED_MARKER);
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
