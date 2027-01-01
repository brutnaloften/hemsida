/**
 * GET robots.txt once per host in tools/local-sources/ and print what came back, to learn how the
 * places treat a GitHub runner before anything is built on it (docs/local-ingest.md).
 *   node --experimental-strip-types tools/local-reachability.ts
 * Hosts on the never list are not requested. Nothing else is fetched.
 */
import { appendFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFetchSession, PolicyError } from './lib/local/fetch.ts';
import { renderReachability, reachabilityTargets } from './lib/local/reachability.ts';
import { defaultSourcesDir, loadSourceConfigs, neverReason } from './lib/local/source-config.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configs = loadSourceConfigs(defaultSourcesDir(root));
const targets = reachabilityTargets(configs);
const hosts = new Set(targets.map((t) => new URL(t.origin).host));
// A person starts this run, so ask-first hosts are included.
const session = createFetchSession({
  mode: 'manual',
  cacheDir: resolve(root, 'tools/out/local-cache'),
});

const rows = [];
for (const target of targets) {
  const result = await session.robots(target.origin, (url) => {
    // A redirect may leave the host only for another configured one.
    if (!hosts.has(url.host) || neverReason(url)) {
      throw new PolicyError(`redirects to ${url.host}, which is not configured`);
    }
  });
  rows.push({ ...target, result });
  console.log(`${target.origin}: ${result.status ?? 'no response'}`);
}
const table = renderReachability(rows);
console.log(`\n${table}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table);
