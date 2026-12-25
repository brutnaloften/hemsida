/**
 * Write the pair files for a second-pass screen of committed `partial` evidence (hemsida-zox;
 * lib/partial-screen.ts). Offline: reads the promise files and checks tools/out/riksdag-text.
 *   node --experimental-strip-types tools/screen-partial-evidence.ts [--term 2022-2026]
 *     [--kinds sou,dir,ds,prop,bet] [--id-prefix tido-] --pairs-out <eval-pairs.json>
 *   node --experimental-strip-types tools/screen-partial-evidence.ts --pairs-out <eval-pairs.json>
 *     --flagged-from <screen run name> --flagged-out <eval-pairs.json>
 * The first form writes every committed `partial` entry of the kinds as an unlabelled eval-pairs
 * file for a `pnpm link-pairs` screen run. The second reads that file back and writes only the pairs
 * the screen run judged `no_match`, for a second judge. Neither form changes a promise file.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { evalFileSchema } from '../src/schema/eval.ts';
import { loadJson, writeJson } from './lib/json.ts';
import { flaggedPairs, partialEvidencePairs } from './lib/partial-screen.ts';
import { promiseSchema, type PromiseRecord } from './lib/schema.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    term: { type: 'string', default: '2022-2026' },
    'id-prefix': { type: 'string', default: '' },
    kinds: { type: 'string', default: 'sou,dir,ds,prop,bet' },
    'text-dir': { type: 'string', default: resolve(root, 'tools/out/riksdag-text') },
    'pairs-out': { type: 'string' },
    'flagged-from': { type: 'string' },
    'flagged-out': { type: 'string' },
  },
});
if (!values['pairs-out']) throw new Error('--pairs-out is required');
const pairsOut = resolve(values['pairs-out']);

if (values['flagged-from']) {
  if (!values['flagged-out']) throw new Error('--flagged-from needs --flagged-out');
  const file = evalFileSchema.parse(loadJson(pairsOut));
  const run = loadJson(
    resolve(root, 'tools/out/link-runs', values['flagged-from'], 'results.json'),
  ) as { results: { pair_id: string; judgement: { label: string } }[] };
  const out = flaggedPairs(file, run.results);
  writeJson(resolve(values['flagged-out']), out);
  console.log(`${out.pairs.length} of ${file.pairs.length} pairs judged no_match`);
} else {
  const dir = resolve(root, 'src/data', values.term!, 'promises');
  const promises: PromiseRecord[] = readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f.startsWith(values['id-prefix']!))
    .sort()
    .map((f) => promiseSchema.parse(JSON.parse(readFileSync(resolve(dir, f), 'utf8'))));
  const textDir = values['text-dir']!;
  const { file, noText } = partialEvidencePairs(
    values.term!,
    promises,
    new Set(values.kinds!.split(',')),
    (id) => existsSync(resolve(textDir, `${id}.xml`)),
  );
  writeJson(pairsOut, file);
  console.log(`wrote ${file.pairs.length} pairs to ${values['pairs-out']}`);
  if (noText.length) console.log(`${noText.length} pairs have no cached text and are left out`);
}
