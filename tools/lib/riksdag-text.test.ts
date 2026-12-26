import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  annotateParagraphs,
  createTextFetcher,
  decodeEntities,
  extractToc,
  parseRiksdagText,
  trailingParties,
} from './riksdag-text.ts';
import {
  HB03138_TOC,
  HD01SOU1_TEXT,
  MULTI_VOLUME_SOU_TOC,
  offsetToc,
  OUT_OF_RANGE_TOC,
  REACTOR_TABLE_FALSE_TOC,
  SOU_PDF_NO_TOC,
  SOU_PDF_TOC,
} from './riksdag-text.fixtures.ts';

describe('decodeEntities', () => {
  it('decodes numeric, hex and named entities', () => {
    expect(decodeEntities('a&#xa0;b&#160;c&amp;d&lt;')).toBe('a b c&d<');
    expect(decodeEntities('&unknown;')).toBe('&unknown;');
  });
});

describe('parseRiksdagText', () => {
  const paras = parseRiksdagText(HD01SOU1_TEXT);

  it('drops the table of contents, spacer paragraphs and bare list numbers', () => {
    const texts = paras.map((p) => p.text);
    expect(texts.filter((t) => t === 'Särskilda yttranden')).toHaveLength(1);
    expect(texts).not.toContain('1.');
  });

  it('removes soft hyphens and joins span runs and non-breaking spaces', () => {
    const p = paras.find((x) => x.text.startsWith('Anslaget tillförs'))!;
    expect(p.text).toContain('200 000 000 kronor 2026');
    expect(p.text).toContain('personcentrerad');
    expect(p.text).not.toMatch(/[­ ]/);
    expect(p.text).toContain('För 2026 avsätts 1 000 000 000 kronor.');
  });

  it('marks headings from tags and heading classes', () => {
    const heading = (t: string) => paras.find((p) => p.text === t)?.heading;
    expect(heading('Utskottets överväganden')).toBe(true);
    expect(heading('Anslaget 1:6 Bidrag till folkhälsa och sjukvård')).toBe(true);
    expect(heading('Statens budget inom utgiftsområde 9, punkt 2 (S)')).toBe(true);
    expect(paras.find((p) => p.text.startsWith('Anslaget tillförs'))?.heading).toBe(false);
  });

  it('accepts plain HTML without the XML wrapper', () => {
    expect(parseRiksdagText('<p>Ett&#xa0;stycke</p><p>Två</p>').map((p) => p.text)).toEqual([
      'Ett stycke',
      'Två',
    ]);
  });
});

describe('trailingParties', () => {
  it('reads party codes from a trailing parenthesis', () => {
    expect(trailingParties('Statens budget inom utgiftsområde 9, punkt 2 (S)')).toEqual(['S']);
    expect(trailingParties('Reservation 3 (S, V, MP)')).toEqual(['S', 'V', 'MP']);
    expect(trailingParties('Reservation 4 (C och KD)')).toEqual(['C', 'KD']);
    expect(trailingParties('Utskottets förslag')).toEqual([]);
  });
});

describe('annotateParagraphs', () => {
  const paras = annotateParagraphs(parseRiksdagText(HD01SOU1_TEXT), 'bet');
  const find = (start: string) => paras.find((p) => p.text.startsWith(start))!;

  it('attributes budget anslag text to the government and records the anslag', () => {
    const p = find('Anslaget tillförs');
    expect(p.speaker.kind).toBe('government');
    expect(p.anslag).toBe('Anslaget 1:6 Bidrag till folkhälsa och sjukvård');
  });

  it('attributes motion text to the party and clears the anslag', () => {
    const p = find('Motionärerna anser');
    expect(p.speaker).toMatchObject({ kind: 'motion', parties: ['MP'] });
    expect(p.anslag).toBeNull();
  });

  it('attributes a special statement to its party', () => {
    const p = find('Vidare har regeringen valt att sänka');
    expect(p.speaker).toMatchObject({
      kind: 'special_statement',
      parties: ['S'],
      label: 'Särskilt yttrande (S)',
    });
    expect(p.section).toBe('Statens budget inom utgiftsområde 9, punkt 2 (S)');
  });

  it('ends the dissent at an annex heading', () => {
    expect(find('Förteckning över behandlade förslag').speaker.kind).toBe('other');
  });

  it('defaults by document type', () => {
    const raw = [{ text: 'Regeringen beslutar.', heading: false }];
    expect(annotateParagraphs(raw, 'prop')[0]!.speaker.kind).toBe('government');
    expect(annotateParagraphs(raw, 'sou')[0]!.speaker.kind).toBe('inquiry');
  });
});

describe('createTextFetcher', () => {
  const ok = (body: string) => new Response(body, { status: 200 });
  const complete = '<dokumentstatus><dokument><doktyp>prop</doktyp></dokument></dokumentstatus>';

  it('fetches once, caches, and spaces requests', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const calls: string[] = [];
    const sleeps: number[] = [];
    const fetcher = createTextFetcher({
      cacheDir: dir,
      minIntervalMs: 1000,
      sleep: async (ms) => void sleeps.push(ms),
      fetch: (async (url: string) => {
        calls.push(url);
        return ok(complete);
      }) as unknown as typeof fetch,
    });
    expect(await fetcher('HD01SoU1')).toBe(complete);
    expect(await fetcher('HD01SoU1')).toBe(complete);
    await fetcher('HC01SoU1');
    expect(calls).toEqual([
      'https://data.riksdagen.se/dokument/HD01SoU1.text',
      'https://data.riksdagen.se/dokument/HC01SoU1.text',
    ]);
    expect(sleeps.length).toBeGreaterThan(0);
    expect(readFileSync(join(dir, 'HD01SoU1.xml'), 'utf8')).toBe(complete);
    // Written through a temp file and renamed (hemsida-emv7): no temp file is left behind.
    expect(readdirSync(dir).sort()).toEqual(['HC01SoU1.xml', 'HD01SoU1.xml']);
  });

  it('accepts ids with Swedish letters (FöU) and URL-encodes them', async () => {
    const calls: string[] = [];
    const fetcher = createTextFetcher({
      cacheDir: mkdtempSync(join(tmpdir(), 'rt-')),
      sleep: async () => undefined,
      fetch: (async (url: string) => {
        calls.push(url);
        return ok(complete);
      }) as unknown as typeof fetch,
    });
    expect(await fetcher('HD01FöU1')).toBe(complete);
    expect(calls).toEqual(['https://data.riksdagen.se/dokument/HD01F%C3%B6U1.text']);
  });

  it('returns null on 404 and rejects unsafe ids', async () => {
    const fetcher = createTextFetcher({
      cacheDir: mkdtempSync(join(tmpdir(), 'rt-')),
      sleep: async () => undefined,
      fetch: (async () => new Response('', { status: 404 })) as unknown as typeof fetch,
    });
    expect(await fetcher('NOPE')).toBeNull();
    await expect(fetcher('../x')).rejects.toThrow('Bad dok_id');
  });

  it('does not cache a first fetch that is cut short, and retries it (hemsida-9hji)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const full =
      '<dokumentstatus><dokument><doktyp>bet</doktyp></dokument>' +
      '<dokuppgift><uppgift><kod>rdbeslut</kod><text>beslut</text></uppgift></dokuppgift>' +
      '<dokreferens></dokreferens></dokumentstatus>';
    const truncated = full.slice(0, full.indexOf('<dokreferens>'));
    const bodies = [truncated, full];
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () => ok(bodies.shift()!)) as unknown as typeof fetch,
    });
    expect(await fetcher('HB01UU1')).toBe(full);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(full);
  });

  it('throws and caches nothing when every first fetch is incomplete (hemsida-9hji)', async () => {
    for (const broken of [
      '<dokumentstatus><dokument><doktyp>bet</doktyp></dokument><dokuppgift>',
      '<dokumentstatus></dokumentstatus>',
      '<html>Server Error</html>',
    ]) {
      const dir = mkdtempSync(join(tmpdir(), 'rt-'));
      let calls = 0;
      const fetcher = createTextFetcher({
        cacheDir: dir,
        sleep: async () => undefined,
        fetch: (async () => {
          calls++;
          return ok(broken);
        }) as unknown as typeof fetch,
      });
      await expect(fetcher('HB01UU1')).rejects.toThrow('Incomplete response');
      expect(calls).toBe(3);
      expect(existsSync(join(dir, 'HB01UU1.xml'))).toBe(false);
    }
  });

  it('returns null for an empty body without caching it (hemsida-9hji)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () => ok('')) as unknown as typeof fetch,
    });
    expect(await fetcher('HB01UU1')).toBeNull();
    expect(existsSync(join(dir, 'HB01UU1.xml'))).toBe(false);
  });

  it('caches a plain-text SFS law but not an HTML error page in its place', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const law = 'Lag (2022:66) om ett test\n\nSFS nr:     2022:66\n';
    const fetcher = (body: string) =>
      createTextFetcher({
        cacheDir: dir,
        sleep: async () => undefined,
        fetch: (async () => ok(body)) as unknown as typeof fetch,
      });
    await expect(
      fetcher('<!DOCTYPE html><html>Server Error</html>')('sfs-2022-66'),
    ).rejects.toThrow('Incomplete response');
    expect(existsSync(join(dir, 'sfs-2022-66.xml'))).toBe(false);
    expect(await fetcher(law)('sfs-2022-66')).toBe(law);
    expect(readFileSync(join(dir, 'sfs-2022-66.xml'), 'utf8')).toBe(law);
  });

  it('refetches a cached document when refetchIf says so (hemsida-ber9), then updates the cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const calls: string[] = [];
    let refetchIfCalls = 0;
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async (url: string) => {
        calls.push(url);
        return ok(
          '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id><doktyp>bet</doktyp></dokument>' +
            '<dokuppgift><uppgift><kod>rdbeslut</kod><text>beslut</text></uppgift></dokuppgift></dokumentstatus>',
        );
      }) as unknown as typeof fetch,
      refetchIf: (dokId, cachedXml) => {
        refetchIfCalls++;
        expect(dokId).toBe('HB01UU1');
        expect(cachedXml).toBe('<planned/>');
        return true;
      },
    });
    writeFileSync(join(dir, 'HB01UU1.xml'), '<planned/>');
    const decided =
      '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id><doktyp>bet</doktyp></dokument>' +
      '<dokuppgift><uppgift><kod>rdbeslut</kod><text>beslut</text></uppgift></dokuppgift></dokumentstatus>';
    expect(await fetcher('HB01UU1')).toBe(decided);
    expect(calls).toEqual(['https://data.riksdagen.se/dokument/HB01UU1.text']);
    expect(refetchIfCalls).toBe(1);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(decided);
  });

  it('leaves a cached document alone when refetchIf says it is not stale', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const calls: string[] = [];
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async (url: string) => {
        calls.push(url);
        return ok('<x/>');
      }) as unknown as typeof fetch,
      refetchIf: () => false,
    });
    writeFileSync(join(dir, 'HB01UU1.xml'), '<decided/>');
    expect(await fetcher('HB01UU1')).toBe('<decided/>');
    expect(calls).toEqual([]);
  });

  it('keeps the good cached copy when a refetch comes back empty or malformed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const good = '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id></dokument></dokumentstatus>';
    for (const broken of ['', 'not xml at all']) {
      writeFileSync(join(dir, 'HB01UU1.xml'), good);
      const fetcher = createTextFetcher({
        cacheDir: dir,
        sleep: async () => undefined,
        fetch: (async () => ok(broken)) as unknown as typeof fetch,
        refetchIf: () => true,
      });
      expect(await fetcher('HB01UU1')).toBe(good);
      expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(good);
    }
  });

  it('writes a refetch result that looks like a real document, even over the old cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const good =
      '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id><doktyp>bet</doktyp></dokument></dokumentstatus>';
    const decided =
      '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id><doktyp>bet</doktyp></dokument>' +
      '<dokuppgift><uppgift><kod>rdbeslut</kod><text>beslut</text></uppgift></dokuppgift></dokumentstatus>';
    writeFileSync(join(dir, 'HB01UU1.xml'), good);
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () => ok(decided)) as unknown as typeof fetch,
      refetchIf: () => true,
    });
    expect(await fetcher('HB01UU1')).toBe(decided);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(decided);
  });

  it('keeps the good cached copy when a refetch fails (404 or exhausted 5xx retries)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const good = '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id></dokument></dokumentstatus>';

    writeFileSync(join(dir, 'HB01UU1.xml'), good);
    const notFound = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () => new Response('', { status: 404 })) as unknown as typeof fetch,
      refetchIf: () => true,
    });
    expect(await notFound('HB01UU1')).toBe(good);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(good);

    writeFileSync(join(dir, 'HB01UU1.xml'), good);
    const serverError = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () => new Response('', { status: 503 })) as unknown as typeof fetch,
      refetchIf: () => true,
    });
    expect(await serverError('HB01UU1')).toBe(good);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(good);
  });

  it('keeps the good cached copy when a refetch fails after exhausted network-error retries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const good = '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id></dokument></dokumentstatus>';
    writeFileSync(join(dir, 'HB01UU1.xml'), good);
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () => {
        throw new Error('ECONNRESET');
      }) as unknown as typeof fetch,
      refetchIf: () => true,
    });
    expect(await fetcher('HB01UU1')).toBe(good);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(good);
  });

  it('rejects a refetch truncated inside dokreferens, after rdbeslut but mid-props (hemsida-ber9 round 2)', async () => {
    // `</dokument>` alone is not the end of the document: dokaktivitet, dokuppgift (which carries
    // rdbeslut) and dokreferens (which carries the referens blocks propsHandledBy reads) all come
    // after it. A response cut inside dokreferens, after rdbeslut was already written, would
    // otherwise read as decided but with zero props -- and, once written, never get refetched
    // again, since isUndecidedBet would see the decision and stop asking.
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const good =
      '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id></dokument>' +
      '<dokuppgift><uppgift><kod>rdbeslut</kod><text>beslut</text></uppgift></dokuppgift>' +
      '<dokreferens><referens><referenstyp>behandlar</referenstyp><ref_dok_id>P1</ref_dok_id>' +
      '<ref_dok_typ>prop</ref_dok_typ></referens></dokreferens></dokumentstatus>';
    const truncated =
      '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id></dokument>' +
      '<dokuppgift><uppgift><kod>rdbeslut</kod><text>beslut</text></uppgift></dokuppgift>' +
      '<dokreferens><referens><referenstyp>behandlar</referenstyp><ref_dok_id>P1</ref_dok_id>';
    expect(truncated.includes('</dokument>')).toBe(true);
    expect(truncated.trimEnd().endsWith('</dokumentstatus>')).toBe(false);
    writeFileSync(join(dir, 'HB01UU1.xml'), good);
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () => ok(truncated)) as unknown as typeof fetch,
      refetchIf: () => true,
    });
    expect(await fetcher('HB01UU1')).toBe(good);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(good);
  });

  it('keeps the good cached copy when a refetch response body stream fails mid-read', async () => {
    // `res.text()` can itself reject (e.g. the connection drops after headers) -- this must fall
    // back the same way as a response that fails the completeness check, not throw out of a
    // refetch that found an otherwise-good cached copy.
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const good = '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id></dokument></dokumentstatus>';
    writeFileSync(join(dir, 'HB01UU1.xml'), good);
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () =>
        ({
          ok: true,
          status: 200,
          text: () => Promise.reject(new Error('stream reset')),
        }) as unknown as Response) as unknown as typeof fetch,
      refetchIf: () => true,
    });
    expect(await fetcher('HB01UU1')).toBe(good);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(good);
  });

  it('rejects a refetch that is complete but empty, and keeps the good cached copy (hemsida-iqds)', async () => {
    // `<dokumentstatus></dokumentstatus>` ends in `</dokumentstatus>` (so the old `endsWith` check
    // alone would accept it) but has no `<dokument>` at all, so it must still be rejected: were it
    // written to the cache, `isUndecidedBet` would see no `<dokument>` and return false, so this
    // bet would never be refetched again.
    const dir = mkdtempSync(join(tmpdir(), 'rt-'));
    const good =
      '<dokumentstatus><dokument><dok_id>HB01UU1</dok_id><doktyp>bet</doktyp></dokument></dokumentstatus>';
    const empty = '<dokumentstatus></dokumentstatus>';
    expect(empty.trimEnd().endsWith('</dokumentstatus>')).toBe(true);
    writeFileSync(join(dir, 'HB01UU1.xml'), good);
    const fetcher = createTextFetcher({
      cacheDir: dir,
      sleep: async () => undefined,
      fetch: (async () => ok(empty)) as unknown as typeof fetch,
      refetchIf: () => true,
    });
    expect(await fetcher('HB01UU1')).toBe(good);
    expect(readFileSync(join(dir, 'HB01UU1.xml'), 'utf8')).toBe(good);
  });
});

describe('PDF-to-HTML sections (SOU, Ds, prop)', () => {
  it('extracts top-level ToC entries and skips sub-entries and wrapped lines', () => {
    expect(extractToc(SOU_PDF_TOC)).toEqual([
      { number: null, title: 'Sammanfattning', page: 3 },
      { number: '1', title: 'Författningsförslag', page: 4 },
      { number: '2', title: 'Utredningens uppdrag och arbete', page: 5 },
      { number: '3', title: 'Konsekvenser', page: 6 },
      { number: null, title: 'Bilaga 1 Direktiv', page: 7 },
    ]);
  });

  it('ignores a running header in front of a ToC number (hemsida-dbm)', () => {
    const header = 'Prop. 2021/22:286';
    const row = (cells: string[]) =>
      `<TR>${cells.map((c) => `<TD><A href="#page_6">${c}</A></TD>`).join('')}</TR>\n`;
    const bilaga = '<TR><TD>&nbsp;</TD><TD>&nbsp;</TD><TD><A href="#page_7">';
    expect(SOU_PDF_TOC).toContain(bilaga);
    const toc = SOU_PDF_TOC.replace(
      bilaga,
      row([header, '3.1', 'Samma rätt']) +
        row([`${header} 3.2 Mer om detta`]) +
        row([header, '4', 'Ikraftträdande']) +
        bilaga,
    );
    expect(extractToc(toc).map((e) => `${e.number} ${e.title}`)).toEqual([
      'null Sammanfattning',
      '1 Författningsförslag',
      '2 Utredningens uppdrag och arbete',
      '3 Konsekvenser',
      '4 Ikraftträdande',
      'null Bilaga 1 Direktiv',
    ]);
  });

  it('does not cut a section number out of the running header (hemsida-dbm)', () => {
    const toc = SOU_PDF_TOC.replace('>Sammanfattning ', '>Prop. 2021/22:286 Sammanfattning ');
    expect(toc).not.toBe(SOU_PDF_TOC);
    expect(extractToc(toc)[0]).toEqual({
      number: null,
      title: 'Prop. 2021/22:286 Sammanfattning',
      page: 3,
    });
  });

  it('drops the ToC page and sets section from the ToC, synthesising missing headings', () => {
    const paras = annotateParagraphs(parseRiksdagText(SOU_PDF_TOC), 'sou');
    const sec = (start: string) => paras.find((p) => p.text.startsWith(start))?.section;
    expect(paras.map((p) => p.text)).not.toContain('Innehåll');
    expect(sec('Utredningen föreslår')).toBe('Sammanfattning');
    expect(sec('Härigenom')).toBe('1 Författningsförslag');
    // The real paragraph is the heading: no synthetic duplicate.
    const hs = paras.filter((p) => p.heading && p.text.includes('Författningsförslag'));
    expect(hs).toHaveLength(1);
    expect(hs[0]!.text).toBe('1 Författningsförslag');
    expect(sec('Uppdraget beskrivs')).toBe('2 Utredningens uppdrag och arbete');
    expect(sec('Förslaget kostar')).toBe('3 Konsekvenser');
    expect(sec('Direktivets')).toBe('Bilaga 1 Direktiv');
  });

  it('reads unlinked ToC rows (trailing page number as target), real prop HB03138', () => {
    // Most rows of this real ToC page carry no #page_N link at all; only two (rows
    // "4" and "5") happen to link to page_5, which is enough for the page to be
    // recognised as a ToC page in the first place (hemsida-4pr). A trailing
    // "page_2168" div is appended to the fixture (not part of the real ToC page text)
    // so the real document's own page range includes it, since extractToc now rejects
    // an unlinked row's printed page number past the highest real page_N (hemsida-4pr
    // review round 2).
    expect(extractToc(HB03138_TOC)).toEqual([
      { number: '1', title: 'Förslag till riksdagsbeslut', page: 3 },
      { number: '2', title: 'Ärendet och dess beredning', page: 4 },
      { number: '3', title: 'Bakgrund', page: 4 },
      { number: '4', title: 'Utvecklingen i Republiken Chile', page: 5 },
      { number: '5', title: 'Sverige och Republiken Chile', page: 5 },
      { number: '6', title: 'Ramavtalets innehåll', page: 6 },
      { number: '7', title: 'Godkännande av avtalet', page: 8 },
      { number: '8', title: 'Konsekvenser', page: 9 },
      {
        number: null,
        // The real row's year ("...8 maj 2024.........") loses "2024" here: stripLeaders'
        // trailing-digit strip (meant for a page number glued to the title with no dot
        // leader) also eats a trailing year once the real page-number cell has already
        // been removed. Pre-existing stripLeaders behaviour, out of scope for hemsida-4pr;
        // left as an accepted gap rather than silently asserting it as correct.
        title: 'Utdrag ur protokoll vid regeringssammanträde den 8 maj',
        page: 2168,
      },
    ]);
  });

  it(
    'skips unlinked rows entirely once a linked row proves printed numbers are offset ' +
      '(multi-volume SOU), real excerpt from HCB398/HAB370-style volume 2 ToC',
    () => {
      // "Referenser" and "Bilaga 1/2" are linked (#page_303, #page_347, #page_367) but their
      // PRINTED numbers (975, 1019, 1039) continue a running count from an earlier volume and
      // do not match their own targets. That mismatch means this document's unlinked rows'
      // printed numbers ("Särskilda yttranden ... 953", the unlinked "Bilaga 3/4/5" rows,
      // "Attention ... 1063") cannot be trusted at all, so they must be skipped rather than
      // guessed (hemsida-4pr review round 2: lost sections in multi-volume SOUs).
      expect(extractToc(MULTI_VOLUME_SOU_TOC)).toEqual([
        { number: null, title: 'Referenser', page: 303 },
        { number: null, title: 'Bilaga 1 Kommittédirektiv 2021:29', page: 347 },
        { number: null, title: 'Bilaga 2 Kommittédirektiv 2022:17', page: 367 },
      ]);
    },
  );

  it('does not misread a data table as a ToC (no dot leaders), real excerpt from HAB419', () => {
    // A reactor data table ("Forsmark 1  2928  984  BWR  Forsmarks  1971  1980") happens to
    // sit on a page the heuristic in tocSpans mistakes for the start of a ToC run (the page
    // has 5+ ordinary cross-reference #page_N links in its body text). Its rows end in short
    // numbers just like a real ToC row, but have no dot leaders between "title" and number,
    // so they must not be read as unlinked ToC rows (hemsida-4pr review round 2).
    expect(extractToc(REACTOR_TABLE_FALSE_TOC)).toEqual([]);
  });

  it('rejects an unlinked row whose printed page exceeds the document’s real pages (hemsida-4pr review round 3)', () => {
    // Five linked rows all target page_3 (consistent, so the cross-check's allowUnlinked
    // stays true) and the unlinked sixth row has real dot leaders, so only the out-of-range
    // check (page 500 past the document's real max, page_3) can reject it.
    expect(extractToc(OUT_OF_RANGE_TOC)).toEqual([
      { number: '1', title: 'Inledning', page: 3 },
      { number: '2', title: 'Bakgrund', page: 3 },
      { number: '3', title: 'Metod', page: 3 },
      { number: '4', title: 'Syfte', page: 3 },
      { number: '5', title: 'Nulägesbeskrivning', page: 3 },
    ]);
  });

  it('applies a constant printed-vs-real page offset to unlinked rows (hemsida-40ht)', () => {
    expect(extractToc(offsetToc([1, 3, 5]))).toEqual([
      { number: '1', title: 'Inledning', page: 3 },
      { number: '2', title: 'Bakgrund', page: 5 },
      { number: '3', title: 'Metod', page: 7 },
      { number: '4', title: 'Syfte', page: 9 },
      { number: '5', title: 'Avslutning', page: 11 },
    ]);
  });

  it('skips unlinked rows when linked rows disagree on the offset (hemsida-40ht)', () => {
    expect(extractToc(offsetToc([1, 3, 6])).map((e) => e.number)).toEqual(['1', '2', '3']);
  });

  it('drops a shifted unlinked row whose target page does not show its title (hemsida-40ht)', () => {
    expect(
      extractToc(offsetToc([1, 3, 5], 'Kronologisk förteckning')).map((e) => e.number),
    ).toEqual(['1', '2', '3', '4']);
  });

  it('keeps a linked annex on the page a shifted sub-entry lands on (hemsida-40ht, H903249)', () => {
    const raw = offsetToc([1, 3, 5]).replace(
      '</TABLE>',
      `<TR><TD>5.1</TD><TD>Vårdfrågor ................................</TD><TD>9</TD></TR>
<TR><TD><A href="#page_11">Bilaga 1</A></TD><TD><A href="#page_11">Socialutskottets betänkande</A></TD></TR>
</TABLE>`,
    );
    expect(extractToc(raw).at(-1)).toEqual({
      number: null,
      title: 'Bilaga 1 Socialutskottets betänkande',
      page: 11,
    });
  });

  it('still reads a fully-linked ToC unchanged (regression for hemsida-4pr)', () => {
    expect(extractToc(SOU_PDF_TOC)).toEqual([
      { number: null, title: 'Sammanfattning', page: 3 },
      { number: '1', title: 'Författningsförslag', page: 4 },
      { number: '2', title: 'Utredningens uppdrag och arbete', page: 5 },
      { number: '3', title: 'Konsekvenser', page: 6 },
      { number: null, title: 'Bilaga 1 Direktiv', page: 7 },
    ]);
  });

  it('falls back to numbered and known headings without a ToC', () => {
    expect(extractToc(SOU_PDF_NO_TOC)).toEqual([]);
    const paras = annotateParagraphs(parseRiksdagText(SOU_PDF_NO_TOC), 'sou');
    const sec = (start: string) => paras.find((p) => p.text.startsWith(start))?.section;
    expect(sec('Vi föreslår en ändring')).toBe('Sammanfattning');
    expect(sec('Uppdraget gavs')).toBe('1 Inledning');
    expect(sec('Tidigare')).toBe('2 Bakgrund');
    // "3 miljoner kronor ..." is a sentence, not a heading.
    expect(sec('3 miljoner')).toBe('2 Bakgrund');
    expect(sec('Vi föreslår en höjning')).toBe('3 Förslag');
  });

  it('keeps a body page right after the ToC whose footnote markers link to itself', () => {
    const fn = [1, 2, 3, 4, 5].map((n) => `<A href="#page_3">${n}</A>`).join(' ');
    const html = SOU_PDF_TOC.replace('<DIV id="page_3">', `<DIV id="page_3"><P>Fotnoter ${fn}</P>`);
    const texts = parseRiksdagText(html).map((p) => p.text);
    expect(texts).toContain('Utredningen föreslår en ny lag.');
    expect(texts.some((t) => t.startsWith('Fotnoter'))).toBe(true);
    expect(texts).not.toContain('Innehåll');
  });

  it('matches glued numbers and running headers to the ToC title without duplicates', () => {
    const html = `<DIV id="page_1"><P>x</P></DIV>
<DIV id="page_2"><TABLE>
<TR><TD><A href="#page_3">1</A></TD><TD><A href="#page_3">Inledning ....</A></TD><TD><A href="#page_3">3</A></TD></TR>
<TR><TD><A href="#page_4">2</A></TD><TD><A href="#page_4">Bakgrund ....</A></TD><TD><A href="#page_4">4</A></TD></TR>
<TR><TD><A href="#page_5">3</A></TD><TD><A href="#page_5">Slut ....</A></TD><TD><A href="#page_5">5</A></TD></TR>
</TABLE></DIV>
<DIV id="page_3"><P>1Inledning</P><P>Text ett.</P></DIV>
<DIV id="page_4"><P>Prop. 2023/24:64 2 Bakgrund</P><P>Text två.</P></DIV>
<DIV id="page_5"><P>3 Slut</P><P>Text tre.</P></DIV>`;
    const paras = parseRiksdagText(html);
    expect(paras.filter((p) => p.heading).map((p) => p.text)).toEqual([
      '1Inledning',
      'Prop. 2023/24:64 2 Bakgrund',
      '3 Slut',
    ]);
  });

  it('fallback matches glued numbers and gives up when one heading swallows the text', () => {
    const glued = parseRiksdagText(
      '<DIV id="page_1"><P>Sammanfattning</P><P>a</P><P>1Inledning</P><P>b</P><P>2Bakgrund</P><P>c</P></DIV>',
    );
    expect(glued.filter((p) => p.heading).map((p) => p.text)).toEqual([
      'Sammanfattning',
      '1Inledning',
      '2Bakgrund',
    ]);
    const long = 'Mycket lång brödtext. '.repeat(200);
    const swallowed = parseRiksdagText(
      `<DIV id="page_1"><P>Sammanfattning</P><P>${long}</P><P>Bilaga 1</P><P>kort</P></DIV>`,
    );
    expect(swallowed.some((p) => p.heading)).toBe(false);
  });

  it('drops only the leading run of ToC pages, not later pages with cross-references', () => {
    const links = [3, 4, 5, 6, 7].map((n) => `<A href="#page_${n}">se ${n}</A>`).join(' ');
    const html = `${SOU_PDF_TOC}<DIV id="page_9"><P>Sent kapitel</P><P>${links}</P></DIV>`;
    expect(parseRiksdagText(html).map((p) => p.text)).toContain('Sent kapitel');
  });

  it('does not treat ToC leftovers, footnotes or repeated page headers as headings', () => {
    const paras = parseRiksdagText(`<DIV id="page_1">
<P>Innehåll</P><P>1 Inledning 9</P><P>2 Bakgrund 12</P>
<P>1 Inledning</P><P>Text.</P><P>1 Jfr prop. 2020/21:1.</P><P>1 Jfr prop. 2020/21:1</P>
<P>2 Bakgrund</P><P>Mer text.</P>
<P>Bilaga 1</P><P>Texten.</P><P>Bilaga 1</P><P>Mer.</P>
</DIV>`);
    const heads = paras.filter((p) => p.heading).map((p) => p.text);
    expect(heads).toEqual(['1 Inledning', '2 Bakgrund', 'Bilaga 1']);
  });

  it('leaves non-PDF documents without page divs alone', () => {
    const paras = parseRiksdagText('<p>Sammanfattning</p><p>1 Inledning</p><p>2 Bakgrund</p>');
    expect(paras.some((p) => p.heading)).toBe(false);
  });
});
