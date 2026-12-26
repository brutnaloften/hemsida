/**
 * When a promise was made: the date of its source document (`src/data/sources/<id>.json`). The
 * verdict rule "a change is measured from where things stood when the promise was made"
 * (`docs/data-model.md`, hemsida-k75u) needs it in the SFS judge and reasoning prompts, so a model
 * can tell a law that leaves a tax at the level of the promise's year from a real cut.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const sourceDateSchema = z.looseObject({ id: z.string(), date: z.string().optional() });

/**
 * Source id -> date (YYYY-MM-DD) for every source file under `<root>/src/data/sources`. A missing
 * directory (a scratch `--root` without sources) gives an empty map; a source without a date is left
 * out. A file that is not valid JSON throws.
 */
export function loadSourceDates(root: string): Map<string, string> {
  const dir = resolve(root, 'src/data/sources');
  const out = new Map<string, string>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const s = sourceDateSchema.parse(JSON.parse(readFileSync(resolve(dir, f), 'utf8')));
    if (s.date) out.set(s.id, s.date);
  }
  return out;
}

/** The date the promise was made, from its source; undefined when the source has no known date. */
export function promiseMadeOn(
  promise: { source?: { id?: string | undefined } | undefined },
  dates: ReadonlyMap<string, string>,
): string | undefined {
  const id = promise.source?.id;
  return id ? dates.get(id) : undefined;
}
