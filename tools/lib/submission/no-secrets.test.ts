import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Static grep-based assertion (epic hemsida-fngu design S-11, bead hemsida-nfdp): every
 * `tools/lib/submission/*.ts` source file's own TEXT, not a unit test with mocked env vars, never
 * reads `process.env.GH_TOKEN`, `process.env.GITHUB_TOKEN`, `process.env.RIKSDAG_PR_TOKEN` or
 * `process.env.JEV_TOKEN`. A unit test with a mocked `process.env` would only prove this module
 * behaves correctly under the environment the test happens to set up; a text search over the
 * actual source proves the capability does not exist in the code at all -- the model-calling code
 * in this directory structurally cannot see these values even if a future workflow change
 * accidentally granted them at job level (`tools/submission-secrets.workflow.test.ts` is the
 * matching check on the workflow side: no job-level env: block grants a secret in the first
 * place). `tools/lib/data-review/retry-judge.ts` -- the reused evidence-drafter judge
 * (hemsida-fngu.5) -- is checked too, since it is part of the same submission code path even
 * though it lives outside `tools/lib/submission/`.
 */

const FORBIDDEN_PATTERNS = [
  /process\.env\.GH_TOKEN\b/,
  /process\.env\.GITHUB_TOKEN\b/,
  /process\.env\.RIKSDAG_PR_TOKEN\b/,
  /process\.env\.JEV_TOKEN\b/,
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

describe('tools/lib/submission/*.ts: never reads a git-token-shaped env var (epic design S-11)', () => {
  const files = [
    ...tsFilesIn(SUBMISSION_DIR),
    resolve(import.meta.dirname, '..', 'data-review', 'retry-judge.ts'),
  ];

  // Guard against this test silently checking nothing if the directory listing ever came back
  // empty (e.g. a bad path after a future rename).
  it('found at least the known submission source files', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  for (const file of files) {
    const relative = file.includes('data-review')
      ? 'tools/lib/data-review/retry-judge.ts'
      : `tools/lib/submission/${file.slice(SUBMISSION_DIR.length + 1)}`;

    it(`${relative} never reads process.env.GH_TOKEN / GITHUB_TOKEN / RIKSDAG_PR_TOKEN / JEV_TOKEN`, () => {
      const source = readFileSync(file, 'utf8');
      for (const pattern of FORBIDDEN_PATTERNS) {
        expect(
          source,
          `${relative} contains a forbidden pattern: ${pattern} -- the model-calling code in ` +
            'this directory must never be able to see a git/CI token, even by accident',
        ).not.toMatch(pattern);
      }
    });
  }
});
