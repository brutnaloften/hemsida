/**
 * Write one decision file per prime minister vote and declaration of no confidence to
 * src/data/<term>/decisions/<id>.json (docs/data-model.md, "Chamber votes").
 *   node --experimental-strip-types tools/ingest-chamber-votes.ts [--term T[,T]] [--offline]
 *     [--dry-run] [--root <dir>] [--out-dir <tools/out>]
 * data.riksdagen.se only, at most one request a second, cached in <out-dir>/chamber-votes. No model.
 * The list of votes of the latest riksmöte and a day's list of protocols are read again each run
 * (not with --offline); everything else is final once fetched. Never deletes a file.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { format } from 'oxfmt';
import {
  CHAMBER_BETECKNING,
  chamberDecisionFile,
  chamberVoteDate,
  type MemberRow,
} from './lib/chamber-votes.ts';
import { writeFileAtomic } from './lib/json.ts';

const DEFAULT_TERMS = '2022-2026,2026-2030';
const BASE = 'https://data.riksdagen.se';

const { values } = parseArgs({
  options: {
    term: { type: 'string', default: DEFAULT_TERMS },
    offline: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    root: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '..') },
    'out-dir': { type: 'string' },
  },
});
const root = resolve(values.root!);
const cache = resolve(values['out-dir'] ?? resolve(root, 'tools/out'), 'chamber-votes');

let last = 0;
/** The body of `url`, from `cache/<name>` unless `fresh`. Undefined when offline and not cached. */
async function get(name: string, url: string, fresh = false): Promise<string | undefined> {
  const file = resolve(cache, name);
  if (existsSync(file) && (!fresh || values.offline)) return readFileSync(file, 'utf8');
  if (values.offline) return undefined;
  const wait = last + 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const res = await fetch(url, {
    headers: { 'User-Agent': 'brutna-loften-tools (https://github.com/brutnaloften)' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const body = (await res.text()).replace(/^\uFEFF/, '');
  mkdirSync(cache, { recursive: true });
  writeFileAtomic(file, body);
  return body;
}

const list = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

const today = new Date().toISOString().slice(0, 10);
const riksmoten = values.term!.split(',').flatMap((term) => {
  const start = Number(term.trim().slice(0, 4));
  if (!/^\d{4}-\d{4}$/.test(term.trim())) throw new Error(`--term: "${term}" is not YYYY-YYYY`);
  return [0, 1, 2, 3]
    .map((i) => start + i)
    .filter((year) => `${year}-09-01` <= today)
    .map((year) => `${year}/${String((year + 1) % 100).padStart(2, '0')}`);
});
const latest = [...riksmoten].sort().at(-1);

let written = 0;
let unchanged = 0;
const skipped: string[] = [];
// One vote that fails does not stop the ones after it; the run still fails.
const errors: string[] = [];
for (const rm of riksmoten) {
  const slug = rm.replace('/', '-');
  const grouped = await get(
    `list-${slug}.json`,
    `${BASE}/voteringlista/?rm=${encodeURIComponent(rm)}&gruppering=bet&sz=10000&utformat=json`,
    rm === latest,
  );
  if (grouped === undefined) {
    skipped.push(`${rm}: no cached list`);
    continue;
  }
  const rows = list<{ bet: string }>(JSON.parse(grouped).voteringlista.votering);
  if (rows.length >= 10_000) throw new Error(`${rm}: the list of votes is cut off`);
  const votes = [...new Set(rows.map((r) => r.bet))].filter((b) => CHAMBER_BETECKNING.test(b));
  for (const bet of votes) {
    try {
      const date = chamberVoteDate(rm, bet)!;
      const days = await get(
        `protocols-${date}.json`,
        `${BASE}/dokumentlista/?doktyp=prot&from=${date}&tom=${date}&utformat=json`,
        rm === latest,
      );
      const members = await get(
        `votes-${slug}-${bet}.json`,
        `${BASE}/voteringlista/?rm=${encodeURIComponent(rm)}&bet=${bet}&sz=500&utformat=json`,
      );
      if (days === undefined || members === undefined) {
        skipped.push(`${rm} ${bet}: not cached`);
        continue;
      }
      const memberRows = list<MemberRow>(JSON.parse(members).voteringlista.votering);
      let decision;
      for (const p of list<{ dok_id: string; beteckning: string; rm: string }>(
        JSON.parse(days).dokumentlista.dokument,
      )) {
        if (p.rm !== rm) continue;
        const html = await get(`${p.dok_id}.html`, `${BASE}/dokument/${p.dok_id}.html`);
        if (html === undefined) continue;
        decision = chamberDecisionFile({
          rm,
          beteckning: bet,
          rows: memberRows,
          protocol: { dok_id: p.dok_id, number: p.beteckning, html },
        });
        if (decision) break;
      }
      if (!decision) {
        // A Speaker election or a procedural vote, or a protocol not yet published.
        skipped.push(`${rm} ${bet}: no prime minister or no-confidence vote in the protocol`);
        continue;
      }
      const file = resolve(root, 'src/data', decision.term, 'decisions', `${decision.id}.json`);
      const out = await format(`${decision.id}.json`, `${JSON.stringify(decision, null, 2)}\n`);
      if (out.errors.length > 0)
        throw new Error(`${decision.id}: oxfmt: ${out.errors[0]!.message}`);
      const { code } = out;
      if (existsSync(file) && readFileSync(file, 'utf8') === code) {
        unchanged++;
        continue;
      }
      written++;
      console.log(
        `${values['dry-run'] ? 'would write' : 'wrote'} ${decision.id}: ${decision.title}`,
      );
      if (!values['dry-run']) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileAtomic(file, code);
      }
    } catch (err) {
      errors.push(`${rm} ${bet}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
console.log(`chamber votes: ${written} written, ${unchanged} unchanged, ${skipped.length} skipped`);
for (const s of skipped) console.log(`  ${s}`);
for (const e of errors) console.error(`  failed ${e}`);
if (errors.length > 0) process.exit(1);
