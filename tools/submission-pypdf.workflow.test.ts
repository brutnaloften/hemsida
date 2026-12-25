import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// A new promise's source is a PDF, read by `extract-pdf-pages.py` (pypdf), which the runner image
// does not ship. Without the install every new-promise submission is rejected (hemsida-2qke).
const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('pypdf in the submission workflows', () => {
  it.each([
    ['submission-process.yml', '- name: Run process-submission\n'],
    ['submission-review.yml', '- name: Run process-submission --revise\n'],
  ])('%s installs the pinned pypdf before running process-submission', (file, runStep) => {
    const yaml = read(`.github/workflows/${file}`);
    const install = yaml.indexOf('- name: Install pypdf\n');
    expect(install).toBeGreaterThan(-1);
    expect(yaml.indexOf(runStep)).toBeGreaterThan(install);
    const block = yaml.slice(install, yaml.indexOf('- name:', install + 1));
    expect(block).toContain('--require-hashes -r tools/requirements-pdf.txt');
    expect(block).toContain('>> "$GITHUB_PATH"');
  });

  it('pins an exact version with a hash', () => {
    expect(read('tools/requirements-pdf.txt')).toMatch(
      /^pypdf==\d+\.\d+\.\d+ --hash=sha256:[0-9a-f]{64}$/m,
    );
  });
});
