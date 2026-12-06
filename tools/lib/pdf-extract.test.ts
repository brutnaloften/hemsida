import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { EXTRACT_PDF_PAGES_SCRIPT, extractPdfPages } from './pdf-extract.ts';
import { joinPages } from './pdf-text.ts';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

describe('extractPdfPages', () => {
  it('runs python on extract-pdf-pages.py and parses its JSON array of page strings', () => {
    vi.mocked(execFileSync).mockReturnValue(JSON.stringify(['Sida ett', 'Sida två']));
    const pages = extractPdfPages('/tmp/some.pdf', 'python3');
    expect(pages).toEqual(['Sida ett', 'Sida två']);
    expect(execFileSync).toHaveBeenCalledWith(
      'python3',
      ['-I', EXTRACT_PDF_PAGES_SCRIPT, expect.stringContaining('some.pdf')],
      expect.objectContaining({ encoding: 'utf8' }),
    );
  });

  it('defaults to the python3 binary', () => {
    vi.mocked(execFileSync).mockReturnValue('[]');
    extractPdfPages('/tmp/some.pdf');
    expect(execFileSync).toHaveBeenCalledWith('python3', expect.anything(), expect.anything());
  });

  it('propagates the subprocess error (extract-pdf-text.ts reports it, unchanged by the refactor)', () => {
    vi.mocked(execFileSync).mockImplementation(() => {
      throw new Error('pypdf not installed');
    });
    expect(() => extractPdfPages('/tmp/some.pdf')).toThrow('pypdf not installed');
  });

  it('feeds straight into joinPages exactly like the pre-refactor inline CLI code did', () => {
    vi.mocked(execFileSync).mockReturnValue(JSON.stringify(['a\nb', '', 'c']));
    const pages = extractPdfPages('/tmp/some.pdf');
    expect(joinPages(pages)).toBe('a b\f\fc\f');
  });
});
