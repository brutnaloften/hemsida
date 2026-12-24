/**
 * Screen committed `bet` evidence (relevance full/partial) for betänkanden where the chamber did not
 * follow the committee's proposal (hemsida-x1oh; lib/chamber-overrides.ts). Offline: reads the
 * promise files and the cached dokumentstatus XML in tools/out/riksdag-text, no network, no model.
 *   node --experimental-strip-types tools/audit-chamber-overrides.ts [--term 2022-2026] [--id-prefix val2018-]
 *     [--out <report.json>] [--pairs-out <eval-pairs.json>]
 * `--pairs-out` writes the hits as an unlabelled eval-pairs file for a `pnpm link-pairs` re-judgement
 * run (a config with `"pairs": { "kind": "eval-pairs", "pairs_file": ... }`), whose judge now sees
 * what the chamber decided under each point.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { pairsForRejudging, screenChamberOverrides } from './lib/chamber-overrides.ts';
import { writeJson } from './lib/json.ts';
import { promiseSchema, type PromiseRecord } from './lib/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    'id-prefix': { type: 'string', default: '' },
    'text-dir': { type: 'string', default: resolve(root, 'tools/out/riksdag-text') },
    out: { type: 'string' },
    'pairs-out': { type: 'string' },
  },
});

const dir = resolve(root, 'src/data', values.term!, 'promises');
const promises: PromiseRecord[] = readdirSync(dir)
  .filter((f) => f.endsWith('.json') && f.startsWith(values['id-prefix']!))
  .sort()
  .map((f) => promiseSchema.parse(JSON.parse(readFileSync(resolve(dir, f), 'utf8'))));
const textDir = values['text-dir']!;
const { hits, missing } = screenChamberOverrides(promises, (id) => {
  const path = resolve(textDir, `${id}.xml`);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
});

for (const h of hits) {
  const points = h.chamber.overrides.map((o) => `${o.punkt}:${o.winner}`).join(', ') || '-';
  console.log(
    `${h.promise_id}\t${h.designation}\t${h.relevance}\t${h.verdict}\tpoints ${points}${h.vote_point ? `\tvote_point ${h.vote_point}` : ''}`,
  );
}
console.log(
  `\n${hits.length} bet evidence entries on ${new Set(hits.map((h) => h.dok_id)).size} betänkanden where the chamber departed from the committee (${hits.filter((h) => h.relevance === 'full').length} full); ${missing.length} cited bets have no cached text.`,
);
if (missing.length) console.log(`no cached text: ${missing.join(', ')}`);
if (values.out) writeJson(resolve(values.out), { term: values.term, hits, missing });
if (values['pairs-out']) {
  const byId = new Map(promises.map((p) => [p.id, p]));
  writeJson(resolve(values['pairs-out']), pairsForRejudging(values.term!, hits, byId));
  console.log(`wrote ${hits.length} pairs to ${values['pairs-out']}`);
}
