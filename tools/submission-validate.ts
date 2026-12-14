/**
 * Thin, no-model entrypoint `submission-intake.yml` runs to validate a submission issue's body
 * (epic hemsida-fngu, bead hemsida-fngu.9). Wraps the already-merged pure parser,
 * `parseSubmissionIssue` (`tools/lib/submission/issue.ts`, hemsida-fngu.3) -- this file adds
 * nothing but I/O and a CLI shape, because the real orchestrating tool
 * (`tools/process-submission.ts`, hemsida-fngu.8, including a `--validate-only` flag) has not
 * merged yet. Once it has, this wrapper can be replaced by that flag; nothing else should grow
 * here in the meantime.
 *
 *   node --experimental-strip-types tools/submission-validate.ts --body-file <path>
 *
 * `--body-file` holds the raw issue body (the workflow writes it there from `env`, never
 * interpolates it into a shell string -- S-8). Exits 0 either way; the result is reported on
 * stdout as one line, `OK` or `PROBLEMS` followed by each Swedish problem sentence on its own
 * line, for the workflow step to branch on.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseSubmissionIssue } from './lib/submission/issue.ts';

const { values } = parseArgs({
  options: {
    'body-file': { type: 'string' },
  },
});

const bodyFile = values['body-file'];
if (!bodyFile) {
  throw new Error('--body-file is required');
}

const body = readFileSync(bodyFile, 'utf8');
const result = parseSubmissionIssue(body);

if (result.ok) {
  console.log('OK');
} else {
  console.log('PROBLEMS');
  for (const problem of result.problems) {
    console.log(problem);
  }
}
