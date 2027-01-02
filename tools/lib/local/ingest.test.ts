/** The ingest over a pretend site: no network, and the PDF parser replaced by a line format. */
import {
  existsSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFetchSession } from './fetch.ts';
import { ingestPlace, termOfDate, type IngestOptions } from './ingest.ts';
import { parseMinutes } from './protocol/parse.ts';
import { minutesProfile } from './protocol/profile.ts';
import type { ParseResult } from './protocol/types.ts';
import { selectPlaces, type SourceConfig } from './source-config.ts';

const HOST = 'https://meetings.example.se';
const COUNCIL = `${HOST}/committees/kf`;

const config: SourceConfig = {
  level: 'kommun',
  slug: 'malmo',
  adapter: 'meetingplus',
  hosts: [{ host: 'meetings.example.se', schedule: 'allowed', reason: 'x', robotsRead: null }],
  start: [COUNCIL],
};

/** `§ 5 approved` per line of a pretend PDF. */
const parsePdf = (bytes: Uint8Array): ParseResult => {
  const items = Buffer.from(bytes)
    .toString('utf8')
    .split('\n')
    .flatMap((line) => {
      const [, paragraph, outcome, party] = /^§ (\d+) (\w+)(?: (\w+))?$/.exec(line) ?? [];
      if (!paragraph) return [];
      return [
        {
          paragraph,
          title: `Ärende ${paragraph}`,
          kind: 'decision' as const,
          outcome: outcome as 'approved' | 'not_stated',
          method: 'not_stated' as const,
          votes: [],
          reservations: party ? [party] : [],
        },
      ];
    });
  return {
    items,
    warnings: [],
    counts: { items: items.length, outcomeOther: 0, outcomeNotStated: 0, votes: 0 },
  };
};

const list = (...meetings: [slug: string, date: string][]) =>
  meetings.map(([slug, date]) => `<a href="/committees/kf/${slug}">${date} 18:00</a>`).join('\n');

const meetingPage = (slug: string, ...documents: string[]) =>
  `<div id="protocolTabContent">${documents
    .map((d) => `<a href="${COUNCIL}/${slug}/protocol/${d}?downloadMode=open">${d}</a>`)
    .join('')}<a id="downloadAllFromProtocol" href="/api/x">Allt</a></div>`;

const pdf = (...lines: string[]) => `%PDF-1.7\n${lines.join('\n')}`;

let root: string;
let site: Record<string, string>;
let asked: string[];

const fetchImpl = (async (input: string | URL | Request) => {
  const url = new URL(input as string);
  const path = url.pathname;
  if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /admin\n');
  asked.push(path);
  const body = site[path];
  return body === undefined ? new Response('no', { status: 404 }) : new Response(body);
}) as typeof fetch;

/** A run as in Actions: nothing cached unless `cache` is shared. */
function run(
  extra: Partial<IngestOptions> = {},
  cache = mkdtempSync(join(root, 'cache-')),
  place = config,
) {
  asked = [];
  const session = createFetchSession({
    mode: 'scheduled',
    cacheDir: cache,
    offline: extra.offline,
    fetchImpl,
    sleep: async () => {},
    env: {},
  });
  return ingestPlace(place, {
    root,
    term: '2026-2030',
    today: '2026-12-01',
    session,
    parsePdf,
    ...extra,
  });
}

const dir = () => join(root, 'src/data/2026-2030/local/kommun/malmo/meetings');
const stored = (name: string) => JSON.parse(readFileSync(join(dir(), `${name}.json`), 'utf8'));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ingest-test-'));
  mkdirSync(join(root, 'src/data/places'), { recursive: true });
  cpSync(
    fileURLToPath(new URL('../../../src/data/places/kommun-malmo.json', import.meta.url)),
    join(root, 'src/data/places/kommun-malmo.json'),
  );
  site = {
    '/committees/kf': list(
      ['mote-2027-02-04', '2027-02-04'],
      ['mote-2026-11-25', '2026-11-25'],
      ['mote-2026-09-24', '2026-09-24'],
    ),
    '/committees/kf/mote-2026-11-25': meetingPage('mote-2026-11-25', 'omedelbar', 'protokoll'),
    '/committees/kf/mote-2026-11-25/protocol/omedelbar': pdf('§ 2 approved'),
    '/committees/kf/mote-2026-11-25/protocol/protokoll': pdf(
      '§ 1 approved',
      '§ 2 not_stated',
      '§ 3 approved',
    ),
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the local ingest', () => {
  it('writes one file for split minutes, each paragraph once', async () => {
    const result = await run();
    expect(result.written).toEqual([
      'src/data/2026-2030/local/kommun/malmo/meetings/2026-11-25.json',
    ]);
    const file = stored('2026-11-25');
    expect(file.items.map((i: { paragraph: string }) => i.paragraph)).toEqual(['1', '2', '3']);
    expect(file.items[1].outcome).toBe('approved');
    expect(file.documents.map((d: { id: string }) => d.id)).toEqual(['omedelbar', 'protokoll']);
    // The upcoming meeting and the one from the last term are not asked for.
    expect(asked.filter((p) => /2027|2026-09/.test(p))).toEqual([]);
  });

  it('writes nothing of a place with a party its record does not have', async () => {
    site['/committees/kf'] = list(
      ['mote-2026-11-04', '2026-11-04'],
      ['mote-2026-11-25', '2026-11-25'],
    );
    site['/committees/kf/mote-2026-11-04'] = meetingPage('mote-2026-11-04', 'protokoll');
    site['/committees/kf/mote-2026-11-04/protocol/protokoll'] = pdf('§ 1 approved');
    site['/committees/kf/mote-2026-11-25/protocol/protokoll'] = pdf('§ 3 approved Zz');
    const result = await run();
    expect(result.leftOut).toBe('a meeting names a party the place record does not have: Zz');
    expect(result).toMatchObject({ written: [], bytesWritten: 0, failures: [] });
    expect(result.warnings.map((w) => w.code)).toContain('unknown_party');
    // The good meeting is held back with the bad one.
    expect(existsSync(dir())).toBe(false);
  });

  it('is a no-op on a rerun with an empty cache', async () => {
    await run();
    const before = readFileSync(join(dir(), '2026-11-25.json'), 'utf8');
    const again = await run();
    expect(again).toMatchObject({ written: [], unchanged: 1, failures: [] });
    expect(readFileSync(join(dir(), '2026-11-25.json'), 'utf8')).toBe(before);
  });

  it('updates the file when the minutes are corrected', async () => {
    await run();
    const before = stored('2026-11-25').documents;
    site['/committees/kf/mote-2026-11-25/protocol/protokoll'] = pdf('§ 1 approved', '§ 3 rejected');
    const result = await run();
    expect(result.written).toHaveLength(1);
    const { documents } = stored('2026-11-25');
    expect(documents[1].id).toBe('protokoll');
    expect(documents[1].sha256).not.toBe(before[1].sha256);
    expect(documents[0].sha256).toBe(before[0].sha256);
  });

  it('does not ask for an old stored meeting again unless rechecking', async () => {
    await run();
    const later = await run({ today: '2027-03-01' });
    expect(later.notRechecked).toBe(1);
    expect(asked).not.toContain('/committees/kf/mote-2026-11-25');
    const rechecked = await run({ today: '2027-03-01', recheck: true });
    expect(rechecked.unchanged).toBe(1);
    expect(asked).toContain('/committees/kf/mote-2026-11-25');
  });

  it('never deletes: minutes that disappear leave the file', async () => {
    await run();
    site['/committees/kf/mote-2026-11-25'] = meetingPage('mote-2026-11-25');
    const result = await run();
    expect(result.warnings.map((w) => w.code)).toEqual(['documents_gone']);
    expect(readdirSync(dir())).toEqual(['2026-11-25.json']);
  });

  it('numbers a second meeting of a day and keeps the numbers', async () => {
    site['/committees/kf'] = list(
      ['mote-2026-11-25-1', '2026-11-25'],
      ['mote-2026-11-25-2', '2026-11-25'],
    );
    for (const slug of ['mote-2026-11-25-1', 'mote-2026-11-25-2']) {
      site[`/committees/kf/${slug}`] = meetingPage(slug, 'protokoll');
      site[`/committees/kf/${slug}/protocol/protokoll`] = pdf(`§ 1 approved`, slug);
    }
    await run();
    expect(stored('2026-11-25').url).toBe(`${COUNCIL}/mote-2026-11-25-1`);
    expect(stored('2026-11-25-2').url).toBe(`${COUNCIL}/mote-2026-11-25-2`);
    expect((await run()).written).toEqual([]);
  });

  it('keeps the file of a meeting whose page was renamed', async () => {
    await run();
    site['/committees/kf'] = list(['extra-mote', '2026-11-25']);
    site['/committees/kf/extra-mote'] = meetingPage('extra-mote', 'omedelbar', 'protokoll');
    for (const d of ['omedelbar', 'protokoll']) {
      site[`/committees/kf/extra-mote/protocol/${d}`] =
        site[`/committees/kf/mote-2026-11-25/protocol/${d}`]!;
    }
    await run();
    expect(readdirSync(dir())).toEqual(['2026-11-25.json']);
    expect(stored('2026-11-25').url).toBe(`${COUNCIL}/extra-mote`);
  });

  const file = () => readFileSync(join(dir(), '2026-11-25.json'), 'utf8');
  const parts = '/committees/kf/mote-2026-11-25/protocol';

  it('never empties a stored meeting, even with removal allowed', async () => {
    await run();
    const before = file();
    site[`${parts}/omedelbar`] = pdf('scanned');
    site[`${parts}/protokoll`] = pdf('scanned');
    const result = await run({ allowRemoval: true });
    expect(result.failures.map((f) => f.kind)).toEqual(['parse']);
    expect(file()).toBe(before);
  });

  it.each([
    [
      'a part is no longer listed',
      () => {
        site['/committees/kf/mote-2026-11-25'] = meetingPage('mote-2026-11-25', 'omedelbar');
      },
      ['1', '3'],
    ],
    [
      'a correction is read short',
      () => {
        site[`${parts}/protokoll`] = pdf('§ 1 approved');
      },
      ['3'],
    ],
  ])('keeps stored paragraphs when %s, unless removal is allowed', async (_, change, lost) => {
    await run();
    const before = file();
    change();
    const kept = await run();
    expect(kept.written).toEqual([]);
    expect(kept.warnings.map((w) => [w.code, w.paragraph])).toEqual(
      lost.map((p) => ['paragraph_lost_kept', p]),
    );
    expect(file()).toBe(before);
    const allowed = await run({ allowRemoval: true });
    expect(allowed.written).toHaveLength(1);
    expect(allowed.warnings.filter((w) => w.code === 'paragraph_removed')).toHaveLength(
      lost.length,
    );
  });

  it('warns when a document is replaced under another name', async () => {
    await run();
    site['/committees/kf/mote-2026-11-25'] = meetingPage('mote-2026-11-25', 'signerat-protokoll');
    site[`${parts}/signerat-protokoll`] = pdf('§ 1 approved', '§ 2 approved', '§ 3 approved');
    const result = await run();
    expect(result.written).toHaveLength(1);
    expect(result.warnings.map((w) => [w.code, w.document])).toEqual([
      ['document_replaced', 'omedelbar'],
      ['document_replaced', 'protokoll'],
    ]);
  });

  it('neither stores nor reports a link that may name a person', async () => {
    const slug = 'protokollsutdrag-avsagelse-anna-anderssonpdf';
    site['/committees/kf/mote-2026-11-25'] = meetingPage('mote-2026-11-25', slug);
    site[`${parts}/${slug}`] = pdf('§ 1 approved');
    const result = await run();
    expect(result.warnings.map((w) => w.code)).toEqual(['name_withheld']);
    const { documents } = stored('2026-11-25');
    expect(documents[0].url).toBe(`${COUNCIL}/mote-2026-11-25`);
    expect(documents[0].id).toMatch(/^dokument-[0-9a-f]{12}$/);
    expect(file() + JSON.stringify(result)).not.toContain('andersson');
    expect((await run()).written).toEqual([]);

    delete site[`${parts}/${slug}`];
    const failed = await run({ recheck: true });
    expect(failed.failures.map((f) => f.url)).toEqual([`${COUNCIL}/mote-2026-11-25`]);
    expect(JSON.stringify(failed)).not.toContain('andersson');
  });

  it('writes and asks nothing for a meeting page whose link may name a person', async () => {
    site['/committees/kf'] = list(['avsked-anna-andersson', '2026-11-25']);
    const result = await run();
    expect(result.written).toEqual([]);
    expect(asked).toEqual(['/committees/kf']);
    expect(result.warnings).toEqual([
      { meeting: COUNCIL, date: '2026-11-25', code: 'meeting_withheld' },
    ]);
  });

  it('names the meeting page, not a link to a host outside the config', async () => {
    site['/committees/kf/mote-2026-11-25'] =
      '<div id="protocolTabContent"><a href="https://relay.example.net/a/protocol/protokoll">' +
      'Protokoll</a><a id="downloadAllFromProtocol" href="/x">Allt</a></div>';
    const result = await run();
    expect(result.failures.map((f) => f.url)).toEqual([`${COUNCIL}/mote-2026-11-25`]);
    expect(JSON.stringify(result)).not.toContain('relay');
  });

  it('keeps two listed meetings that share their minutes apart', async () => {
    site['/committees/kf'] = list(
      ['mote-2026-11-25-1', '2026-11-25'],
      ['mote-2026-11-25-2', '2026-11-25'],
    );
    for (const slug of ['mote-2026-11-25-1', 'mote-2026-11-25-2']) {
      site[`/committees/kf/${slug}`] = meetingPage(slug, 'protokoll');
      site[`/committees/kf/${slug}/protocol/protokoll`] = pdf('§ 1 approved');
    }
    await run();
    expect(readdirSync(dir())).toEqual(['2026-11-25-2.json', '2026-11-25.json']);
    expect(stored('2026-11-25').url).toBe(`${COUNCIL}/mote-2026-11-25-1`);
    expect(await run()).toMatchObject({ written: [], unchanged: 2 });
  });

  it('writes nothing for minutes that are not a PDF or could not be fetched', async () => {
    site['/committees/kf/mote-2026-11-25/protocol/omedelbar'] = 'PK\x03\x04 a zip';
    const zip = await run();
    expect(zip.written).toEqual([]);
    expect(zip.failures[0]!.detail).toBe('expected a PDF, got zip');
    delete site['/committees/kf/mote-2026-11-25/protocol/omedelbar'];
    expect((await run()).failures[0]!.detail).toBe('HTTP 404');
  });

  it('lists a held meeting without minutes and writes nothing in a dry run', async () => {
    site['/committees/kf'] += list(['mote-2026-11-30', '2026-11-30']);
    site['/committees/kf/mote-2026-11-30'] = meetingPage('mote-2026-11-30');
    const result = await run({ dryRun: true });
    expect(result.noMinutes).toEqual([`${COUNCIL}/mote-2026-11-30`]);
    expect(result.written).toHaveLength(1);
    expect(() => readdirSync(dir())).toThrow();
  });

  it('reads the cache only when offline', async () => {
    const cache = join(root, 'shared-cache');
    mkdirSync(cache);
    await run({}, cache);
    const result = await run({ offline: true }, cache);
    expect(asked).toEqual([]);
    expect(result).toMatchObject({ unchanged: 1, requests: 0, failures: [] });
  });

  it('asks nothing of a place marked as not fetched', async () => {
    const file = join(root, 'src/data/places/kommun-malmo.json');
    const record = JSON.parse(readFileSync(file, 'utf8'));
    record.access = { status: 'refused', host: 'meetings.example.se', checked: '2027-01-01' };
    writeFileSync(file, JSON.stringify(record));
    const result = await run();
    expect(result.skipped).toBe('not fetched (refused)');
    expect(asked).toEqual([]);
  });

  it('reports a stop and keeps going no further', async () => {
    site['/committees/kf'] = '<html><head><title>Just a moment</title></head></html>';
    const result = await run();
    expect(result.stopped?.reason).toBe('challenge');
    expect(result.written).toEqual([]);
  });

  it('is not run on a schedule for a host that has to be asked first', () => {
    const askFirst = {
      ...config,
      hosts: [{ ...config.hosts[0]!, schedule: 'ask-first' as const }],
    };
    const { selected, skipped } = selectPlaces([askFirst], { mode: 'scheduled' });
    expect(selected).toEqual([]);
    expect(skipped[0]!.reason).toContain('ask-first');
  });
});

it('dates a term from 15 October of an election year', () => {
  expect(termOfDate('2026-10-14')).toBe('2022-2026');
  expect(termOfDate('2026-10-15')).toBe('2026-2030');
  expect(termOfDate('2030-10-14')).toBe('2026-2030');
});

describe('a worse reading of a stored paragraph, with the real minutes parser', () => {
  const pages = readFileSync(
    new URL('protocol/fixtures/vastmanland.txt', import.meta.url),
    'utf8',
  ).split('\f');
  const text = pages.join('\f');
  const appendix = text.indexOf('Voteringsbilaga');
  /** The minutes with § 12 as a reference only, and no appendix. */
  const stub = `${text.slice(0, text.indexOf('§12 '))}§12 Medborgarförslag om avgiftsfri kollektivtrafik
 RV250002
Beslut
Se separat protokoll.
`;
  const vastmanland: SourceConfig = { ...config, level: 'region', slug: 'vastmanland' };
  const parts = '/committees/kf/mote-2026-11-25/protocol';
  const meeting = () =>
    join(root, 'src/data/2026-2030/local/region/vastmanland/meetings/2026-11-25.json');
  const serve = (documents: Record<string, string>) => {
    site['/committees/kf/mote-2026-11-25'] = meetingPage(
      'mote-2026-11-25',
      ...Object.keys(documents),
    );
    for (const [name, body] of Object.entries(documents)) {
      site[`${parts}/${name}`] = `%PDF-1.7\f${body}`;
    }
  };
  const read = (extra: Partial<IngestOptions> = {}) =>
    run(
      {
        parsePdf: (bytes) =>
          parseMinutes(
            { pages: Buffer.from(bytes).toString('utf8').split('\f').slice(1) },
            minutesProfile('region/vastmanland'),
          ),
        ...extra,
      },
      undefined,
      vastmanland,
    );

  beforeEach(() => {
    cpSync(
      fileURLToPath(new URL('../../../src/data/places/region-vastmanland.json', import.meta.url)),
      join(root, 'src/data/places/region-vastmanland.json'),
    );
  });

  it.each([
    [
      'the vote appendix of a signed copy has no text',
      { protokoll: text },
      { 'signerat-protokoll': text.slice(0, appendix) },
    ],
    [
      'the part for § 12 is no longer listed',
      { 'protokoll-paragraf-12': text, protokoll: stub },
      { protokoll: stub },
    ],
    ['a correction holds § 12 as a stub', { protokoll: text }, { protokoll: stub }],
  ])('keeps the file when %s', async (_, first, then) => {
    serve(first);
    await read();
    const before = readFileSync(meeting(), 'utf8');
    const held = JSON.parse(before).items.find((i: { paragraph: string }) => i.paragraph === '12');
    expect(held.votes[0].detail).toBe('per_party');
    serve(then);
    for (let i = 0; i < 2; i++) {
      const kept = await read();
      expect(kept.written).toEqual([]);
      expect(kept.warnings).toContainEqual({
        meeting: `${COUNCIL}/mote-2026-11-25`,
        paragraph: '12',
        code: 'paragraph_weaker_kept',
      });
      expect(readFileSync(meeting(), 'utf8')).toBe(before);
    }
    const allowed = await read({ allowRemoval: true });
    expect(allowed.written).toHaveLength(1);
    expect(allowed.warnings.map((w) => w.code)).toContain('paragraph_weakened');
  });
});

it('writes a changed reading that is as full as the stored one', async () => {
  await run();
  site['/committees/kf/mote-2026-11-25/protocol/protokoll'] = pdf(
    '§ 1 rejected',
    '§ 2 not_stated',
    '§ 3 approved',
  );
  const result = await run();
  expect(result.written).toHaveLength(1);
  expect(stored('2026-11-25').items[0].outcome).toBe('rejected');
});

describe('a list that links the minutes itself', () => {
  const LIST = `${HOST}/kf.html`;
  const listed: SourceConfig = { ...config, adapter: 'sitevision', start: [LIST] };
  const name = '2026-11-25 Kommunfullmäktige.pdf';
  const path = `/download/18.0123456789abcdef/1793354007065/${encodeURIComponent(name)}`;

  it('stores the meeting under the list and its date, and fetches no meeting page', async () => {
    const files = [{ name, url: `${HOST}${path}` }];
    site = {
      '/kf.html': `<script>AppRegistry.registerInitialState('12.1',${JSON.stringify({ files })});</script>`,
      [path]: pdf('§ 1 approved'),
    };
    const cache = mkdtempSync(join(root, 'cache-'));
    const result = await run({}, cache, listed);
    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(asked).toEqual(['/kf.html', path]);
    expect(stored('2026-11-25').url).toBe(`${LIST}#2026-11-25`);
    expect((await run({}, cache, listed)).unchanged).toBe(1);
  });

  it('reports a file of the council that it does not understand, by its date alone', async () => {
    const files = [
      { name, url: `${HOST}${path}` },
      { name: '2026-11-25 Kommunfullmäktige extra.pdf', url: `${HOST}${path}x` },
    ];
    site = {
      '/kf.html': `<script>AppRegistry.registerInitialState('12.1',${JSON.stringify({ files })});</script>`,
      [path]: pdf('§ 1 approved'),
    };
    const result = await run({}, mkdtempSync(join(root, 'cache-')), listed);
    expect(result.warnings).toEqual([
      { meeting: LIST, date: '2026-11-25', code: 'file_not_understood' },
    ]);
    expect(result.written).toHaveLength(1);
  });
});

describe('a meeting with minutes on two pages', () => {
  const ORIGIN = 'https://www4.goteborg.se';
  const DB = '/prod/Intraservice/Namndhandlingar/SamrumPortal.nsf';
  const [VIEW, NOW, FULL] = ['a', 'b', 'c'].map((c) => c.repeat(32));
  const LIST = `${ORIGIN}${DB}/${VIEW}?OpenView`;
  const town: SourceConfig = {
    ...config,
    adapter: 'goteborg',
    hosts: [{ host: 'www4.goteborg.se', schedule: 'allowed', reason: 'x', robotsRead: null }],
    start: [LIST],
  };
  const category = (v: string) => `<tr><td><img alt="Show details for ${v}"></td></tr>`;
  const page = (id: string) => `${DB}/${VIEW}/${id}!OpenDocument`;
  const row = (id: string, title: string) => `<tr><td><a href="${page(id)}">${title}</a></td></tr>`;
  const file = (id: string) => `${DB}/${id.toUpperCase()}/$File/protokoll.pdf`;
  const link = (id: string) => `<a href="${file(id)}?OpenElement">x</a>`;

  it('reads the further page into the same meeting, but not without the minutes', async () => {
    site = {
      [`${DB}/${VIEW}`]: [
        category('2026-11-25'),
        category('Protokoll'),
        row(NOW!, 'omedelbar justering'),
        row(FULL!, 'protokoll'),
      ].join(''),
      [page(NOW!)]: link(NOW!),
      [page(FULL!)]: link(FULL!),
      [file(NOW!)]: pdf('§ 1 approved'),
      [file(FULL!)]: pdf('§ 2 approved'),
    };
    const result = await run({}, mkdtempSync(join(root, 'cache-')), town);
    expect(result.failures).toEqual([]);
    expect(stored('2026-11-25').items.map((i: { paragraph: string }) => i.paragraph)).toEqual([
      '1',
      '2',
    ]);
    site[page(FULL!)] = '';
    await run({}, mkdtempSync(join(root, 'cache-')), town);
    expect(asked).not.toContain(page(NOW!));
  });
});
