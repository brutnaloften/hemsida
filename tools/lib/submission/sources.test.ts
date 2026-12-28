import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  dokumentstatusDir,
  dokumentstatusMot,
  dokumentstatusPropNoText,
  dokumentstatusSfs,
  dokumentstatusSkr,
  dokumentstatusSkrAsProp,
  dokumentstatusSkrAsPropText,
} from './fixtures/riksdag-docs.ts';
import {
  createFakeSourceDeps,
  currentTermId,
  matchSource,
  resolveSources,
  termContaining,
  termDateRange,
  type SourceResolutionDeps,
} from './sources.ts';
import type { EvidenceSubmission, PromiseSubmission } from './types.ts';
import type { Source } from '../../../src/schema/promise.ts';

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'submission-sources-root-'));
}

function writeJson(root: string, relPath: string, data: unknown): void {
  const path = join(root, relPath);
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2));
}

/** A minimal, schema-valid term record. */
function writeTerm(root: string, id: string, published = true): void {
  writeJson(root, `src/data/${id}/term.json`, {
    id,
    roles: {
      S: 'opposition',
      V: 'opposition',
      C: 'opposition',
      MP: 'opposition',
      M: 'government',
      KD: 'government',
      L: 'government',
      SD: 'opposition',
    },
    published,
    agreements: [],
    role_changes: [],
  });
  mkdirSync(join(root, `src/data/${id}/promises`), { recursive: true });
}

function baseDeps(
  root: string,
  overrides: Partial<SourceResolutionDeps> = {},
): SourceResolutionDeps {
  const cacheRoot = mkdtempSync(join(tmpdir(), 'submission-sources-cache-'));
  return {
    root,
    riksdagTextCacheDir: join(cacheRoot, 'riksdag-text'),
    submissionCacheDir: join(cacheRoot, 'submission-cache'),
    minIntervalMs: 0,
    clock: () => new Date('2026-12-06T00:00:00Z'),
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function evidenceSubmission(dokIds: string[]): EvidenceSubmission {
  return {
    type: 'evidence',
    promiseId: 'tido-exempel',
    refs: dokIds.map((dokId) => ({ kind: 'riksdag' as const, dokId })),
  };
}

function promiseSubmission(urls: string[], quote = 'ett citat'): PromiseSubmission {
  return {
    type: 'promise',
    party: 'M',
    quote,
    refs: urls.map((url) => ({ kind: 'url' as const, url })),
  };
}

describe('termDateRange / termContaining / currentTermId', () => {
  it('ranges a term from 1 September of its first year to 1 September of its second', () => {
    expect(termDateRange('2022-2026')).toEqual({
      start: new Date('2022-09-01T00:00:00Z'),
      end: new Date('2026-09-01T00:00:00Z'),
    });
  });

  it('finds the term containing a date, treating term ranges as back to back', () => {
    const terms = ['2022-2026', '2026-2030'];
    expect(termContaining(terms, new Date('2024-01-01T00:00:00Z'))).toBe('2022-2026');
    expect(termContaining(terms, new Date('2026-12-06T00:00:00Z'))).toBe('2026-2030');
    expect(termContaining(terms, new Date('2021-01-01T00:00:00Z'))).toBeUndefined();
  });

  it('is not moved by an older term being added', () => {
    expect(
      currentTermId(['2018-2022', '2022-2026', '2026-2030'], new Date('2026-12-23T00:00:00Z')),
    ).toBe('2026-2030');
  });

  it('falls back to the latest term starting at or before "now" when none contains it exactly', () => {
    expect(currentTermId(['2022-2026', '2026-2030'], new Date('2031-01-01T00:00:00Z'))).toBe(
      '2026-2030',
    );
    expect(currentTermId(['2022-2026', '2026-2030'], new Date('2020-01-01T00:00:00Z'))).toBe(
      '2022-2026',
    );
  });
});

const dirText =
  '<dokumentstatus><dokument><doktyp>dir</doktyp><text>Direktivets text.</text></dokument></dokumentstatus>';

describe('resolveSources: evidence submissions (riksdag refs)', () => {
  it('resolves a dir document to a StoreDocument plus its full text', async () => {
    const root = tmpRoot();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/dokumentstatus/HBB11.json')) return jsonResponse(dokumentstatusDir);
      if (url.includes('/dokument/HBB11.text')) return new Response(dirText, { status: 200 });
      return new Response('not found', { status: 404 });
    });
    const result = await resolveSources(
      evidenceSubmission(['HBB11']),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    expect(result.items).toHaveLength(1);
    const item = result.items[0]!;
    expect(item.kind).toBe('riksdag');
    if (item.kind !== 'riksdag') throw new Error('expected riksdag item');
    expect(item.doc).toMatchObject({ dok_id: 'HBB11', doktyp: 'dir', rm: '2023', beteckning: '1' });
    expect(item.text).toBe(dirText);
    expect(result.problems).toEqual([]);
  });

  it('gives distinct Swedish rejections for an unknown dok_id and an sfs document, keeping the dir item', async () => {
    const root = tmpRoot();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/dokumentstatus/HBB11.json')) return jsonResponse(dokumentstatusDir);
      if (url.includes('/dokument/HBB11.text')) return new Response(dirText, { status: 200 });
      if (url.includes('/dokumentstatus/SFS20247.json')) return jsonResponse(dokumentstatusSfs);
      if (url.includes('/dokumentstatus/UNKNOWN99.json'))
        return new Response('not found', { status: 404 });
      return new Response('not found', { status: 404 });
    });
    const result = await resolveSources(
      evidenceSubmission(['HBB11', 'UNKNOWN99', 'SFS20247']),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    expect(result.items).toHaveLength(1);
    expect(result.problems).toHaveLength(2);
    expect(result.problems.some((p) => /UNKNOWN99/.test(p) && /kunde inte hittas/.test(p))).toBe(
      true,
    );
    expect(result.problems.some((p) => /SFS-registret/.test(p))).toBe(true);
  });

  it('gives distinct Swedish rejections for mot, skr and an empty-text document', async () => {
    const root = tmpRoot();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/dokumentstatus/HB02Sk123.json')) return jsonResponse(dokumentstatusMot);
      if (url.includes('/dokumentstatus/HB03Skr9.json')) return jsonResponse(dokumentstatusSkr);
      if (url.includes('/dokumentstatus/HB0999.json'))
        return jsonResponse(dokumentstatusPropNoText);
      if (url.includes('/dokument/HB0999.text')) return new Response('', { status: 200 });
      return new Response('not found', { status: 404 });
    });
    const result = await resolveSources(
      evidenceSubmission(['HB02Sk123', 'HB03Skr9', 'HB0999']),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok (nothing resolved)');
    expect(result.problems).toHaveLength(3);
    expect(result.problems.some((p) => /[Mm]otioner/.test(p))).toBe(true);
    expect(result.problems.some((p) => /[Ss]krivelser/.test(p))).toBe(true);
    expect(result.problems.some((p) => /saknar text/.test(p))).toBe(true);
    // Lines refused for different reasons get the general code.
    expect(result.reason).toBe('source_not_accepted');
  });

  it.each([
    [dokumentstatusMot, 'HB02Sk123', 'document_type_motion'],
    [dokumentstatusSkr, 'HB03Skr9', 'document_type_skrivelse'],
    [undefined, 'UNKNOWN99', 'document_not_found'],
  ])('names the reason when a single document is refused (%#)', async (status, dokId, code) => {
    const fetchMock = vi.fn(async () =>
      status ? jsonResponse(status) : new Response('not found', { status: 404 }),
    );
    const result = await resolveSources(
      evidenceSubmission([dokId]),
      baseDeps(tmpRoot(), { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result).toMatchObject({ ok: false, reason: code });
  });

  it('rejects a skrivelse even though the Riksdag store files it under doktyp prop (isSkrivelse)', async () => {
    const root = tmpRoot();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/dokumentstatus/HB04Skr5.json'))
        return jsonResponse(dokumentstatusSkrAsProp);
      if (url.includes('/dokument/HB04Skr5.text'))
        return new Response(dokumentstatusSkrAsPropText, { status: 200 });
      return new Response('not found', { status: 404 });
    });
    const result = await resolveSources(
      evidenceSubmission(['HB04Skr5']),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok (a skrivelse is never evidence)');
    expect(result.problems).toHaveLength(1);
    expect(result.reason).toBe('document_type_skrivelse');
    expect(result.problems[0]).toMatch(/[Ss]krivelser/);
  });

  it('rejects a dokId that does not match the bare-dok-id shape without making any fetch call', async () => {
    const root = tmpRoot();
    const fetchMock = vi.fn();
    const submission: EvidenceSubmission = {
      type: 'evidence',
      promiseId: 'tido-exempel',
      // Bypasses sourceRefSchema's own BARE_DOK_ID_RE check, as a caller that builds a Submission
      // without going through that schema would; resolveSources must not trust it either.
      refs: [{ kind: 'riksdag', dokId: '../../etc/passwd' }],
    };
    const result = await resolveSources(
      submission,
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok');
    expect(result.problems[0]).toMatch(/inte ett giltigt/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resolves a document whose dok_id and metadata were themselves extracted from a full riksdagen.se URL upstream, giving back the full document url', async () => {
    const root = tmpRoot();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/dokumentstatus/HBB11.json')) return jsonResponse(dokumentstatusDir);
      if (url.includes('/dokument/HBB11.text')) return new Response(dirText, { status: 200 });
      return new Response('not found', { status: 404 });
    });
    // issue.ts's resolveSourceLine extracts a bare dok_id out of a full
    // https://data.riksdagen.se/dokument/HBB11 URL before this reaches a SourceRef; sources.ts
    // never sees the original URL, only the extracted dokId, so this exercises that the full
    // document url survives into the resolved item regardless.
    const result = await resolveSources(
      evidenceSubmission(['HBB11']),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    const item = result.items[0]!;
    if (item.kind !== 'riksdag') throw new Error('expected riksdag item');
    expect(item.doc.url).toBe('https://data.riksdagen.se/dokument/HBB11.html');
  });

  it('rejects a url ref outright without resolving it as a source (only riksdag documents count as evidence)', async () => {
    const root = tmpRoot();
    const fetchMock = vi.fn();
    const submission: EvidenceSubmission = {
      type: 'evidence',
      promiseId: 'tido-exempel',
      refs: [{ kind: 'url', url: 'https://example.com/artikel' }],
    };
    const result = await resolveSources(
      submission,
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok');
    expect(result.problems[0]).toMatch(/riksdagsdokument/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('resolveSources: new-promise submissions (url refs matched against sources)', () => {
  function pdfRoot(): { root: string; pdfUrl: string; archiveUrl: string } {
    const root = tmpRoot();
    writeTerm(root, '2022-2026');
    writeTerm(root, '2026-2030');
    const pdfUrl = 'https://partiet.example/valmanifest.pdf';
    const archiveUrl =
      'https://web.archive.org/web/20220101000000/https://partiet.example/valmanifest.pdf';
    writeJson(root, 'src/data/sources/valmanifest-2026-x.json', {
      id: 'valmanifest-2026-x',
      title: 'Exempelpartiets valmanifest 2026',
      kind: 'manifesto',
      parties: ['M'],
      date: '2026-10-01',
      url: pdfUrl,
      archive: archiveUrl,
    });
    return { root, pdfUrl, archiveUrl };
  }

  it('matches both the source url and its archive url to the same source, extracting the same per-page text', async () => {
    const { root, pdfUrl, archiveUrl } = pdfRoot();
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const extractPdfText = vi.fn(() => ['Sida ett', 'Sida två']);
    const cacheRoot = mkdtempSync(join(tmpdir(), 'submission-sources-cache-'));
    const deps: SourceResolutionDeps = {
      root,
      riksdagTextCacheDir: join(cacheRoot, 'riksdag-text'),
      submissionCacheDir: join(cacheRoot, 'submission-cache'),
      minIntervalMs: 0,
      clock: () => new Date('2026-12-06T00:00:00Z'),
      fetch: fetchMock as unknown as typeof fetch,
      extractPdfText,
    };

    const byUrl = await resolveSources(promiseSubmission([pdfUrl]), deps);
    expect(byUrl.ok).toBe(true);
    if (!byUrl.ok) throw new Error('expected ok');
    expect(byUrl.items[0]!.kind).toBe('source');
    if (byUrl.items[0]!.kind !== 'source') throw new Error('expected source item');
    expect(byUrl.items[0]!.source.id).toBe('valmanifest-2026-x');
    expect(byUrl.items[0]!.pages).toEqual(['Sida ett', 'Sida två']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(extractPdfText).toHaveBeenCalledTimes(1);

    // The archive-url ref matches the SAME source; the text cache written above means neither
    // fetch nor extraction run again, but the result is identical.
    const byArchive = await resolveSources(promiseSubmission([archiveUrl]), deps);
    expect(byArchive.ok).toBe(true);
    if (!byArchive.ok) throw new Error('expected ok');
    expect(byArchive.items[0]!.kind).toBe('source');
    if (byArchive.items[0]!.kind !== 'source') throw new Error('expected source item');
    expect(byArchive.items[0]!.source.id).toBe('valmanifest-2026-x');
    expect(byArchive.items[0]!.pages).toEqual(['Sida ett', 'Sida två']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(extractPdfText).toHaveBeenCalledTimes(1);
  });

  it('rejects a source whose date falls outside the current term', async () => {
    const root = tmpRoot();
    writeTerm(root, '2022-2026');
    writeTerm(root, '2026-2030');
    const url = 'https://partiet.example/gammalt-manifest.pdf';
    writeJson(root, 'src/data/sources/valmanifest-2022-x.json', {
      id: 'valmanifest-2022-x',
      title: 'Exempelpartiets valmanifest 2022',
      kind: 'manifesto',
      parties: ['M'],
      date: '2022-08-01',
      url,
      archive:
        'https://web.archive.org/web/20220101000000/https://partiet.example/gammalt-manifest.pdf',
    });
    const fetchMock = vi.fn();
    const result = await resolveSources(
      promiseSubmission([url]),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok');
    expect(result.problems[0]).toMatch(/mandatperiod/);
    expect(result.reason).toBe('source_old_term');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a manifesto dated BEFORE the election it targets (real valmanifest-2026-* dates: parties publish manifestos in the months before the September election, so the date falls in the PREVIOUS term's date range, not the current one)", async () => {
    const root = tmpRoot();
    writeTerm(root, '2022-2026');
    writeTerm(root, '2026-2030');
    const url = 'https://val2026.centerpartiet.se/wp-content/uploads/2026/06/Valmanifest-2026.pdf';
    writeJson(root, 'src/data/sources/valmanifest-2026-c.json', {
      id: 'valmanifest-2026-c',
      title: 'Centerpartiets valmanifest 2026: Sverige kan mer',
      kind: 'manifesto',
      parties: ['C'],
      // The real date (hemsida-fngu.4 PR #364 review): well before the 11 September 2026
      // election, so it falls inside the OLD term's 1 Sept 2022 - 1 Sept 2026 range, not
      // 2026-2030's. termContaining on this date alone would (incorrectly) reject it.
      date: '2026-07-03',
      url,
      archive:
        'http://web.archive.org/web/20260913164526/https://val2026.centerpartiet.se/wp-content/uploads/2026/06/Valmanifest-2026.pdf',
    });
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const extractPdfText = vi.fn(() => ['Sida ett']);
    const result = await resolveSources(
      promiseSubmission([url]),
      // "now" is after the election, same as every other test's baseDeps clock.
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch, extractPdfText }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`expected ok, got problems: ${result.problems.join('; ')}`);
    expect(result.items[0]!.kind).toBe('source');
    if (result.items[0]!.kind !== 'source') throw new Error('expected source item');
    expect(result.items[0]!.source.id).toBe('valmanifest-2026-c');
  });

  it("matches a government_agreement source to a term via term.json's own agreements list, not its date", async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    writeJson(root, 'src/data/2026-2030/term.json', {
      id: '2026-2030',
      roles: {
        S: 'opposition',
        V: 'opposition',
        C: 'government',
        MP: 'opposition',
        M: 'government',
        KD: 'government',
        L: 'government',
        SD: 'opposition',
      },
      published: true,
      agreements: ['samarbetsregeringen-2026'],
      role_changes: [],
    });
    const url = 'https://www.liberalerna.se/wp-content/uploads/en-samarbetsregering.pdf';
    writeJson(root, 'src/data/sources/samarbetsregeringen-2026.json', {
      id: 'samarbetsregeringen-2026',
      title: 'En samarbetsregering för tillväxt och välfärd',
      shortTitle: 'Samarbetsregeringen 2026',
      kind: 'government_agreement',
      parties: ['M', 'C', 'KD', 'L'],
      date: '2026-11-27',
      url,
      archive: 'https://web.archive.org/web/20261205113739/' + url,
    });
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const extractPdfText = vi.fn(() => ['Sida ett']);
    const result = await resolveSources(
      promiseSubmission([url]),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch, extractPdfText }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`expected ok, got problems: ${result.problems.join('; ')}`);
    expect(result.items[0]!.kind).toBe('source');
    if (result.items[0]!.kind !== 'source') throw new Error('expected source item');
    expect(result.items[0]!.source.id).toBe('samarbetsregeringen-2026');
  });

  it('rejects an unrelated URL without making any fetch call', async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    writeJson(root, 'src/data/sources/valmanifest-2026-x.json', {
      id: 'valmanifest-2026-x',
      title: 'Exempelpartiets valmanifest 2026',
      kind: 'manifesto',
      parties: ['M'],
      date: '2026-10-01',
      url: 'https://partiet.example/2026.pdf',
      archive: 'https://web.archive.org/web/20260101000000/https://partiet.example/2026.pdf',
    });
    const fetchMock = vi.fn();
    const result = await resolveSources(
      promiseSubmission(['https://nyhetssajt.example/artikel-om-politik']),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok');
    expect(result.problems[0]).toMatch(/matchar ingen känd källa/);
    expect(result.reason).toBe('source_unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a redirect to a non-allowlisted host', async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    const url = 'https://partiet.example/2026.pdf';
    writeJson(root, 'src/data/sources/valmanifest-2026-x.json', {
      id: 'valmanifest-2026-x',
      title: 'Exempelpartiets valmanifest 2026',
      kind: 'manifesto',
      parties: ['M'],
      date: '2026-10-01',
      url,
      archive: 'https://web.archive.org/web/20260101000000/https://partiet.example/2026.pdf',
    });
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/payload.pdf' },
        }),
    );
    const extractPdfText = vi.fn();
    const result = await resolveSources(
      promiseSubmission([url]),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch, extractPdfText }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok');
    expect(result.problems[0]).toMatch(/inte tillåten/);
    expect(extractPdfText).not.toHaveBeenCalled();
  });

  it('refuses a redirect to the same host on a different port or scheme (allowlist pins the origin, not just the hostname)', async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    const url = 'https://partiet.example/2026.pdf';
    writeJson(root, 'src/data/sources/valmanifest-2026-x.json', {
      id: 'valmanifest-2026-x',
      title: 'Exempelpartiets valmanifest 2026',
      kind: 'manifesto',
      parties: ['M'],
      date: '2026-10-01',
      url,
      archive: 'https://web.archive.org/web/20260101000000/https://partiet.example/2026.pdf',
    });
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          // Same hostname, but plain http: instead of https: -- must not be treated as allowed
          // just because the hostname matches.
          headers: { location: 'http://partiet.example/2026.pdf' },
        }),
    );
    const extractPdfText = vi.fn();
    const result = await resolveSources(
      promiseSubmission([url]),
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch, extractPdfText }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok');
    expect(result.problems[0]).toMatch(/inte tillåten/);
    expect(extractPdfText).not.toHaveBeenCalled();
  });

  it('stops reading the body as soon as it exceeds the size cap, without waiting for the whole response (no content-length)', async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    const url = 'https://partiet.example/2026.pdf';
    writeJson(root, 'src/data/sources/valmanifest-2026-x.json', {
      id: 'valmanifest-2026-x',
      title: 'Exempelpartiets valmanifest 2026',
      kind: 'manifesto',
      parties: ['M'],
      date: '2026-10-01',
      url,
      archive: 'https://web.archive.org/web/20260101000000/https://partiet.example/2026.pdf',
    });
    let pulls = 0;
    const totalChunksIfFullyRead = 1000;
    const chunkBytes = 1024;
    const fetchMock = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls++;
          if (pulls > totalChunksIfFullyRead) {
            controller.close();
            return;
          }
          controller.enqueue(new Uint8Array(chunkBytes));
        },
      });
      // No content-length header: the only signal is the stream itself.
      return new Response(stream, { status: 200 });
    });
    const extractPdfText = vi.fn();
    const result = await resolveSources(
      promiseSubmission([url]),
      baseDeps(root, {
        fetch: fetchMock as unknown as typeof fetch,
        extractPdfText,
        maxResponseBytes: 10 * 1024,
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok (over the cap)');
    expect(result.problems[0]).toMatch(/för stort/);
    expect(extractPdfText).not.toHaveBeenCalled();
    // Must have stopped well short of reading the whole (huge) stream.
    expect(pulls).toBeLessThan(totalChunksIfFullyRead);
  });

  it('aborts a slow body read once the timeout elapses, even though the response headers arrived immediately', async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    const url = 'https://partiet.example/2026.pdf';
    writeJson(root, 'src/data/sources/valmanifest-2026-x.json', {
      id: 'valmanifest-2026-x',
      title: 'Exempelpartiets valmanifest 2026',
      kind: 'manifesto',
      parties: ['M'],
      date: '2026-10-01',
      url,
      archive: 'https://web.archive.org/web/20260101000000/https://partiet.example/2026.pdf',
    });
    const fetchMock = vi.fn(async (_input: unknown, init?: { signal?: AbortSignal }) => {
      const signal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          return new Promise<void>((_resolve, reject) => {
            // Drips one chunk every 200ms, far slower than the 50ms timeout below, and never
            // finishes on its own -- only the abort should end the read.
            const onAbort = () => reject(new DOMException('aborted', 'AbortError'));
            if (signal?.aborted) return onAbort();
            signal?.addEventListener('abort', onAbort, { once: true });
            setTimeout(() => {
              signal?.removeEventListener('abort', onAbort);
              if (signal?.aborted) return onAbort();
              controller.enqueue(new Uint8Array(64));
            }, 200);
          });
        },
      });
      return new Response(stream, { status: 200 });
    });
    const extractPdfText = vi.fn();
    const started = Date.now();
    const result = await resolveSources(
      promiseSubmission([url]),
      baseDeps(root, {
        fetch: fetchMock as unknown as typeof fetch,
        extractPdfText,
        fetchTimeoutMs: 50,
      }),
    );
    const elapsedMs = Date.now() - started;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok (timed out)');
    expect(extractPdfText).not.toHaveBeenCalled();
    // Bounded by the timeout, not by the stream's own 200ms drip interval repeated many times.
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('rejects a riksdag ref for a new promise (it must cite an existing source, not a Riksdag document)', async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    const fetchMock = vi.fn();
    const submission: PromiseSubmission = {
      type: 'promise',
      party: 'M',
      quote: 'ett citat som är tillräckligt långt för att passera gränsen på fyrtio tecken',
      refs: [{ kind: 'riksdag', dokId: 'HBB11' }],
    };
    const result = await resolveSources(
      submission,
      baseDeps(root, { fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected not ok');
    expect(result.problems[0]).toMatch(/befintlig källa/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('matchSource', () => {
  const sources: Source[] = [
    {
      id: 'tidoavtalet',
      title: 'Tidöavtalet',
      kind: 'government_agreement',
      shortTitle: 'Tidöavtalet',
      parties: ['M'],
      date: '2022-10-14',
      url: 'https://www.liberalerna.se/tidoavtalet.pdf',
      archive: 'https://web.archive.org/web/x/https://www.liberalerna.se/tidoavtalet.pdf',
    },
  ];

  it('matches a bare source id, the url, or the archive url, ignoring scheme/www/trailing slash', () => {
    expect(matchSource(sources, 'tidoavtalet')?.id).toBe('tidoavtalet');
    expect(matchSource(sources, 'http://www.liberalerna.se/tidoavtalet.pdf/')?.id).toBe(
      'tidoavtalet',
    );
    expect(matchSource(sources, sources[0]!.archive)?.id).toBe('tidoavtalet');
    expect(matchSource(sources, 'https://example.com/nope')).toBeUndefined();
  });
});

describe('createFakeSourceDeps', () => {
  it('serves fixture Riksdag documents and pre-seeded source pages with no real network access', async () => {
    const root = tmpRoot();
    writeTerm(root, '2026-2030');
    writeJson(root, 'src/data/sources/valmanifest-2026-x.json', {
      id: 'valmanifest-2026-x',
      title: 'Exempelpartiets valmanifest 2026',
      kind: 'manifesto',
      parties: ['M'],
      date: '2026-10-01',
      url: 'https://partiet.example/2026.pdf',
      archive: 'https://web.archive.org/web/x/https://partiet.example/2026.pdf',
    });
    const cacheRoot = mkdtempSync(join(tmpdir(), 'submission-sources-fake-'));
    const deps = createFakeSourceDeps(
      root,
      {
        riksdagDocuments: {
          HBB11: {
            doktyp: 'dir',
            rm: '2023',
            beteckning: '1',
            titel: 'Ett direktiv',
            datum: '2023-01-12',
            dokument_url_html: 'https://data.riksdagen.se/dokument/HBB11.html',
            text: 'Direktivets text.',
          },
        },
        sourcePages: { 'valmanifest-2026-x': ['Sida ett', 'Sida två'] },
      },
      { cacheDir: cacheRoot, now: new Date('2026-12-06T00:00:00Z') },
    );

    const evidence = await resolveSources(evidenceSubmission(['HBB11']), deps);
    expect(evidence.ok).toBe(true);
    if (!evidence.ok) throw new Error('expected ok');
    expect(evidence.items[0]).toMatchObject({ kind: 'riksdag', text: 'Direktivets text.' });

    const promise = await resolveSources(
      promiseSubmission(['https://partiet.example/2026.pdf']),
      deps,
    );
    expect(promise.ok).toBe(true);
    if (!promise.ok) throw new Error('expected ok');
    expect(promise.items[0]).toMatchObject({ kind: 'source', pages: ['Sida ett', 'Sida två'] });

    // Written straight from the fixture, not fetched.
    expect(
      readFileSync(join(cacheRoot, 'submission-cache', 'valmanifest-2026-x.txt'), 'utf8'),
    ).toBe('Sida ett\fSida två\f');
  });
});
