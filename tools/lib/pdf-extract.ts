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
 * Extracts raw per-page text from a PDF file. Throws (with the subprocess's stderr in the
 * error message) if python3/pypdf is missing or the PDF cannot be read.
 */
export function extractPdfPages(pdfPath: string, python = 'python3'): string[] {
  const json = execFileSync(python, ['-I', EXTRACT_PDF_PAGES_SCRIPT, resolve(pdfPath)], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return JSON.parse(json) as string[];
}
