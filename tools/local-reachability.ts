/**
 * GET robots.txt once per host in tools/local-sources/ and print what came back, to learn how the
 * places treat a GitHub runner before anything is built on it (docs/local-ingest.md).
 *   node --experimental-strip-types tools/local-reachability.ts
 * Hosts on the never list are not requested. Nothing else is fetched.
 */
import { appendFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFetchSession } from './lib/local/fetch.ts';
import { renderReachability, reachabilityTargets } from './lib/local/reachability.ts';
import { defaultSourcesDir, loadSourceConfigs } from './lib/local/source-config.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const targets = reachabilityTargets(loadSourceConfigs(defaultSourcesDir(root)));
const session = createFetchSession({
  mode: 'scheduled',
  cacheDir: resolve(root, 'tools/out/local-cache'),
});

const rows = [];
for (const target of targets) {
  const result = await session.robots(target.origin);
  rows.push({ ...target, result });
  console.log(`${target.origin}: ${result.status ?? 'no response'}`);
}
const table = renderReachability(rows);
console.log(`\n${table}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table);
