/**
 * Extract per-page text from a manifesto PDF without poppler:
 *   node --experimental-strip-types tools/extract-pdf-text.ts <file.pdf> <source-id> [--python path]
 * Writes tools/out/<source-id>.txt (form-feed separated pages, normalised). Needs python3 with
 * pypdf (docs/manifesto-extraction.md, "Extracting the page text").
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPdfExtractScript } from './lib/pdf-extract.ts';
import { joinPages } from './lib/pdf-text.ts';

const args = process.argv.slice(2);
const pyIdx = args.indexOf('--python');
const python = pyIdx >= 0 ? args.splice(pyIdx, 2)[1] : 'python3';
const [pdf, sourceId] = args;
if (!pdf || !sourceId || !python) {
  console.error('usage: extract-pdf-text.ts <file.pdf> <source-id> [--python path]');
  process.exit(1);
}
// The id names the output file, so it must not be able to leave tools/out.
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(sourceId)) {
  console.error(`invalid source id "${sourceId}": expected a lowercase slug`);
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
// Only the subprocess call is wrapped, exactly as before this was split out of
// tools/lib/pdf-extract.ts: a failed subprocess gets the friendly message below, while malformed
// JSON from a successful run (a bug, not an environment problem) still surfaces as its own
// uncaught error with a stack trace, same as before the shared-function refactor.
let json: string;
try {
  json = runPdfExtractScript(pdf, python);
} catch (e) {
  console.error(
    `python extraction failed (is pypdf installed for ${python}? see docs/manifesto-extraction.md):\n${e instanceof Error ? e.message : e}`,
  );
  process.exit(1);
}
const pages = JSON.parse(json) as string[];
const outPath = resolve(here, 'out', `${sourceId}.txt`);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, joinPages(pages));
const empty = pages.filter((p) => p.trim() === '').length;
console.log(
  `${outPath}: ${pages.length} pages${empty ? `, ${empty} with no text (scanned?)` : ''}`,
);
