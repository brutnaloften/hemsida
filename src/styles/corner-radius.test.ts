import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// One corner radius, 4px (docs/design/layout-rules.md): under src/ the only rounding utility is
// the bare `rounded` (and `rounded-none`), and every declared radius is 0 or 4px.

const SRC = fileURLToPath(new URL('..', import.meta.url));
const SCANNED = /\.(astro|css|tsx?|jsx?|mjs|svg|html|mdx?)$/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === join(SRC, 'data') ? [] : sourceFiles(path);
    return SCANNED.test(entry.name) && !entry.name.includes('.test.') ? [path] : [];
  });
}

/** Comments are not class lists. `://` is not a comment. */
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<!:)\/\/.*/g, '');

const ALLOWED = /^(0(px|rem|em|%)?|4px|4)(\s+(0(px|rem|em|%)?|4px|4))*(\s*!important)?$/;

function otherRadii(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];

  // rounded-md, sm:rounded-t-lg, rounded-[4px]; rounded, rounded-none and rounded-t-none are fine.
  for (const [cls] of code.matchAll(/(?<![\w-])rounded-[\w[\]()./%-]+/g)) {
    if (!cls.endsWith('-none')) found.push(cls);
  }

  // CSS, inline styles, style objects and custom properties such as --radius.
  const declarations =
    /(border(?:-[a-z]+){0,2}-radius|border\w*Radius|--radius[\w-]*)["']?\s*[:=](?!=)\s*["'{]?([^;,}\n"']+)/g;
  for (const [, property, value] of code.matchAll(declarations)) {
    if (!ALLOWED.test(value.trim())) found.push(`${property}: ${value.trim()}`);
  }

  // Rounded SVG rectangles.
  for (const [attribute] of code.matchAll(/(?<![\w-])r[xy]=["'{]+(?!0["'}])[^"'}\s]+/g)) {
    found.push(attribute);
  }
  return found;
}

describe('corner radius', () => {
  it.each([
    'class="border rounded-md p-4"',
    'class="sm:rounded-t-lg"',
    'class="rounded-full"',
    'class="rounded-[4px]"',
    'border-radius: 9999px;',
    'border-top-left-radius: 2px;',
    'borderRadius: 10,',
    "style={{ borderRadius: '8px' }}",
    '--radius: 0.5rem;',
    '<rect rx="3" />',
  ])('rejects %s', (source) => {
    expect(otherRadii(source)).not.toEqual([]);
  });

  it.each([
    'class="rounded border"',
    'class="rounded-none sm:rounded-t-none"',
    'border-radius: 0;',
    'border-radius: 4px;',
    "style={{ borderRadius: '4px' }}",
    'borderRadius: 4,',
    '--radius-lg: 4px;',
  ])('accepts %s', (source) => {
    expect(otherRadii(source)).toEqual([]);
  });

  it('has no other radius under src/', () => {
    const violations = sourceFiles(SRC).flatMap((path) =>
      otherRadii(readFileSync(path, 'utf8')).map((v) => `${relative(SRC, path)}: ${v}`),
    );
    expect(violations).toEqual([]);
  });
});
