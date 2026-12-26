/**
 * Text for an evidence document that data.riksdagen.se has no text for (bead hemsida-7q1s), so
 * that tools/write-analysis.ts can read it:
 *
 *   node --experimental-strip-types tools/import-document-text.ts <file.pdf | url> <dok_id>
 *     [--python path] [--out-dir tools/out/document-text]
 *
 * Takes the PDF (a local file, a URL to the PDF, or the URL of a page that links to it, such as an
 * SOU's page on regeringen.se: its first PDF link is used), extracts the page text with pypdf
 * (tools/extract-pdf-pages.py; needs python3 with pypdf, docs/manifesto-extraction.md) and writes
 * `<out-dir>/<dok_id>.html` as `<h2>`/`<p>` paragraphs (tools/lib/document-text.ts). The output
 * dir is gitignored; write-analysis reads it with `--doc-text-dir` when the open data has no text.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { paragraphsToHtml, pdfPagesToParagraphs } from './lib/document-text.ts';
import { extractPdfPages } from './lib/pdf-extract.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    python: { type: 'string', default: 'python3' },
    'out-dir': { type: 'string', default: 'tools/out/document-text' },
  },
});
const [input, dokId] = positionals;
if (!input || !dokId) {
  console.error(
    'usage: import-document-text.ts <file.pdf | url> <dok_id> [--python path] [--out-dir dir]',
  );
  process.exit(1);
}
// The id names the output file, so it must not be able to leave the output dir.
if (!/^[A-Za-z0-9_-]+$/.test(dokId)) {
  console.error(`invalid dok_id "${dokId}"`);
  process.exit(1);
}

const UA = 'brutna-loften-tools (https://github.com/brutnaloften)';

/** The PDF bytes behind a URL: the URL itself, or the first PDF a page links to. */
async function downloadPdf(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const type = res.headers.get('content-type') ?? '';
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (type.includes('pdf') || new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-') return bytes;
  const html = new TextDecoder().decode(bytes);
  const href = /href="([^"]+\.pdf)"/i.exec(html)?.[1];
  if (!href) throw new Error(`${url} is not a PDF and links to none`);
  const pdfUrl = new URL(href.replace(/&amp;/g, '&'), url).toString();
  console.log(`using ${pdfUrl}`);
  return downloadPdf(pdfUrl);
}

let pdfPath = input;
let tmp: string | undefined;
if (/^https?:\/\//.test(input)) {
  tmp = mkdtempSync(join(tmpdir(), 'import-document-text-'));
  pdfPath = join(tmp, 'document.pdf');
  writeFileSync(pdfPath, await downloadPdf(input));
}
let pages: string[];
try {
  pages = extractPdfPages(pdfPath, values.python);
} catch (e) {
  console.error(
    `python extraction failed (is pypdf installed for ${values.python}? see docs/manifesto-extraction.md):\n${e instanceof Error ? e.message : e}`,
  );
  process.exit(1);
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}
const paras = pdfPagesToParagraphs(pages);
const headings = paras.filter((p) => p.heading).length;
const chars = paras.reduce((n, p) => n + p.text.length, 0);
if (chars === 0) {
  console.error(`${input}: no text in the PDF (scanned?); nothing written`);
  process.exit(1);
}
const out = resolve(root, values['out-dir']!, `${dokId}.html`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, paragraphsToHtml(paras));
console.log(
  `${out}: ${pages.length} pages, ${paras.length} paragraphs, ${headings} chapter headings, ${chars} characters`,
);
if (headings === 0) {
  console.warn(
    'no chapter headings found (no table of contents?): the impact assessment cannot be told apart, so "Kostnad och effekter" will be empty',
  );
}
