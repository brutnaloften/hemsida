import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Square corners everywhere (docs/design/frontend-overhaul.md): no rounded-* utility and no
// non-zero border radius anywhere under src/.

const SRC = fileURLToPath(new URL('..', import.meta.url));
const SCANNED = /\.(astro|css|tsx?|jsx?|mjs|svg|html|mdx?)$/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === join(SRC, 'data') ? [] : sourceFiles(path);
    return SCANNED.test(entry.name) && !entry.name.includes('.test.') ? [path] : [];
  });
}

/** Comments may say "rounded" about numbers. `://` is not a comment. */
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<!:)\/\/.*/g, '');

const ZERO = /^0(px|rem|em|%)?(\s+0(px|rem|em|%)?)*(\s*!important)?$/;

function roundedCorners(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];

  // rounded-md, sm:rounded-t-lg, rounded-[4px]; rounded-none and rounded-t-none are fine.
  for (const [cls] of code.matchAll(/(?<![\w-])rounded-[\w[\]()./%-]+/g)) {
    if (!cls.endsWith('-none')) found.push(cls);
  }

  // The bare `rounded` utility, told apart from the English word by its neighbours.
  for (const [, , text] of code.matchAll(/(["'`])((?:(?!\1)[^\n])*)\1/g)) {
    const tokens = text.split(/\s+/).filter(Boolean);
    const bare = tokens.some((t) => /^(\S+:)?!?rounded!?$/.test(t));
    const classList = tokens.length === 1 || tokens.some((t) => /^[a-z:]+-[\w[\]./-]+$/.test(t));
    if (bare && classList) found.push('rounded');
  }
  // The attribute form, where the neighbours may all be plain words (`class="rounded border"`).
  if (/\bclass(?:Name)?=\{?["'`](?:[^"'`\n]*\s)?rounded(?=[\s"'`])/.test(code))
    found.push('rounded');
  if (/@apply[^;]*\srounded[\s;]/.test(code)) found.push('@apply rounded');

  // CSS, inline styles, style objects and custom properties such as --radius.
  const declarations =
    /(border(?:-[a-z]+){0,2}-radius|border\w*Radius|--radius[\w-]*)["']?\s*[:=](?!=)\s*["'{]?([^;,}\n"']+)/g;
  for (const [, property, value] of code.matchAll(declarations)) {
    if (!ZERO.test(value.trim())) found.push(`${property}: ${value.trim()}`);
  }

  // Rounded SVG rectangles.
  for (const [attribute] of code.matchAll(/(?<![\w-])r[xy]=["'{]+(?!0["'}])[^"'}\s]+/g)) {
    found.push(attribute);
  }
  return found;
}

describe('square corners', () => {
  it.each([
    'class="border rounded-md p-4"',
    'class="sm:rounded-t-lg"',
    'class="rounded border"',
    'class="border rounded"',
    'className={`rounded ${x}`}',
    'class="rounded-[4px]"',
    'className="gap-2 rounded px-1"',
    "cn(open && 'rounded')",
    '@apply h-7 rounded border;',
    'border-radius: 9999px;',
    'border-top-left-radius: 2px;',
    'borderRadius: 10,',
    "style={{ borderRadius: '4px' }}",
    '--radius: 0.5rem;',
    '<rect rx="3" />',
  ])('rejects %s', (source) => {
    expect(roundedCorners(source)).not.toEqual([]);
  });

  it.each([
    'class="rounded-none sm:rounded-t-none"',
    'border-radius: 0;',
    'borderRadius: 0,',
    '--radius-lg: 0px;',
    '// values are rounded to one decimal',
    "it('sums exactly to the rounded total')",
    'const rounded = Math.round(v);',
  ])('accepts %s', (source) => {
    expect(roundedCorners(source)).toEqual([]);
  });

  it('has no rounded corners under src/', () => {
    const violations = sourceFiles(SRC).flatMap((path) =>
      roundedCorners(readFileSync(path, 'utf8')).map((v) => `${relative(SRC, path)}: ${v}`),
    );
    expect(violations).toEqual([]);
  });
});
