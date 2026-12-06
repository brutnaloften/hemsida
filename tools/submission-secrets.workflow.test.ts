import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Cross-cutting secret-isolation check across ALL THREE submission workflows at once (epic
 * hemsida-fngu design S-11, bead hemsida-nfdp). Each of `submission-intake.workflow.test.ts`,
 * `submission-process.workflow.test.ts` and `submission-review.workflow.test.ts` already assert
 * similar properties FILE BY FILE (as part of testing each workflow's own specific step shape);
 * this file is the one place that re-derives the same three invariants generically, directly from
 * each file's raw YAML text, with no dependency on any one workflow's own step names ever staying
 * the same -- so a future step added to any of the three, under any name, is still covered.
 *
 * "ANTHROPIC_API_KEY" is the model credential that lets a submission judge run; a git-token-shaped
 * secret (`secrets.RIKSDAG_PR_TOKEN`, `github.token`, `secrets.GITHUB_TOKEN`) is what lets a step
 * push/merge/comment with elevated permissions. The whole point of S-11's step-level isolation is
 * that no single step ever holds both at once: a step that calls a model never also holds a
 * credential that could act on the repo on the model's behalf, and the model itself is never
 * given any tool through which it could reach either value anyway (see
 * `tools/lib/submission/structured-judge.ts` and `tools/lib/data-review/retry-judge.ts`'s own
 * module docs for the "no tool access at all" half of this).
 */

const WORKFLOW_FILES = [
  'submission-intake.yml',
  'submission-process.yml',
  'submission-review.yml',
] as const;

const WORKFLOWS_DIR = resolve(import.meta.dirname, '..', '.github/workflows');

function readWorkflow(name: string): string {
  return readFileSync(resolve(WORKFLOWS_DIR, name), 'utf8');
}

/** Every "- name: ..." step header, 6-space indented under `steps:` in all three workflows (the
 * same indentation `submission-process.workflow.test.ts`/`submission-review.workflow.test.ts`
 * already rely on for their own per-file step lookups). Splits the file into one chunk per step,
 * from that step's own header up to (not including) the next step header or end of file -- so
 * each chunk contains exactly one step's own keys (`env:`, `with:`, `run:`, ...), never a
 * neighbour's. */
function stepBlocks(yaml: string): string[] {
  const headerRe = /^ {6}- name: .*$/gm;
  const headers = [...yaml.matchAll(headerRe)];
  return headers.map((h, i) => {
    const start = h.index;
    const end = i + 1 < headers.length ? headers[i + 1]!.index : yaml.length;
    return yaml.slice(start, end);
  });
}

/** A step's own DIRECT `env:` mapping (10+-space entries under an 8-space `env:` key -- the exact
 * shape every per-file test already uses), as plain text; `''` if the step has none. Deliberately
 * ignores `with:`/`run:`/`if:` so a secret only ever REFERENCED inside a shell string (e.g. as
 * part of a larger expression) but not actually granted as an env var is not a false positive. */
function stepEnvMapping(block: string): string {
  const match = /\n {8}env:\n((?:(?: {10,}.*)?\n)*)/.exec(block);
  return match ? match[1]! : '';
}

const ANTHROPIC_KEY_RE = /secrets\.ANTHROPIC_API_KEY/;
const GIT_TOKEN_RE = /secrets\.RIKSDAG_PR_TOKEN|github\.token|secrets\.GITHUB_TOKEN/;

describe('submission workflows: cross-cutting secret isolation (epic design S-11, hemsida-nfdp)', () => {
  for (const file of WORKFLOW_FILES) {
    describe(file, () => {
      const yaml = readWorkflow(file);

      it('no step env: mapping grants both an Anthropic-key-shaped secret and a git-token-shaped one', () => {
        for (const block of stepBlocks(yaml)) {
          const env = stepEnvMapping(block);
          if (!env) continue;
          const hasAnthropic = ANTHROPIC_KEY_RE.test(env);
          const hasGitToken = GIT_TOKEN_RE.test(env);
          const nameMatch = /^ {6}- name: (.*)$/m.exec(block);
          const stepName = nameMatch ? nameMatch[1] : '(unnamed step)';
          expect(
            hasAnthropic && hasGitToken,
            `${file}: step "${stepName}" grants both an Anthropic-key-shaped secret and a ` +
              'git-token-shaped secret in the same env: mapping -- these must never be combined ' +
              'on one step (epic design S-11)',
          ).toBe(false);
        }
      });

      it('never references secrets.JEV_TOKEN anywhere (not needed in this epic)', () => {
        expect(yaml).not.toMatch(/secrets\.JEV_TOKEN/);
      });

      it('grants no secret via a job-level env: block (every secret must be step-level)', () => {
        // Job-level keys (runs-on, permissions, timeout-minutes, concurrency, steps, and a
        // job-level env: if one existed) sit at 4-space indent, one level under `  <job-id>:`
        // (2-space) and one level over a step's own keys (`- name:`/`env:`/`with:`/`run:` at
        // 6/8-space). A job-level `env:` would appear as a bare 4-space-indented `env:` key --
        // distinct from a step's own 8-space `env:` (checked above) and from `env:` keys nested
        // one level deeper still inside a `with:`/matrix block (10+-space).
        expect(yaml).not.toMatch(/^ {4}env:\s*$/m);
      });
    });
  }

  it('across all three files, no step env: mapping grants both an Anthropic-key-shaped secret and a git-token-shaped one', () => {
    // Re-states the per-file check above as one combined assertion, so a reviewer scanning just
    // this describe block's own titles sees the full cross-cutting property in one place, exactly
    // as the bead's acceptance criteria phrase it ("no single step's env: block contains BOTH ...
    // run against ALL THREE submission workflows at once").
    for (const file of WORKFLOW_FILES) {
      const yaml = readWorkflow(file);
      for (const block of stepBlocks(yaml)) {
        const env = stepEnvMapping(block);
        if (!env) continue;
        expect(ANTHROPIC_KEY_RE.test(env) && GIT_TOKEN_RE.test(env)).toBe(false);
      }
    }
  });
});
