/**
 * Text for an evidence document that data.riksdagen.se has no text for (bead hemsida-7q1s): an SOU
 * or a Ds that is only published as a PDF on regeringen.se, for instance SOU 2026:35 (HEB335).
 *
 * `pdfPagesToParagraphs` turns pypdf's raw per-page text (tools/extract-pdf-pages.py, lines kept)
 * into the same paragraphs `parseRiksdagText` gives for an open-data document: running page headers,
 * table-of-contents pages and footnotes dropped, wrapped lines joined, and the top-level chapters of
 * the table of contents marked as headings, so that `annotateParagraphs` sets each paragraph's
 * section and `impactPassages` finds the "Konsekvenser" chapter. `paragraphsToHtml` writes them as
 * plain `<h2>`/`<p>` HTML, which `parseRiksdagText` reads back unchanged; a hand-made file in that
 * shape works too. Pure; the CLI is tools/import-document-text.ts.
 */
import type { RawParagraph } from './riksdag-text.ts';

/** A ToC row: "14 Konsekvenser ........ 245", "Sammanfattning ...... 11", "2.1 Uppdraget .... 39". */
const TOC_ROW = /^(?:(\d{1,2}(?:\.\d+)*)\s+)?(.+?)\s*(?:\.\s*){3,}\s*(\d{1,4})$/u;
/** A page that is mostly ToC rows. */
const TOC_ROWS_PER_PAGE = 3;
/** A running header line: "SOU 2026:35 Konsekvenser", "Konsekvenser SOU 2026:35", "Ds 2025:4". */
const RUNNING_HEADER = /(?:^|\s)(?:SOU|Ds|Prop\.|Skr\.)\s\d{4}(?:\/\d{2})?:\d+(?:\s|$)/u;
const SENTENCE_END = /[.:!?;]["”)]?$/u;
const STARTS_NEW = /^(?:[\p{Lu}\d–•"”(]|\d+ §)/u;
/** A numbered subheading ("14.2 Ekonomiska konsekvenser", "14.2.1 Inledning"). */
const NUMBERED_SUBHEADING = /^\d{1,2}(?:\.\d+)+\s+\p{Lu}/u;

export interface PdfTocEntry {
  number: string | null;
  title: string;
  /** The printed page number the row gives. */
  page: number;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function pageLines(page: string): string[] {
  return page.split('\n').map((l) => l.replace(/\s+$/u, '').replace(/^\s+/u, ''));
}

function isTocPage(lines: readonly string[]): boolean {
  return lines.filter((l) => TOC_ROW.test(l)).length >= TOC_ROWS_PER_PAGE;
}

/** The top-level rows of the table of contents (numbered chapters and unnumbered parts). */
export function pdfToc(pages: readonly string[]): PdfTocEntry[] {
  const out: PdfTocEntry[] = [];
  for (const page of pages) {
    const lines = pageLines(page).filter((l) => l !== '');
    if (!isTocPage(lines)) continue;
    let carry = '';
    for (const line of lines) {
      // A row that stands on its own drops a carried line ("Innehåll", a "Bilaga" header); a
      // wrapped row's second line starts in lower case.
      const alone = TOC_ROW.test(line) && /^[\p{Lu}\d]/u.test(line);
      const joined = carry && !alone ? `${carry} ${line}` : line;
      const m = TOC_ROW.exec(joined);
      if (!m) {
        // A wrapped row ("1.1 Förslag till lag om åldersgräns för tillgång" + "till vissa ... 37").
        carry = /^\d+$/.test(line) ? '' : joined;
        continue;
      }
      carry = '';
      const [, number, title, pg] = m;
      if (number?.includes('.')) continue;
      out.push({ number: number ?? null, title: title!.trim(), page: Number(pg) });
    }
  }
  return out;
}

/** pdf page index (1-based) minus printed page number, from the page numbers at the page tops. */
function pageOffset(pages: readonly string[][]): number {
  const counts = new Map<number, number>();
  pages.forEach((lines, i) => {
    const n = lines
      .slice(0, 3)
      .map((l) => /^\d{1,4}$/.exec(l))
      .find(Boolean);
    if (n) {
      const off = i + 1 - Number(n[0]);
      counts.set(off, (counts.get(off) ?? 0) + 1);
    }
  });
  let best = 0;
  let bestCount = 0;
  for (const [off, c] of counts) {
    if (c > bestCount) [best, bestCount] = [off, c];
  }
  return best;
}

/** The page's body lines: without the running header, the page number and the footnotes. */
function bodyLines(raw: string): string[] {
  const lines = pageLines(raw);
  // Header: everything up to and including a page-number line among the first lines.
  let start = 0;
  for (let i = 0; i < Math.min(4, lines.length); i++) {
    const l = lines[i]!;
    if (/^\d{1,4}$/.test(l)) {
      start = i + 1;
      break;
    }
    if (l !== '' && !RUNNING_HEADER.test(l)) break;
  }
  let body = lines.slice(start);
  // Footnotes: after the last blank line, a block of lines that starts with "N Text".
  for (let i = body.length - 1; i >= 0; i--) {
    if (body[i] !== '') continue;
    const next = body.slice(i + 1).find((l) => l !== '');
    if (next !== undefined && /^\d{1,3}\s+\S/u.test(next) && !/^\d+\s+§/u.test(next)) {
      body = body.slice(0, i);
    }
    break;
  }
  return body;
}

interface Line {
  text: string;
  page: number;
  /** A blank line came before it. */
  afterBlank: boolean;
}

/**
 * pypdf's raw per-page text to paragraphs. Page N of the PDF is `pages[N-1]`. The top-level
 * chapters of the table of contents become headings (`heading: true`, text "14 Konsekvenser"); a
 * chapter whose heading line is not found on its page gets a heading at the start of that page.
 */
export function pdfPagesToParagraphs(pages: readonly string[]): RawParagraph[] {
  const allLines = pages.map(pageLines);
  const toc = pdfToc(pages);
  const offset = pageOffset(allLines);
  const lines: Line[] = [];
  pages.forEach((raw, i) => {
    if (isTocPage(allLines[i]!.filter((l) => l !== ''))) return;
    // A page break is no paragraph break: the sentence rule decides.
    let blank = false;
    for (const text of bodyLines(raw)) {
      if (text === '') {
        blank = true;
        continue;
      }
      lines.push({ text, page: i + 1, afterBlank: blank });
      blank = false;
    }
  });

  // Chapter headings: the line on the chapter's page that starts the ToC title, with the lines
  // it wraps onto.
  const headingAt = new Map<number, { text: string; consumed: number }>();
  const inserts: { at: number; text: string; page: number }[] = [];
  let from = 0;
  for (const e of toc) {
    const page = e.page + offset;
    const label = e.number ? `${e.number} ${e.title}` : e.title;
    const want = norm(label);
    let found = -1;
    let consumed = 0;
    let first = -1;
    for (let i = from; i < lines.length; i++) {
      const l = lines[i]!;
      if (l.page < page) continue;
      if (l.page > page + 1) break;
      if (first < 0) first = i;
      let acc = norm(l.text);
      if (acc === '' || !want.startsWith(acc)) continue;
      let n = 1;
      while (acc.length < want.length && i + n < lines.length) {
        const next = norm(`${acc} ${lines[i + n]!.text}`);
        if (!want.startsWith(next)) break;
        acc = next;
        n++;
      }
      // A short prefix ("1") is no match; the line must carry the title's first word at least.
      if (acc.length >= Math.min(want.length, 8)) {
        found = i;
        consumed = n;
        break;
      }
    }
    if (found >= 0) {
      headingAt.set(found, { text: label, consumed });
      from = found + consumed;
    } else if (first >= 0) {
      inserts.push({ at: first, text: label, page });
      from = first;
    }
  }

  const widths = lines.map((l) => l.text.length).sort((a, b) => a - b);
  const typical = widths[Math.floor(widths.length * 0.75)] ?? 70;
  const out: RawParagraph[] = [];
  let buf = '';
  let bufPage = 1;
  const flush = () => {
    const text = buf.replace(/\s+/g, ' ').trim();
    if (text) out.push({ text, heading: false, page: bufPage });
    buf = '';
  };
  const append = (text: string, page: number) => {
    if (buf === '') {
      buf = text;
      bufPage = page;
    } else if (
      /\p{L}-$/u.test(buf) &&
      /^\p{Ll}/u.test(text) &&
      !/^(?:och|eller|samt)\b/u.test(text)
    ) {
      // A word hyphenated across lines ("grund-" + "läggande"); "Post- och" keeps its hyphen.
      buf = buf.slice(0, -1) + text;
    } else {
      buf = `${buf} ${text}`;
    }
  };
  const insertsAt = new Map<number, { text: string; page: number }[]>();
  for (const ins of inserts) insertsAt.set(ins.at, [...(insertsAt.get(ins.at) ?? []), ins]);

  for (let i = 0; i < lines.length; i++) {
    for (const ins of insertsAt.get(i) ?? []) {
      flush();
      out.push({ text: ins.text, heading: true, page: ins.page });
    }
    const h = headingAt.get(i);
    if (h) {
      flush();
      out.push({ text: h.text, heading: true, page: lines[i]!.page });
      i += h.consumed - 1;
      continue;
    }
    const l = lines[i]!;
    const prev = buf;
    const next = lines[i + 1];
    const subheading =
      NUMBERED_SUBHEADING.test(l.text) ||
      (l.text.length < typical * 0.8 &&
        l.text.length <= 90 &&
        !SENTENCE_END.test(l.text) &&
        !/[,-]$/u.test(l.text) &&
        /^\p{Lu}/u.test(l.text) &&
        (prev === '' || SENTENCE_END.test(prev)) &&
        next !== undefined &&
        /^[\p{Lu}\d]/u.test(next.text));
    if (subheading) {
      // A subheading is its own short paragraph; only chapters set the section.
      flush();
      append(l.text, l.page);
      flush();
      continue;
    }
    if (l.afterBlank || (SENTENCE_END.test(prev) && STARTS_NEW.test(l.text))) flush();
    append(l.text, l.page);
  }
  flush();
  return out;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Paragraphs as `<h2>`/`<p>` HTML, the shape `parseRiksdagText` reads back unchanged. */
export function paragraphsToHtml(paras: readonly RawParagraph[]): string {
  return [
    '<!DOCTYPE html>',
    // No <title>: parseRiksdagText would read its text as a paragraph. Not a bare `<html>` either,
    // which it would take for an open-data `.text` response and decode once more.
    '<html lang="sv"><head><meta charset="utf-8"></head><body>',
    ...paras.map((p) =>
      p.heading ? `<h2>${escapeHtml(p.text)}</h2>` : `<p>${escapeHtml(p.text)}</p>`,
    ),
    '</body></html>',
    '',
  ].join('\n');
}
