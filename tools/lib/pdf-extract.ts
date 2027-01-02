/**
 * Runs `tools/extract-pdf-pages.py` (pypdf, no poppler) on a PDF file and returns its raw
 * per-page text, before normalisation (`./pdf-text.ts`'s `normalizePageText`/`joinPages` apply
 * next). Needs python3 with pypdf (docs/manifesto-extraction.md, "Extracting the page text").
 *
 * Split out of `tools/extract-pdf-text.ts` (the CLI) so the same extraction step can be reused
 * by other callers (e.g. the user-submission source resolver, tools/lib/submission/sources.ts)
 * without shelling out to the CLI itself. I/O-bearing, unlike the pure `./pdf-text.ts`.
 */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
/** `tools/extract-pdf-pages.py`, resolved relative to this file so callers outside `tools/` work too. */
export const EXTRACT_PDF_PAGES_SCRIPT = resolve(here, '../extract-pdf-pages.py');

/**
 * Runs the python subprocess and returns its raw stdout (a JSON array of page strings),
 * unparsed. Split out from `extractPdfPages` so a caller that needs the original CLI's exact
 * error-handling shape (`tools/extract-pdf-text.ts`: only a FAILED subprocess gets the friendly
 * "python extraction failed" message; malformed JSON from an exit-0 subprocess is a bug and
 * surfaces as its own uncaught error, same as before this function existed) can wrap only this
 * call in its own try/catch and parse separately. Throws (with the subprocess's stderr in the
 * error message) if python3/pypdf is missing or the PDF cannot be read.
 */
export function runPdfExtractScript(
  pdfPath: string,
  python = 'python3',
  { layout = false, grid = false }: { layout?: boolean; grid?: boolean } = {},
): string {
  const mode = grid ? ['--grid'] : layout ? ['--layout'] : [];
  const args = ['-I', EXTRACT_PDF_PAGES_SCRIPT, resolve(pdfPath), ...mode];
  return execFileSync(python, args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    // It reads fetched files, and needs no model credential.
    env: { ...process.env, ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined },
  });
}

/**
 * Extracts raw per-page text from a PDF file. Throws if python3/pypdf is missing, the PDF
 * cannot be read, or the subprocess's stdout is not valid JSON.
 */
export function extractPdfPages(
  pdfPath: string,
  python = 'python3',
  options: { layout?: boolean; grid?: boolean } = {},
): string[] {
  return JSON.parse(runPdfExtractScript(pdfPath, python, options)) as string[];
}
