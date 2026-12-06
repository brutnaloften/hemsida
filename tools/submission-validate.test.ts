import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FIELD_IDS, FIELD_LABELS, SUBMISSION_TYPE_LABELS } from './lib/submission/issue.ts';

// `submission-validate.ts` is the thin CLI entrypoint `submission-intake.yml` runs (hemsida-fngu.9)
// -- it has no test of its own beyond the already-covered `parseSubmissionIssue`
// (`tools/lib/submission/issue.test.ts`). This exercises the actual CLI (argv parsing, file I/O,
// stdout shape), not the parser's logic, by invoking it as a real child process the way the
// workflow does.

const scriptPath = resolve(import.meta.dirname, 'submission-validate.ts');
let tmpDir: string;

afterEach(() => {
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

/** Same shape GitHub actually renders a form body into (`### <label>` then a blank line then the
 * value, `_No response_` for an empty field) -- mirrors `issue.test.ts`'s `renderedBody`. */
function renderedBody(values: Partial<Record<(typeof FIELD_IDS)[number], string>>): string {
  return FIELD_IDS.map((id) => `### ${FIELD_LABELS[id]}\n\n${values[id] ?? '_No response_'}`).join(
    '\n\n',
  );
}

function runValidate(body: string): { status: string; stdout: string } {
  tmpDir = mkdtempSync(join(tmpdir(), 'submission-validate-test-'));
  const bodyFile = join(tmpDir, 'body.txt');
  writeFileSync(bodyFile, body);
  const stdout = execFileSync(
    process.execPath,
    ['--experimental-strip-types', scriptPath, '--body-file', bodyFile],
    { encoding: 'utf8' },
  );
  const [status] = stdout.split('\n');
  return { status: status!, stdout };
}

describe('submission-validate.ts', () => {
  it('prints OK for a valid submission issue body', () => {
    const body = renderedBody({
      submission_type: SUBMISSION_TYPE_LABELS.evidence,
      promise: 'https://xn--brutnalften-xfb.se/lofte/kd-miljardinvesteringar-infrastruktur',
      source_urls: 'https://data.riksdagen.se/dokument/HB03167.html',
      notes: 'Hittade detta i senaste nyhetsbrevet.',
    });
    const { status } = runValidate(body);
    expect(status).toBe('OK');
  });

  it('prints PROBLEMS plus the expected Swedish problem text for an invalid submission issue body', () => {
    // No submission_type, no promise reference, no sources at all -- should fail parsing.
    const body = renderedBody({});
    const { status, stdout } = runValidate(body);
    expect(status).toBe('PROBLEMS');
    expect(stdout.toLowerCase()).toContain('typ av inskick');
  });

  it('throws when --body-file is missing', () => {
    expect(() =>
      execFileSync(process.execPath, ['--experimental-strip-types', scriptPath], {
        encoding: 'utf8',
      }),
    ).toThrow();
  });
});
