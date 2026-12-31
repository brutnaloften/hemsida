/** Full text of a government agreement: tools/out/<id>.txt, or extracted from the source's PDF. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runPdfExtractScript } from '../pdf-extract.ts';
import { joinPages } from '../pdf-text.ts';
import type { Source } from '../schema.ts';

export async function documentText(
  source: Source,
  dir: string,
  opts: { fetch: boolean; log?: (line: string) => void },
): Promise<string | undefined> {
  const path = resolve(dir, `${source.id}.txt`);
  if (existsSync(path)) return readFileSync(path, 'utf8');
  if (!opts.fetch) return undefined;
  mkdirSync(dir, { recursive: true });
  const pdf = resolve(dir, `${source.id}.pdf`);
  for (const url of [source.url, source.archive]) {
    try {
      const res = await fetch(url);
      const body = res.ok ? Buffer.from(await res.arrayBuffer()) : undefined;
      if (body?.subarray(0, 5).toString('latin1') !== '%PDF-') {
        opts.log?.(`${source.id}: no PDF at ${url} (${res.status})`);
        continue;
      }
      writeFileSync(pdf, body);
      const text = joinPages(JSON.parse(runPdfExtractScript(pdf)) as string[]);
      writeFileSync(path, text);
      return text;
    } catch (err) {
      opts.log?.(`${source.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return undefined;
}
