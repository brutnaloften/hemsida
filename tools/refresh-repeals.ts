/**
 * Write the repeal date of each law's base act into the decision files of every term, from the
 * SFS register page of the act (docs/data-model.md, "Later decisions and repealed acts").
 *   node --experimental-strip-types tools/refresh-repeals.ts [--limit N] [--offline] [--dry-run]
 *     [--root <dir>] [--cache <dir>]
 * One request per second, at most --limit (400) acts a run, the longest unchecked first; the check
 * times are kept in <cache>/repeal-checks.json, so successive runs go round all acts. Fetched pages
 * go to <cache> (tools/out/sfsr-cache, shared with ingest-sfs). `--offline` reads the cached pages
 * of every act instead: it adds dates and never removes one. No model.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { format } from 'oxfmt';
import { loadJson, writeFileAtomic, writeJsonAtomic } from './lib/json.ts';
import { applyRegisterPage, disagreeingActs, dueActs } from './lib/repeals.ts';
import { decisionSchema, type Decision } from './lib/schema.ts';
import { parseRegisterPage, registerUrl, type RegisterPage } from './lib/sfs-register.ts';

const USER_AGENT =
  'brutna-loften-tools (+https://github.com/brutnaloften/hemsida; sequential, 1 request/s, cached)';
/** A register that fails this many times in a row is down: stop and try again next run. */
const MAX_FAILURES_IN_A_ROW = 5;

const { values } = parseArgs({
  options: {
    limit: { type: 'string', default: '400' },
    offline: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    cache: { type: 'string' },
  },
});
const root = resolve(values.root!);
const cacheDir = resolve(values.cache ?? resolve(root, 'tools/out/sfsr-cache'));
const offline = values.offline!;
const dryRun = values['dry-run']!;
if (!/^[1-9]\d*$/.test(values.limit!)) throw new Error('--limit must be a positive integer');

const files = new Map<string, Decision>();
const data = resolve(root, 'src/data');
for (const term of readdirSync(data)) {
  const dir = resolve(data, term, 'decisions');
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    files.set(resolve(dir, f), decisionSchema.parse(loadJson(resolve(dir, f))));
  }
}
const byAct = new Map<string, string[]>();
for (const [path, d] of files) {
  for (const base of new Set(d.laws.map((l) => l.base_sfs))) {
    byAct.set(base, [...(byAct.get(base) ?? []), path]);
  }
}

const checkedFile = resolve(cacheDir, 'repeal-checks.json');
const checked: Record<string, string> = existsSync(checkedFile)
  ? (loadJson(checkedFile) as Record<string, string>)
  : {};
const acts = offline
  ? [...byAct.keys()]
  : dueActs([...byAct.keys()], checked, Number(values.limit), disagreeingActs([...files.values()]));
const cacheFile = (act: string) => resolve(cacheDir, `bet-${act.replace(':', '-')}.html`);

let lastStart = Number.NEGATIVE_INFINITY;
async function fetchPage(act: string): Promise<string> {
  const wait = lastStart + 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastStart = Date.now();
  const res = await fetch(registerUrl(act), {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GET ${registerUrl(act)} failed: ${res.status}`);
  return res.text();
}

const written = new Set<string>();
const unread: string[] = [];
let failures = 0;
let done = 0;
for (const act of acts) {
  if (dryRun && !offline) break;
  let html: string;
  let page: RegisterPage | null = null;
  try {
    if (offline) {
      if (!existsSync(cacheFile(act))) {
        unread.push(`${act} (not cached)`);
        continue;
      }
      html = readFileSync(cacheFile(act), 'utf8');
    } else {
      html = await fetchPage(act);
      failures = 0;
    }
  } catch (err) {
    unread.push(`${act} (${err instanceof Error ? err.message : String(err)})`);
    if (++failures >= MAX_FAILURES_IN_A_ROW) {
      console.error(`${failures} requests failed in a row, stopping`);
      process.exitCode = 1;
      break;
    }
    continue;
  }
  done++;
  try {
    page = parseRegisterPage(html);
    if (page.base.sfs !== act) throw new Error(`the page is about ${page.base.sfs}`);
  } catch (err) {
    unread.push(`${act} (${err instanceof Error ? err.message : String(err)})`);
    page = null;
  }
  if (page) {
    for (const path of byAct.get(act)!) {
      const next = applyRegisterPage(files.get(path)!, page, { fresh: !offline });
      if (!next) continue;
      files.set(path, next);
      written.add(path);
      if (dryRun) continue;
      const id = next.id;
      const out = await format(`${id}.json`, JSON.stringify(next, null, 2) + '\n');
      if (out.errors.length > 0) throw new Error(`${path}: oxfmt: ${out.errors[0]!.message}`);
      writeFileAtomic(path, out.code);
    }
  }
  // Written as the run goes: a run that is cut off keeps what it did.
  if (!offline) {
    if (page) mkdirSync(cacheDir, { recursive: true });
    if (page) writeFileAtomic(cacheFile(act), html);
    // An unreadable page counts as checked too, so it does not take a place in every run.
    mkdirSync(cacheDir, { recursive: true });
    checked[act] = new Date().toISOString();
    writeJsonAtomic(checkedFile, checked);
  }
}

console.log(
  dryRun && !offline
    ? `--dry-run: would check ${acts.length} of ${byAct.size} base acts`
    : `${done} of ${byAct.size} base acts checked, ${written.size} decision files ` +
        `${dryRun ? 'would be ' : ''}updated`,
);
if (unread.length) console.log(`not read: ${unread.length}: ${unread.join(', ')}`);
