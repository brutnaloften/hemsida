/** Reading the laws' own texts (tools/out/sfs-text, written by tools/fetch-sfs-text.ts). */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SfsLaw, SfsStore } from './sfs-register.ts';

/** Those of `keys` that have a text file, with the law and its text. */
export function readLawTexts(
  dir: string,
  sfs: Pick<SfsStore, 'laws'>,
  keys: readonly string[],
): Map<string, { law: SfsLaw; text: string }> {
  const out = new Map<string, { law: SfsLaw; text: string }>();
  for (const key of keys) {
    const file = resolve(dir, `${key}.txt`);
    if (existsSync(file)) out.set(key, { law: sfs.laws[key]!, text: readFileSync(file, 'utf8') });
  }
  return out;
}
