/**
 * Writes `src/generated/catalog.json`: every promise id under `src/data/<term>/promises/` and
 * every source id under `src/data/sources/`. The Worker refuses evidence for a promise that is not
 * in it and a new promise whose source is not, so those avoidable rejections never become public
 * issues (docs/design/submission-flow.md, section 4.3, "Validation"). The pipeline still checks
 * both itself (which sources are open for new promises depends on the current term, and only the
 * pipeline decides that).
 *
 * Run by `pnpm typecheck`, `pnpm build` (wrangler's build command) and the deploy workflow, so
 * the deployed list is as fresh as the commit it was deployed from. The output is gitignored.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const dataDir = resolve(root, 'src/data');

function ids(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const parsed = JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as { id?: unknown };
      if (typeof parsed.id !== 'string') throw new Error(`${dir}/${f} has no string id`);
      return parsed.id;
    });
}

const terms = readdirSync(dataDir, { withFileTypes: true })
  .filter((e) => e.isDirectory() && /^\d{4}-\d{4}$/.test(e.name))
  .map((e) => e.name);
const promiseIds = [
  ...new Set(
    terms.flatMap((t) => {
      try {
        return ids(resolve(dataDir, t, 'promises'));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }
    }),
  ),
].sort();
const sourceIds = ids(resolve(dataDir, 'sources')).sort();

const outDir = resolve(import.meta.dirname, '../src/generated');
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'catalog.json'), `${JSON.stringify({ promiseIds, sourceIds })}\n`);
console.log(`catalog: ${promiseIds.length} promises, ${sourceIds.length} sources`);
