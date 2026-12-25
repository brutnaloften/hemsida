import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Judges read untrusted text, so every Agent SDK call in tools/ goes through `isolatedQuery`, which
// forces the isolation options (lib/isolated-query.ts, tested there). A source scan, so a new
// caller is covered.
const toolsDir = fileURLToPath(new URL('.', import.meta.url));
const WRAPPER = 'lib/isolated-query.ts';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['node_modules', 'out'].includes(entry.name) ? [] : sources(path);
    }
    return /\.(ts|mts|mjs|js)$/.test(entry.name) && !entry.name.includes('.test.') ? [path] : [];
  });
}

const all = sources(toolsDir).map((path) => ({
  file: relative(toolsDir, path),
  source: readFileSync(path, 'utf8'),
}));
const callers = all.filter(({ source }) => /\bisolatedQuery\(\{/.test(source));

const count = (source: string, pattern: RegExp) => source.match(pattern)?.length ?? 0;

describe('Agent SDK query() isolation', () => {
  it('finds the callers', () => {
    expect(callers.length).toBeGreaterThan(0);
  });

  it('only the wrapper imports the Agent SDK', () => {
    const importers = all.filter(({ source }) =>
      /['"]@anthropic-ai\/claude-agent-sdk['"]/.test(source),
    );
    expect(importers.map(({ file }) => file)).toEqual([WRAPPER]);
  });

  it('the wrapper makes one query() call with settings, tools and MCP off', () => {
    const { source } = all.find(({ file }) => file === WRAPPER)!;
    expect(count(source, /\bquery\(\{/g)).toBe(1);
    expect(source).toMatch(/^\s*settingSources: \[\],/m);
    expect(source).toMatch(/^\s*tools: \[\],/m);
    expect(source).toMatch(/^\s*strictMcpConfig: true,/m);
    expect(source).toMatch(/^\s*mcpServers: \{\},/m);
  });

  it.each(callers.filter(({ file }) => file !== WRAPPER))(
    '$file sets no isolation option of its own',
    ({ source }) => {
      expect(source).not.toMatch(/\bquery(<[^>]*>)?\(\{/);
      expect(source).not.toMatch(/^\s*(settingSources|strictMcpConfig|mcpServers):/m);
    },
  );
});
