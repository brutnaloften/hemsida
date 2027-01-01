import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { extractPdfPages } from '../../pdf-extract.ts';

const hasPypdf = (() => {
  try {
    execFileSync('python3', ['-I', '-c', 'import pypdf'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** A one-page PDF with each text at its x coordinate. */
function pdf(rows: [x: number, y: number, text: string][]): Buffer {
  const content = rows.map(([x, y, t]) => `BT /F1 10 Tf ${x} ${y} Td (${t}) Tj ET`).join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

// CI installs tools/requirements-pdf.txt; a machine without pypdf skips this.
describe.skipIf(!hasPypdf && !process.env.CI)('layout mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'minutes-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps the column of a mark', () => {
    const path = join(dir, 'vote.pdf');
    writeFileSync(
      path,
      pdf([
        [50, 700, 'Ledamot'],
        [300, 700, 'Ja'],
        [400, 700, 'Nej'],
        [50, 680, 'A (S)'],
        [400, 680, 'X'],
      ]),
    );
    const [page] = extractPdfPages(path, 'python3', { layout: true });
    const [header, row] = page!.split('\n').filter((l) => l.trim());
    expect(Math.abs(row!.indexOf('X') - header!.indexOf('Nej'))).toBeLessThan(
      Math.abs(row!.indexOf('X') - header!.indexOf('Ja')),
    );
  });
});
