import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Static grep-based assertion (epic hemsida-fngu design S-11, bead hemsida-nfdp; hardened on
 * review of hemsida-nfdp's own PR #371, blocking finding #4): every file that is part of the
 * submission/data-review model-calling pipeline, as TEXT (not a unit test with mocked env vars),
 * never reads a git-token-shaped env var -- `GH_TOKEN`, `GITHUB_TOKEN`, `RIKSDAG_PR_TOKEN` or
 * `JEV_TOKEN` -- in ANY of dot notation (`process.env.X`), bracket notation
 * (`process.env['X']`/`process.env["X"]`) or destructuring (`const { X } = process.env`). A unit
 * test with a mocked `process.env` would only prove this module behaves correctly under the
 * environment the test happens to set up; a text search over the actual source proves the
 * capability does not exist in the code at all -- the model-calling code structurally cannot see
 * these values even if a future workflow change accidentally granted them at job level
 * (`tools/submission-secrets.workflow.test.ts` is the matching check on the workflow side).
 *
 * Review finding #4's own point: a plain grep for `process.env.X` is necessary but NOT
 * sufficient, because every judge factory in this pipeline (`createRelabelJudge`/`createJudge`/
 * `createPromiseDraftJudge`/`createPromiseReviewJudge`/`createReasoningJudge`, and
 * `tools/lib/data-review/judge.ts`'s own `createJudge`) takes an `env` PARAMETER that defaults to
 * `process.env` and threads it all the way down (`tools/process-submission.ts` passes the WHOLE
 * of `process.env` into every one of them). A string-grep over `process.env.*` fundamentally
 * cannot catch "the whole object was passed through a generic `env` parameter" -- the actual
 * safety property is that the PROMPT-BUILDING code those judges call (which is what could leak a
 * secret into text sent to the model) never reads from its own `env` parameter for anything at
 * all. That property is asserted directly below, against the real prompt-building modules, rather
 * than claimed informally in a comment.
 */

const FORBIDDEN_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'process.env.GH_TOKEN (dot)', re: /process\.env\.GH_TOKEN\b/ },
  {
    name: 'process.env[\'GH_TOKEN\'] / ["GH_TOKEN"] (bracket)',
    re: /process\.env\[\s*['"]GH_TOKEN['"]\s*\]/,
  },
  { name: 'process.env.GITHUB_TOKEN (dot)', re: /process\.env\.GITHUB_TOKEN\b/ },
  {
    name: 'process.env[\'GITHUB_TOKEN\'] / ["GITHUB_TOKEN"] (bracket)',
    re: /process\.env\[\s*['"]GITHUB_TOKEN['"]\s*\]/,
  },
  { name: 'process.env.RIKSDAG_PR_TOKEN (dot)', re: /process\.env\.RIKSDAG_PR_TOKEN\b/ },
  {
    name: 'process.env[\'RIKSDAG_PR_TOKEN\'] / ["RIKSDAG_PR_TOKEN"] (bracket)',
    re: /process\.env\[\s*['"]RIKSDAG_PR_TOKEN['"]\s*\]/,
  },
  { name: 'process.env.JEV_TOKEN (dot)', re: /process\.env\.JEV_TOKEN\b/ },
  {
    name: 'process.env[\'JEV_TOKEN\'] / ["JEV_TOKEN"] (bracket)',
    re: /process\.env\[\s*['"]JEV_TOKEN['"]\s*\]/,
  },
  // Destructuring straight off process.env, e.g. `const { GH_TOKEN } = process.env;` or
  // `const { GH_TOKEN, OTHER } = process.env;` -- any of the four names appearing inside a
  // destructuring pattern whose source is process.env.
  {
    name: 'destructuring { GH_TOKEN | GITHUB_TOKEN | RIKSDAG_PR_TOKEN | JEV_TOKEN } = process.env',
    re: /\{[^}]*\b(?:GH_TOKEN|GITHUB_TOKEN|RIKSDAG_PR_TOKEN|JEV_TOKEN)\b[^}]*\}\s*=\s*process\.env\b/,
  },
];

const SUBMISSION_DIR = resolve(import.meta.dirname); // tools/lib/submission

function tsFilesIn(dir: string): string[] {
  // Excludes *.test.ts: this file and every sibling test file is allowed to NAME the forbidden
  // patterns in prose/regex literals (as this very file does, right above) without that counting
  // as the production code itself reading one of these env vars.
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => resolve(dir, f));
}

const toolsRoot = resolve(import.meta.dirname, '..', '..'); // tools/

/**
 * Every file that is actually part of the model-calling pipeline for submissions AND the shared
 * data-review judge it reuses (review finding #4(c): the pre-review version only scanned
 * `tools/lib/submission/*.ts` plus `tools/lib/data-review/retry-judge.ts`, skipping
 * `tools/process-submission.ts` itself -- the CLI that constructs every judge and threads
 * `process.env` into all of them -- and three more files that run as part of the same pipeline:
 * `tools/lib/data-review/judge.ts` (the shared review judge `reviewCandidate` uses),
 * `tools/write-reasoning.ts` (the reasoning judge `process-submission.ts` also drives) and
 * `tools/review-data-pr.ts` (the independent review pass `submission-review.yml` runs on every
 * submission PR).
 */
const PIPELINE_FILES = [
  ...tsFilesIn(SUBMISSION_DIR).map((file) => ({
    file,
    label: `tools/lib/submission/${file.slice(SUBMISSION_DIR.length + 1)}`,
  })),
  {
    file: resolve(toolsRoot, 'lib', 'data-review', 'retry-judge.ts'),
    label: 'tools/lib/data-review/retry-judge.ts',
  },
  {
    file: resolve(toolsRoot, 'lib', 'data-review', 'judge.ts'),
    label: 'tools/lib/data-review/judge.ts',
  },
  { file: resolve(toolsRoot, 'process-submission.ts'), label: 'tools/process-submission.ts' },
  { file: resolve(toolsRoot, 'write-reasoning.ts'), label: 'tools/write-reasoning.ts' },
  // tools/lib/write-reasoning.ts (the LIBRARY module, distinct from the tools/write-reasoning.ts
  // CLI above) was missing from this list entirely (review on hemsida-nfdp round 3, minor
  // finding #4) -- it holds both `buildReasoningPrompt` and the reasoning judge factory that
  // threads a caller-supplied `env` through to `assertCiApiBilling`.
  {
    file: resolve(toolsRoot, 'lib', 'write-reasoning.ts'),
    label: 'tools/lib/write-reasoning.ts',
  },
  { file: resolve(toolsRoot, 'review-data-pr.ts'), label: 'tools/review-data-pr.ts' },
];

describe('submission + data-review pipeline: never reads a git-token-shaped env var (epic design S-11)', () => {
  // Guard against this test silently checking nothing if a directory listing or the fixed file
  // list above ever came back wrong (e.g. a bad path after a future rename).
  it('found at least the known pipeline files', () => {
    expect(PIPELINE_FILES.length).toBeGreaterThan(8);
  });

  for (const { file, label } of PIPELINE_FILES) {
    it(`${label} never reads GH_TOKEN / GITHUB_TOKEN / RIKSDAG_PR_TOKEN / JEV_TOKEN from process.env, in any form`, () => {
      const source = readFileSync(file, 'utf8');
      for (const { name, re } of FORBIDDEN_PATTERNS) {
        expect(
          source,
          `${label} contains a forbidden pattern (${name}) -- the model-calling pipeline must ` +
            'never be able to see a git/CI token, even by accident or via a non-dot access form',
        ).not.toMatch(re);
      }
    });
  }
});

/**
 * The actual safety property review finding #4(b) asks for, stated directly rather than inferred
 * from a grep that cannot see through an `env` parameter: the system-prompt-building modules every
 * judge factory above ultimately calls never reference `process.env` OR any locally-named `env`
 * variable/parameter at all -- not even to read `ANTHROPIC_API_KEY` (which they have no reason to:
 * the credential check happens in the judge FACTORY, before any prompt is built, never inside the
 * prompt text itself). If one of these ever started reading from `env`, that would be the actual
 * mechanism by which a secret threaded in via dependency injection could leak into model input --
 * a thing no `process.env.X` string-grep could ever catch.
 */
describe('submission + data-review prompt builders: never read from env at all (review finding #4(b))', () => {
  const PROMPT_FILES = ['evidence-prompt.ts', 'promise-prompt.ts', 'promise-review-prompt.ts'].map(
    (f) => resolve(SUBMISSION_DIR, f),
  );
  const DATA_REVIEW_PROMPT_FILE = resolve(toolsRoot, 'lib', 'data-review', 'prompt.ts');

  for (const file of [...PROMPT_FILES, DATA_REVIEW_PROMPT_FILE]) {
    const label = file.includes('data-review')
      ? 'tools/lib/data-review/prompt.ts'
      : `tools/lib/submission/${file.slice(SUBMISSION_DIR.length + 1)}`;

    it(`${label} never references env (process.env or an env parameter)`, () => {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/\benv\b/);
      expect(source).not.toMatch(/process\.env/);
    });
  }
});
