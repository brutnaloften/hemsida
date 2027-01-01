/**
 * The agenda item of a chamber protocol that a chamber vote was held under, for the tools that write
 * about the vote. The protocol comes from the ingest's cache, else from data.riksdagen.se.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chamberSections, protocolParagraphs } from './chamber-votes.ts';
import { writeFileAtomic } from './json.ts';

/** Undefined when the protocol is not cached and `offline`, or holds no such vote. */
export async function chamberProtocolParagraphs(
  dokId: string,
  { root, offline = false }: { root: string; offline?: boolean },
): Promise<string[] | undefined> {
  const dir = resolve(root, 'tools/out/chamber-votes');
  const file = resolve(dir, `${dokId}.html`);
  let html: string;
  if (existsSync(file)) html = readFileSync(file, 'utf8');
  else if (offline) return undefined;
  else {
    const res = await fetch(`https://data.riksdagen.se/dokument/${dokId}.html`, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`${dokId}: HTTP ${res.status}`);
    html = await res.text();
    mkdirSync(dir, { recursive: true });
    writeFileAtomic(file, html);
  }
  const sections = chamberSections(protocolParagraphs(html));
  return sections.length > 0 ? sections.flatMap((s) => s.paragraphs) : undefined;
}
