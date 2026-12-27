import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dataRoot = fileURLToPath(new URL('.', import.meta.url));

/**
 * `checkVerdictEvidence` lets an `other_action` promise be `fulfilled` without a law, through a
 * `bet` or `skr` entry with relevance `full` that is the act promised. The schema cannot tell
 * whether the document really is that act, so each promise using the route is listed here. Add an id
 * only after checking the document against "Other-action promises" in docs/data-model.md.
 */
const ALLOWED = new Set([
  'januari-miljostyrande-start-och-landningsavgifter',
  'tido-ny-energiforskningsproposition',
  'tido-reformerad-malstruktur-integrationspolitiken',
  'tido-nationell-strategi-psykisk-halsa-suicidprevention',
  'val2022-l-sverige-gar-med-i-nato',
  'val2022-s-mediestod-for-lokal-nyhetsformedling',
  'val2022-s-sverige-ska-ga-med-i-nato',
  'val2022-sd-nationell-strategi-for-psykisk-halsa',
  'val2022-sd-stoppa-hoghastighetsjarnvag-mellan-storstaderna',
  'val2026-c-infor-en-nationell-strategi-mot-vald-mot-barn',
]);

interface PromiseFile {
  id: string;
  type?: string;
  verdict?: { value: string };
  evidence?: { kind: string }[];
}

describe('other_action promises fulfilled without a law', () => {
  it('are all on the reviewed list', () => {
    const found: string[] = [];
    for (const term of readdirSync(dataRoot)) {
      const dir = `${dataRoot}${term}/promises`;
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        const p = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as PromiseFile;
        if (p.type !== 'other_action' || p.verdict?.value !== 'fulfilled') continue;
        if (p.evidence?.some((e) => e.kind === 'sfs')) continue;
        found.push(p.id);
      }
    }
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((id) => !ALLOWED.has(id))).toEqual([]);
  });
});
