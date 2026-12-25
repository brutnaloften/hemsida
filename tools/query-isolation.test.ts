import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// `tools: []` removes only the built-in tools: the local login's MCP connector tools are still
// offered unless `strictMcpConfig: true` is set too (hemsida-3qt9). Judges read untrusted text, so
// every Agent SDK `query()` call in tools/ must set both. A source scan, so a new caller is covered.
const toolsDir = fileURLToPath(new URL('.', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['node_modules', 'out'].includes(entry.name) ? [] : sources(path);
    }
    return /\.(ts|mts|mjs|js)$/.test(entry.name) && !entry.name.includes('.test.') ? [path] : [];
  });
}

const callers = sources(toolsDir)
  .map((path) => ({ file: relative(toolsDir, path), source: readFileSync(path, 'utf8') }))
  .filter(({ source }) => source.includes('@anthropic-ai/claude-agent-sdk'));

const count = (source: string, pattern: RegExp) => source.match(pattern)?.length ?? 0;

describe('Agent SDK query() isolation', () => {
  it('finds the callers', () => {
    expect(callers.length).toBeGreaterThan(0);
  });

  it.each(callers)('$file offers no built-in or MCP tools', ({ source }) => {
    const calls = count(source, /\bquery\(\{/g);
    expect(calls).toBeGreaterThan(0);
    expect(count(source, /^\s*tools: \[\],/gm)).toBe(calls);
    expect(count(source, /^\s*strictMcpConfig: true,/gm)).toBe(calls);
  });
});
