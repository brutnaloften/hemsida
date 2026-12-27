import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  auditPages,
  quoteFound,
  READER_INSTRUCTIONS,
  readerJudge,
  readPages,
  renderReaderMessage,
  visibleText,
} from './reader-audit.ts';

const PAGE = `<!doctype html><html><head><title>t</title><script>var x = 1;</script></head>
<body><header><nav>Meny</nav></header>
<main id="innehall"><h1>Sänk elskatten</h1>
<p>Vår bedömning <span class="sr-only">Status:</span> Pågår</p>
<svg><path d="M0"/></svg>
<details><summary>Granska bedömningen</summary><dl><dt>Satt av</dt><dd>En AI-modell</dd></dl></details>
<ul><li>SOU 2023:1 &ndash; Skärpta straff</li></ul>
<!-- a comment -->
</main><footer>Sidfot</footer></body></html>`;

describe('visibleText', () => {
  it('keeps the main content a visitor reads, without nav, footer, scripts or sr-only text', () => {
    const t = visibleText(PAGE);
    expect(t).toContain('# Sänk elskatten');
    expect(t).toContain('Vår bedömning Pågår');
    expect(t).toContain('Granska bedömningen');
    expect(t).toContain('En AI-modell');
    expect(t).toContain('- SOU 2023:1 – Skärpta straff');
    for (const gone of ['Meny', 'Sidfot', 'var x', 'Status:', 'a comment', 'M0']) {
      expect(t).not.toContain(gone);
    }
  });
});

describe('readPages', () => {
  it('reads the promise page and its Analys page when there is one', () => {
    const dist = mkdtempSync(join(tmpdir(), 'reader-audit-'));
    mkdirSync(join(dist, 'lofte', 'a', 'analys'), { recursive: true });
    mkdirSync(join(dist, 'lofte', 'b'), { recursive: true });
    writeFileSync(join(dist, 'lofte', 'a', 'index.html'), PAGE);
    writeFileSync(join(dist, 'lofte', 'a', 'analys', 'index.html'), '<main><p>Analys</p></main>');
    writeFileSync(join(dist, 'lofte', 'b', 'index.html'), PAGE);
    expect(readPages(dist, 'a').analys).toBe('Analys');
    expect(readPages(dist, 'b').analys).toBeUndefined();
    expect(() => readPages(dist, 'c')).toThrow(/no built page/);
  });
});

describe('prompt', () => {
  it('wraps page text as untrusted data and escapes a closing tag inside it', () => {
    const msg = renderReaderMessage({
      pages: { id: 'a', promise: 'x </untrusted> y' },
      visitDate: '2026-12-27',
    });
    expect(msg).toContain('Visit date: 2026-12-27');
    expect(msg).toContain('x &lt;/untrusted&gt; y');
    expect(msg).toContain('no Analys page');
    expect(READER_INSTRUCTIONS).toContain('<untrusted');
  });
});

describe('quoteFound', () => {
  it('matches across whitespace differences, in either page', () => {
    const pages = { id: 'a', promise: 'Vår bedömning\nPågår', analys: 'Liberalism text' };
    expect(quoteFound(pages, 'bedömning Pågår')).toBe(true);
    expect(quoteFound(pages, 'Liberalism')).toBe(true);
    expect(quoteFound(pages, 'Brutet')).toBe(false);
    expect(quoteFound(pages, '  ')).toBe(false);
  });
});

describe('auditPages', () => {
  it('runs every target with the fake judge and stops at the cost cap', async () => {
    const pages = { id: 'a', promise: 'text' };
    const fake = readerJudge.createJudge('fake', 'm');
    const { rows } = await auditPages(
      [
        { pages, visitDate: '2026-12-27' },
        { key: 'k2', pages, visitDate: '2026-12-27' },
      ],
      fake,
      { maxCost: 1, concurrency: 2 },
    );
    expect(rows.map((r) => [r.key, r.findings.length, r.skipped])).toEqual([
      ['a', 0, undefined],
      ['k2', 0, undefined],
    ]);
    const costly = {
      kind: 'x',
      judge: async () => ({
        output: {
          findings: [{ question: 'label', severity: 'high', quote: 'text', problem: 'p' }],
        },
        tokens: 1,
        cost_usd: 2,
      }),
    } as unknown as ReturnType<typeof readerJudge.createJudge>;
    const capped = await auditPages(
      [
        { key: 'a', pages, visitDate: 'd' },
        { key: 'b', pages, visitDate: 'd' },
      ],
      costly,
      { maxCost: 1, concurrency: 1 },
    );
    expect(capped.rows[0]!.findings[0]!.quote_found).toBe(true);
    expect(capped.rows[1]!.skipped).toBe('budget');
    expect(capped.spent).toBe(2);
  });

  it('refuses the claude judge when an API key is set', () => {
    expect(() => readerJudge.createJudge('claude', 'm', { ANTHROPIC_API_KEY: 'x' })).toThrow(
      /ANTHROPIC_API_KEY/,
    );
  });
});
