import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, 'write-analysis.ts');

describe('write-analysis CLI, api judge wiring', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  // Every judge, the ideology screen included, is built at startup. A judge built without the
  // ci-api-billing opt-in throws the billing gate there, before any promise is read, which would
  // break every CI `--judge api` call (also `--sections progress`, which never screens).
  it('builds every judge, the ideology screen included, under --judge api --ci-api-billing', () => {
    dir = mkdtempSync(join(tmpdir(), 'write-analysis-cli-'));
    mkdirSync(join(dir, 'src/data/2026-2030/promises'), { recursive: true });
    const report = join(dir, 'report.json');
    const res = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        SCRIPT,
        '--root',
        dir,
        '--offline',
        '--judge',
        'api',
        '--ci-api-billing',
        '--ids',
        'no-such-promise',
        '--report',
        report,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          BRUTNA_CI_API_BILLING: '1',
          GITHUB_ACTIONS: 'true',
          ANTHROPIC_API_KEY: 'test-key-never-sent',
          ANTHROPIC_AUTH_TOKEN: '',
        },
      },
    );
    expect(res.stderr).not.toMatch(/api-billing gate/);
    // The unknown id fails on its own, after startup; no model call is made for it.
    const items = JSON.parse(readFileSync(report, 'utf8')).items as { id: string }[];
    expect(items.map((r) => r.id)).toEqual(['no-such-promise']);
  });
});
