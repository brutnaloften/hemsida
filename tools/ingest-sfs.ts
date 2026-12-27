/**
 * Build the proposition -> SFS index for a term from Regeringskansliets SFS-register.
 *   node --experimental-strip-types tools/ingest-sfs.ts [--term 2022-2026] [--limit N]
 *     [--prop <dok_id>] [--dry-run] [--refresh] [--riksdag-store <path>] [--cache <dir>] [--out <dir>]
 *     [--sfs-text <dir>]
 *
 * For every non-skrivelse proposition (budget propositions included) in tools/out/riksdag-store/<term>.json it runs
 * `/sfsr/adv?fritext=<rm>:<nr>`, fetches the register page of each hit once, and keeps the
 * entries whose Förarbeten cite exactly that proposition. Requests are sequential, one per
 * second; every raw page is cached in tools/out/sfsr-cache/ so a re-run (or a resumed run) only
 * fetches what is missing (`--refresh` refetches the cached searches and register pages for propositions that had no
 * law in the previous store). Searches with more than 30 hits are read page by page; a single
 * hit comes back as the register page itself. A repeal-only act has no Ikraft in the register; its
 * in-force date is read from its own text in --sfs-text (tools/out/sfs-text, from fetch-sfs-text)
 * when that is cached, or from tools/sfs-supplements.json. After the run it warns about laws whose
 * deciding betänkande (cached in tools/out/riksdag-text) treats none of the cited propositions, as
 * tools/check-sfs-bets.ts does. Output: tools/out/sfs-store/<term>.json (gitignored). See
 * docs/riksdag-api.md ("SFS register").
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isSkrivelse, type StoreDocument } from './lib/apply-links.ts';
import { writeFileAtomic, writeJsonAtomic } from './lib/json.ts';
import { loadTermPromises, priorProps } from './lib/prior-props.ts';
import { defaultStorePath, loadStore } from './lib/riksdag-ingest.ts';
import { isRepealOnly, repealDateFromText } from './lib/sfs-law-text.ts';
import {
  betIdsByDesignation,
  lawsWithUntreatedProps,
  renderUntreatedProps,
} from './lib/sfs-bet-check.ts';
import {
  applySfsSupplements,
  applyStartOrdinances,
  collectSearchHits,
  matchingLaws,
  mergeLaw,
  parseRegisterPage,
  registerUrl,
  searchPageUrl,
  searchUrl,
  SEARCH_PAGE_SIZE,
  sfsKey,
  sfsStoreSchema,
  sfsPropCorrectionsSchema,
  sfsSupplementsSchema,
  startOrdinances,
  unsourcedNeighbours,
  type BasedEntry,
  type RegisterPage,
  type SfsLaw,
  type SfsStore,
} from './lib/sfs-register.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USER_AGENT =
  'brutna-loften-tools (+https://github.com/brutnaloften/hemsida; sequential, 1 request/s, cached)';
const TIMEOUT_MS = 30_000;
const MIN_INTERVAL_MS = 1000;

const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    limit: { type: 'string' },
    prop: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    refresh: { type: 'boolean', default: false },
    'riksdag-store': { type: 'string' },
    cache: { type: 'string', default: resolve(root, 'tools/out/sfsr-cache') },
    'sfs-text': { type: 'string', default: resolve(root, 'tools/out/sfs-text') },
    out: { type: 'string', default: resolve(root, 'tools/out/sfs-store') },
  },
});
const term = values.term!;
const dryRun = values['dry-run']!;
const refresh = values.refresh!;
const cacheDir = resolve(values.cache!);
const outPath = resolve(values.out!, `${term}.json`);
const riksdagStore = loadStore(
  values['riksdag-store'] ? resolve(values['riksdag-store']) : defaultStorePath(root, term),
  term,
);

const stored = Object.values(riksdagStore.documents) as StoreDocument[];
// Propositions promises link from before the store's window (hemsida-nrj6).
const prior = priorProps(loadTermPromises(root, term), riksdagStore.documents);
const docs = [...stored, ...prior];
const byRef = new Map<string, string>();
// Several documents can share a reference (a budget bill's utgiftsområden): the main one, the shortest dok_id, wins.
for (const d of docs) {
  if (d.doktyp !== 'prop') continue;
  const ref = `${d.rm}:${d.beteckning}`;
  const have = byRef.get(ref);
  if (!have || d.dok_id.length < have.length) byRef.set(ref, d.dok_id);
}
const resolveProp = (ref: string) => byRef.get(ref);

let props = docs.filter((d) => d.doktyp === 'prop' && !isSkrivelse(d));
if (values.prop) props = props.filter((d) => d.dok_id === values.prop);
props.sort((a, b) => a.dok_id.localeCompare(b.dok_id));
// A budget bill is stored as one main document plus one per utgiftsområde, all with the same
// rm:beteckning (Prop. 2025/26:1). The register is searched once per reference and the laws are
// reachable from every document of it.
const siblings = new Map<string, string[]>();
for (const d of docs.filter((x) => x.doktyp === 'prop' && !isSkrivelse(x))) {
  const ref = `${d.rm}:${d.beteckning}`;
  siblings.set(ref, [...(siblings.get(ref) ?? []), d.dok_id]);
}
const seenRefs = new Set<string>();
props = props.filter((d) => {
  const ref = `${d.rm}:${d.beteckning}`;
  if (seenRefs.has(ref)) return false;
  seenRefs.add(ref);
  return true;
});
if (values.limit) {
  if (!/^[1-9]\d*$/.test(values.limit)) throw new Error('--limit must be a positive integer');
  props = props.slice(0, Number.parseInt(values.limit, 10));
}

let lastStart = Number.NEGATIVE_INFINITY;
let fetched = 0;

/** Cache names refetched in this run, so `ignoreCache` refetches a page only once. */
const refreshed = new Set<string>();
/** Cached pages a dry run with `--refresh` would refetch (it reads the cached copy instead). */
const wouldRefetch = new Set<string>();

/**
 * Cached GET with a 1 request/s throttle and a few retries on 429/5xx. `ignoreCache` refetches a
 * cached page once per run. A dry run never fetches: it reads a cached page even when `ignoreCache`
 * is set (and counts it in `wouldRefetch`), and returns null for a page that is not cached.
 */
async function getPage(
  cacheName: string,
  url: string,
  ignoreCache = false,
): Promise<string | null> {
  const file = resolve(cacheDir, cacheName);
  const cached = existsSync(file);
  const skipCache = ignoreCache && !refreshed.has(cacheName);
  if (cached && (!skipCache || dryRun)) {
    if (skipCache) wouldRefetch.add(cacheName);
    return readFileSync(file, 'utf8');
  }
  if (dryRun) return null;
  let delay = 2000;
  for (let attempt = 0; ; attempt++) {
    const wait = lastStart + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastStart = Date.now();
    let res: Response | undefined;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      if (attempt >= 3) throw err;
    }
    if (res?.ok) {
      const text = await res.text();
      mkdirSync(cacheDir, { recursive: true });
      writeFileAtomic(file, text);
      refreshed.add(cacheName);
      fetched++;
      return text;
    }
    if (res) {
      await res.body?.cancel().catch(() => undefined);
      if (!(res.status === 429 || res.status >= 500) || attempt >= 3) {
        throw new Error(`GET ${url} failed: ${res.status}`);
      }
    }
    await new Promise((r) => setTimeout(r, delay));
    delay *= 2;
  }
}

const previous = existsSync(outPath)
  ? sfsStoreSchema.parse(JSON.parse(readFileSync(outPath, 'utf8')))
  : undefined;
const laws: Record<string, SfsLaw> = {};
const byProp: Record<string, string[]> = {};
const registerEntries: BasedEntry[] = [];
/** Dry run only: propositions whose search or register pages are not cached, so not counted. */
const uncounted: string[] = [];

for (const [i, d] of props.entries()) {
  const ref = `${d.rm}:${d.beteckning}`;
  const safe = ref.replace(/[/:]/g, '-');
  // Refetch a cached search page only for props that had no law in the previous store.
  const stale = refresh && !previous?.byProp[d.dok_id];
  const searchHtml = await getPage(`adv-${safe}.html`, searchUrl(d.rm, d.beteckning), stale);
  if (searchHtml === null) {
    console.log(`[${i + 1}/${props.length}] ${d.dok_id} Prop. ${ref}: not cached (dry run)`);
    uncounted.push(d.dok_id);
    continue;
  }
  const pageHtml = new Map<number, string>();
  let missing = false;
  const search = await collectSearchHits(searchHtml, async (n) => {
    const html = await getPage(
      `adv-${safe}-p${n}.html`,
      searchPageUrl(d.rm, d.beteckning, n),
      stale,
    );
    if (html === null) {
      missing = true;
      return '<div>Inga träffar</div>';
    }
    pageHtml.set(n, html);
    return html;
  }).catch((err: unknown) => {
    throw new Error(`${ref}: ${err instanceof Error ? err.message : String(err)}`);
  });
  if (missing) {
    console.log(`[${i + 1}/${props.length}] ${d.dok_id} Prop. ${ref}: pages not cached (dry run)`);
    uncounted.push(d.dok_id);
    continue;
  }
  const pages: RegisterPage[] = [...search.direct];
  const hitCount = search.total;
  let uncachedBases = 0;
  for (const base of search.bases) {
    const html = await getPage(`bet-${base.replace(':', '-')}.html`, registerUrl(base), stale);
    if (html === null) {
      uncachedBases++;
      continue;
    }
    if (html.includes('Inga träffar')) {
      console.warn(`  warning: register has no page for ${base} (hit of ${ref}), skipped`);
      continue;
    }
    pages.push(parseRegisterPage(html));
  }
  const keys: string[] = [];
  for (const page of pages) {
    for (const e of [page.base, ...page.amendments]) {
      registerEntries.push({ ...e, base_sfs: page.base.sfs });
    }
    for (const law of matchingLaws(page, ref, resolveProp)) {
      const key = sfsKey(law.sfs);
      laws[key] = laws[key] ? mergeLaw(laws[key], law) : law;
      if (!keys.includes(key)) keys.push(key);
    }
  }
  if (keys.length) {
    for (const id of siblings.get(ref) ?? [d.dok_id]) byProp[id] = keys;
  }
  // A dry run cannot tell "no law" from "law on a register page that is not cached".
  if (uncachedBases > 0 && keys.length === 0) uncounted.push(d.dok_id);
  console.log(
    `[${i + 1}/${props.length}] ${d.dok_id} Prop. ${ref}: ${hitCount} hits, ${keys.length} laws` +
      (uncachedBases > 0 ? ` (${uncachedBases} register pages not cached, dry run)` : ''),
  );
}

// Laws the register gives no Förarbeten are added from the committed supplement.
const supplementsFile = resolve(root, 'tools/sfs-supplements.json');
if (existsSync(supplementsFile)) {
  const supplemented = applySfsSupplements(
    { laws, byProp },
    sfsSupplementsSchema.parse(JSON.parse(readFileSync(supplementsFile, 'utf8'))),
    new Map(docs.map((d) => [d.dok_id, d])),
  );
  Object.assign(laws, supplemented.laws);
  Object.assign(byProp, supplemented.byProp);
}

// A repeal-only act has no Ikraft in the register: its date is in its own text ("ska upphöra att
// gälla vid utgången av december 2023"), read from fetch-sfs-text's cache when it is there.
const sfsTextDir = resolve(values['sfs-text']!);
const undatedRepeals: string[] = [];
for (const [key, law] of Object.entries(laws)) {
  if (law.ikraft || !isRepealOnly(law.omfattning)) continue;
  const file = resolve(sfsTextDir, `${key}.txt`);
  const date = existsSync(file) ? repealDateFromText(readFileSync(file, 'utf8')) : null;
  if (date) laws[key] = { ...law, ikraft: date };
  else undatedRepeals.push(`${law.sfs}${existsSync(file) ? ' (no date in text)' : ''}`);
}

// The government sets the start of a law that "träder i kraft den dag som regeringen bestämmer" by a
// separate ikraftträdandeförordning, which the register lists as its own entry on the base act's page
// and never copies into the law's Ikraft (hemsida-29jr). Record it, and take its date when it covers
// the whole law, so no law is shown as having an unset start that the government has in fact set.
{
  const before = Object.values(laws).filter((l) => !l.ikraft).length;
  Object.assign(laws, applyStartOrdinances(laws, startOrdinances(registerEntries)));
  const set = Object.values(laws).filter((l) => l.start_set_by?.length);
  console.log(
    `${set.length} of ${before} laws without Ikraft have an ikraftträdandeförordning ` +
      `(${set.filter((l) => l.ikraft).length} dated from it)` +
      (set.length
        ? ': ' + set.map((l) => `${l.sfs} <- ${l.start_set_by!.join(', ')}`).join('; ')
        : ''),
  );
}

// A law that cites several store propositions is reachable from each of them.
for (const [key, law] of Object.entries(laws)) {
  for (const p of law.props) {
    const group = [...siblings.values()].find((ids) => ids.includes(p));
    if (!group) continue;
    for (const id of group) {
      const list = (byProp[id] ??= []);
      if (!list.includes(key)) list.push(key);
    }
  }
}

const store: SfsStore = sfsStoreSchema.parse({
  version: 1,
  term,
  fetchedAt: new Date().toISOString(),
  laws: Object.fromEntries(Object.entries(laws).sort(([a], [b]) => a.localeCompare(b))),
  byProp: Object.fromEntries(
    Object.entries(byProp)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, v.sort()]),
  ),
});

const uncountedSet = new Set(uncounted);
const covered = props.filter((d) => store.byProp[d.dok_id]).length;
const without = props.filter((d) => !store.byProp[d.dok_id] && !uncountedSet.has(d.dok_id));
console.log(
  `\n${Object.keys(store.laws).length} SFS numbers, ${covered}/${props.length} propositions with a law ` +
    `(${without.length} without` +
    (uncountedSet.size
      ? `, ${uncountedSet.size} not counted: pages not cached in this dry run`
      : '') +
    `), ${fetched} pages fetched` +
    (wouldRefetch.size ? `; --refresh would refetch ${wouldRefetch.size} cached pages` : ''),
);
if (without.length && without.length <= 60) {
  console.log(
    'Without any SFS: ' + without.map((d) => `${d.dok_id} (${d.rm}:${d.beteckning})`).join(', '),
  );
}

if (undatedRepeals.length) {
  console.log(
    `\n${undatedRepeals.length} repeal-only acts without an in-force date (no Ikraft in the register, ` +
      'no law text in --sfs-text; apply-links never shows an undated law): ' +
      undatedRepeals.sort((a, b) => a.localeCompare(b, 'sv', { numeric: true })).join(', '),
  );
}

const neighbours = unsourcedNeighbours(registerEntries, store.laws);
if (neighbours.length) {
  console.log(
    `\n${neighbours.length} amending acts without Förarbeten next to a linked law ` +
      '(read them; add real ones to tools/sfs-supplements.json):',
  );
  for (const { entry, near } of neighbours) {
    console.log(
      `  SFS ${entry.sfs} ${entry.title} (base ${entry.base_sfs}, in force ${entry.ikraft}); near ` +
        near.map((l) => `SFS ${l.sfs} [${l.props.join(' ')}]`).join(', '),
    );
  }
}

// hemsida-deee: a law whose deciding betänkande treats none of the cited propositions (warning only).
{
  const correctionsFile = resolve(root, 'tools/sfs-prop-corrections.json');
  const textDir = resolve(root, 'tools/out/riksdag-text');
  const untreated = lawsWithUntreatedProps(
    store.laws,
    betIdsByDesignation(docs),
    (id) => {
      const f = resolve(textDir, `${id}.xml`);
      return existsSync(f) ? readFileSync(f, 'utf-8') : undefined;
    },
    existsSync(correctionsFile)
      ? sfsPropCorrectionsSchema.parse(JSON.parse(readFileSync(correctionsFile, 'utf-8')))
      : {},
  );
  if (untreated.length) {
    console.log(
      `\n${untreated.length} laws whose betänkande treats none of the cited propositions ` +
        '(check Förarbeten; correct in tools/sfs-prop-corrections.json):',
    );
    for (const line of renderUntreatedProps(untreated)) console.log(line);
  }
}

if (dryRun) {
  console.log('--dry-run: nothing written');
} else if (values.prop || values.limit) {
  console.log('--prop/--limit run: store not written (it would replace the full index)');
} else {
  mkdirSync(dirname(outPath), { recursive: true });
  writeJsonAtomic(outPath, store);
  console.log(`Wrote ${outPath}`);
}
