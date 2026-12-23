import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dataRoot = fileURLToPath(new URL('.', import.meta.url));

/** Promise URLs (/lofte/<id>) are not scoped by term, so ids must be unique across all terms. */
describe('promise ids', () => {
  it('are unique across all term directories', () => {
    const seen = new Map<string, string>();
    const duplicates: string[] = [];
    for (const term of readdirSync(dataRoot)) {
      const dir = `${dataRoot}${term}/promises`;
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        const { id } = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as { id: string };
        const other = seen.get(id);
        if (other) duplicates.push(`${id}: ${other} and ${term}/${f}`);
        seen.set(id, `${term}/${f}`);
      }
    }
    expect(seen.size).toBeGreaterThan(0);
    expect(duplicates).toEqual([]);
  });
});
