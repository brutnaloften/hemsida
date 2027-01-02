/** A minutes PDF to the parser, through `tools/extract-pdf-pages.py` (python3 with pypdf). */
import { extractPdfPages } from '../../pdf-extract.ts';
import { parseMinutes } from './parse.ts';
import type { MinutesProfile } from './profile.ts';
import type { ParseResult } from './types.ts';

export function parseMinutesPdf(
  path: string,
  profile: MinutesProfile,
  python = 'python3',
): ParseResult {
  const pages = extractPdfPages(path, python);
  const layoutPages = profile.voteLists.includes('columns')
    ? extractPdfPages(path, python, { layout: true })
    : profile.voteLists.includes('summed')
      ? extractPdfPages(path, python, { grid: true })
      : undefined;
  return parseMinutes({ pages, layoutPages }, profile);
}
