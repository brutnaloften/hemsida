import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rejectedCandidatesFileSchema, rejectedKey, rejectedKeys } from '@/schema/rejected';

const dataRoot = fileURLToPath(new URL('.', import.meta.url));

/**
 * A pair on a term's rejection list never becomes evidence: `apply-links` drops it on the next run.
 * So committed evidence must not be listed there. Accepting a rejected pair means deleting its row
 * (docs/data-model.md, "Rejected candidates").
 */
describe('committed evidence and rejected-candidates.json', () => {
  const terms = readdirSync(dataRoot).filter((t) =>
    existsSync(`${dataRoot}${t}/rejected-candidates.json`),
  );

  it('has rejection lists to check', () => {
    expect(terms.length).toBeGreaterThan(0);
  });

  it.each(terms)('%s has no evidence entry that is also rejected', (term) => {
    const rejected = rejectedKeys(
      rejectedCandidatesFileSchema.parse(
        JSON.parse(readFileSync(`${dataRoot}${term}/rejected-candidates.json`, 'utf8')),
      ),
    );
    const dir = `${dataRoot}${term}/promises`;
    const conflicts: string[] = [];
    for (const file of existsSync(dir) ? readdirSync(dir) : []) {
      if (!file.endsWith('.json')) continue;
      const promise = JSON.parse(readFileSync(`${dir}/${file}`, 'utf8')) as {
        id: string;
        evidence?: { dok_id?: string }[];
      };
      for (const { dok_id } of promise.evidence ?? []) {
        if (dok_id && rejected.has(rejectedKey(promise.id, dok_id)))
          conflicts.push(rejectedKey(promise.id, dok_id));
      }
    }
    expect(conflicts).toEqual([]);
  });
});
