import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { localMeetingSchema, localMotionsSchema } from '../schema/local-meeting';
import { PLACE_LEVELS, placeSchema } from '../schema/place';
import { localPeriodPath, locatePath, isLocal } from './level';
import {
  accessNotice,
  hasPlacePage,
  inPlace,
  latestDecisions,
  latestMotions,
  placeDescription,
  placeHeading,
  placeName,
  placePagePaths,
  seatSplit,
  voteLabel,
} from './place-page';
import { publishedDefaultTerm } from './sitemap-filter.mjs';
import { splitTerms } from './unpublished-terms.mjs';

const dataDir = fileURLToPath(new URL('../data', import.meta.url));
const places = readdirSync(`${dataDir}/places`).map((file) =>
  placeSchema.parse(JSON.parse(readFileSync(`${dataDir}/places/${file}`, 'utf8'))),
);
const terms = splitTerms(dataDir).published.map((t) => t.id);
const current = publishedDefaultTerm(dataDir)!;
const place = (level: string, slug: string) =>
  places.find((p) => p.level === level && p.slug === slug)!;

describe('pages', () => {
  it('builds the pilot places and the marked ones, and no kommun called Gotland', () => {
    const region = placePagePaths(places, 'region', terms, current).overview.map((p) => p.slug);
    const kommun = placePagePaths(places, 'kommun', terms, current).overview.map((p) => p.slug);
    expect(region).toEqual(expect.arrayContaining(['vastmanland', 'skane', 'uppsala', 'gotland']));
    expect(kommun).toEqual(expect.arrayContaining(['stockholm', 'malmo']));
    expect(kommun).not.toContain('gotland');
    expect(kommun).not.toContain('ale');
  });

  it('gives every period link of a place page a page', () => {
    const built = new Set<string>();
    for (const level of PLACE_LEVELS) {
      const { overview, older } = placePagePaths(places, level, terms, current);
      for (const p of overview) built.add(`${level}/${p.slug}/`);
      for (const { place: p, term } of older) built.add(`${level}/${p.slug}/${term}/`);
    }
    expect(terms.length).toBeGreaterThan(1);
    for (const path of built) {
      const location = locatePath(path);
      if (!isLocal(location)) throw new Error(`${path} is not local`);
      for (const term of terms) expect(built).toContain(localPeriodPath(location, term, current));
    }
  });
});

describe('names', () => {
  it('uses the official name for a region and the island for Gotland', () => {
    expect(placeName(place('region', 'skane'))).toBe('Region Skåne');
    expect(inPlace(place('region', 'skane'))).toBe('i Region Skåne');
    expect(inPlace(place('region', 'gotland'))).toBe('på Gotland');
    expect(inPlace(place('kommun', 'malmo'))).toBe('i Malmö');
  });

  it('names what the page has', () => {
    const malmo = place('kommun', 'malmo');
    expect(placeHeading(malmo, { decisions: false, motions: false })).toBe('Så styrs Malmö');
    expect(placeHeading(malmo, { decisions: true, motions: true })).toBe(
      'Beslut och motioner i Malmö',
    );
    expect(placeHeading(malmo, { decisions: false, motions: true })).toBe('Motioner i Malmö');
    expect(placeHeading({ ...malmo, terms: {} }, { decisions: false, motions: false })).toBe(
      'Malmö',
    );
    expect(placeDescription(malmo, { decisions: false, motions: false })).toContain('styr i Malmö');
  });

  it('has a page only where there is something to show', () => {
    expect(hasPlacePage(place('kommun', 'malmo'), current)).toBe(true);
    expect(hasPlacePage(place('kommun', 'ale'), current)).toBe(false);
    // A marked place has a page that says why, even with nothing else on it.
    const botkyrka = place('kommun', 'botkyrka');
    expect(hasPlacePage(botkyrka, current)).toBe(true);
    expect(placeDescription(botkyrka, { decisions: false, motions: false })).not.toContain('styr');
  });
});

describe('accessNotice', () => {
  it('says that a refusing site blocks, with its host and the check date', () => {
    const notice = accessNotice(place('region', 'skane'))!;
    expect(notice.text).toContain(
      'Region Skånes webbplats www.skane.se blockerar automatisk hämtning',
    );
    expect(notice.text).toContain('Vi kontrollerade webbplatsen den 31 december 2026.');
  });

  it('never says that a robots.txt blocks', () => {
    for (const p of places.filter((x) => x.access?.status === 'robots-disallowed')) {
      const notice = accessNotice(p)!;
      expect(`${notice.heading} ${notice.text}`).not.toMatch(/blocker|nekar|stänger/i);
      expect(notice.text).toContain(p.access!.host);
      expect(notice.text).toContain('tillåter inte automatisk hämtning (robots.txt)');
    }
  });

  it('has no local files for a marked place, whose notice says we have none', () => {
    const marked = places.filter((p) => p.access);
    const files = terms.flatMap((t) =>
      marked
        .map((p) => `${dataDir}/${t}/local/${p.level}/${p.slug}`)
        .filter((dir) => existsSync(dir)),
    );
    expect(files).toEqual([]);
  });

  it('says nothing about other places', () => {
    expect(accessNotice(place('kommun', 'malmo'))).toBeUndefined();
  });
});

describe('seatSplit', () => {
  it('splits governing parties from the opposition, by size', () => {
    const p = place('region', 'vastmanland');
    const split = seatSplit(p, p.terms[current]!);
    expect(split.groups.map((g) => [g.label, g.seats])).toEqual([
      ['Styre', 26],
      ['Opposition', 51],
    ]);
    expect(split.groups[0]!.parties.map((x) => x.code)).toEqual(['M', 'KD', 'L']);
    expect(split.sentence).toBe('Styret har 26 av 77 mandat och är i minoritet.');
  });

  it('shows plain seats where who governs is unknown', () => {
    const p = place('region', 'vastmanland');
    const { governing: _, ...record } = p.terms[current]!;
    const split = seatSplit(p, record);
    expect(split.groups.map((g) => [g.label, g.role, g.seats])).toEqual([
      ['Mandat', undefined, 77],
    ]);
    expect(split.sentence).toBeUndefined();
  });
});

const item = (paragraph: string, extra: object = {}) => ({
  paragraph,
  title: `Ärende ${paragraph}`,
  kind: 'decision',
  outcome: 'approved',
  method: 'not_stated',
  votes: [],
  reservations: [],
  ...extra,
});
const meeting = (date: string, items: object[]) =>
  localMeetingSchema.parse({
    level: 'kommun',
    place: 'malmo',
    term: '2026-2030',
    date,
    url: 'https://example.se/m',
    documents: [{ url: 'https://example.se/d.pdf', id: 'd', sha256: 'a'.repeat(64) }],
    items,
  });
const meetings = [
  meeting('2026-11-01', [item('3')]),
  meeting('2026-12-01', [
    item('10', {
      method: 'vote',
      votes: [
        {
          detail: 'per_party',
          meaning: { yes: 'styrets förslag', no: null },
          totals: [30, 20, null, null],
          parties: { S: [30, 0, null, null], M: [0, 20, null, null] },
        },
      ],
      reservations: ['M'],
    }),
    item('2', { method: 'no_vote', outcome: 'not_stated' }),
    item('4', { kind: 'election' }),
    item('5', { kind: 'procedural' }),
  ]),
];

describe('latestDecisions', () => {
  const decisions = latestDecisions(meetings, place('kommun', 'malmo'), '2026-2030');

  it('is newest first and leaves out elections and procedure', () => {
    expect(decisions.map((d) => d.title)).toEqual(['Ärende 2', 'Ärende 10', 'Ärende 3']);
    expect(latestDecisions(meetings, place('kommun', 'malmo'), '2026-2030', 1)).toHaveLength(1);
    expect(latestDecisions(meetings, place('kommun', 'stockholm'), '2026-2030')).toEqual([]);
  });

  it('claims no more than the minutes say', () => {
    const [noVote, voted, silent] = decisions;
    expect(noVote).toMatchObject({ result: undefined, method: 'Utan omröstning' });
    expect(silent).toMatchObject({ result: 'Fullmäktige säger ja', method: undefined });
    expect(voted!.votes[0]).toEqual({
      totals: [30, 20, null, null],
      sides: [['S'], ['M'], []],
      notes: ['Ja: styrets förslag', 'Vi har ingen uppgift om hur många som avstår.'],
    });
    expect(voteLabel(voted!.votes[0]!.totals)).toBe('30 ja, 20 nej');
    expect(voted!.reservations).toEqual(['M']);
  });
});

describe('members without a party', () => {
  it('are named in a note when they voted', () => {
    const [decision] = latestDecisions(
      [
        meeting('2026-12-02', [
          item('1', {
            method: 'vote',
            votes: [
              {
                detail: 'per_party',
                meaning: { yes: null, no: null },
                totals: [31, 20, 0, 0],
                parties: { S: [30, 0, 0, 0], M: [0, 20, 0, 0] },
                other: [1, 0, 0, 0],
              },
            ],
          }),
        ]),
      ],
      place('kommun', 'malmo'),
      '2026-2030',
    );
    expect(decision!.votes[0]!.notes).toEqual([
      'Vi har inte kunnat läsa vad omröstningen gällde.',
      'Siffrorna omfattar även ledamöter utan parti.',
    ]);
  });
});

describe('vote notes', () => {
  const notes = (vote: object) =>
    latestDecisions(
      [
        meeting('2026-12-03', [
          item('1', {
            method: 'vote',
            votes: [{ meaning: { yes: null, no: null }, ...vote }],
          }),
        ]),
      ],
      place('kommun', 'malmo'),
      '2026-2030',
    )[0]!.votes[0]!.notes;
  const parties = { S: [30, 0, 0, 0], M: [0, 20, 0, 0] };
  const unread = 'Vi har inte kunnat läsa vad omröstningen gällde.';

  it('says that a vote without wording may be about something else', () => {
    expect(notes({ detail: 'per_party', totals: [30, 20, 0, 0], parties })).toEqual([unread]);
    const meaning = { yes: 'avslå tillägget', no: 'bifalla tillägget' };
    expect(notes({ detail: 'per_party', totals: [30, 20, 0, 0], parties, meaning })).toEqual([
      'Ja: avslå tillägget',
      'Nej: bifalla tillägget',
    ]);
  });

  it('says once for a whole item that none of its votes has wording', () => {
    const vote = (meaning: { yes: string | null; no: string | null }) => ({
      detail: 'per_party',
      meaning,
      totals: [30, 20, 0, 0],
      parties,
    });
    const row = (...votes: object[]) =>
      latestDecisions(
        [meeting('2026-12-03', [item('1', { method: 'vote', votes })])],
        place('kommun', 'malmo'),
        '2026-2030',
      )[0]!;
    const none = vote({ yes: null, no: null });
    const some = vote({ yes: 'bifalla tillägget', no: null });

    const two = row(none, none);
    expect(two.votesNote).toBe('Vi har inte kunnat läsa vad de två omröstningarna gällde.');
    expect(two.votes.map((v) => v.notes)).toEqual([[], []]);
    expect(row(...Array<object>(40).fill(none)).votesNote).toBe(
      'Vi har inte kunnat läsa vad de 40 omröstningarna gällde.',
    );

    expect(row(none).votesNote).toBeUndefined();
    const mixed = row(some, none);
    expect(mixed.votesNote).toBeUndefined();
    expect(mixed.votes.map((v) => v.notes)).toEqual([['Ja: bifalla tillägget'], [unread]]);
  });

  it('says nothing about abstentions when there were none', () => {
    expect(notes({ detail: 'totals', totals: [30, 20, 0, 0] })).toEqual([
      unread,
      'Vi har ingen uppgift om hur partierna röstade.',
    ]);
  });

  it('says nothing about members without a party who were only absent', () => {
    expect(
      notes({ detail: 'per_party', totals: [30, 20, 0, 1], parties, other: [0, 0, 0, 1] }),
    ).toEqual([unread]);
  });

  it('puts an unknown party split and abstain count in one sentence', () => {
    expect(notes({ detail: 'totals', totals: [30, 20, null, null] })).toEqual([
      unread,
      'Vi har ingen uppgift om hur partierna röstade eller hur många som avstod.',
    ]);
  });
});

describe('latestMotions', () => {
  it('reads an answer from the meeting item it points to', () => {
    const list = localMotionsSchema.parse({
      level: 'kommun',
      place: 'malmo',
      term: '2026-2030',
      sourceUrl: 'https://example.se/motioner',
      motions: [
        { title: 'Öppen', parties: [], status: 'open' },
        {
          title: 'Besvarad',
          parties: ['V'],
          filed: '2026-11-02',
          status: 'answered',
          answer: { date: '2026-11-01', paragraph: '3' },
        },
      ],
    });
    expect(latestMotions([list], meetings, place('kommun', 'malmo'), '2026-2030')).toEqual([
      {
        title: 'Besvarad',
        filed: '2026-11-02',
        status: 'Fullmäktige säger ja',
        tone: 'yes',
        parties: ['V'],
        path: 'kommun/malmo/mote/2026-11-01/#p3',
      },
      { title: 'Öppen', filed: undefined, status: 'Väntar på svar', tone: 'neutral', parties: [] },
    ]);
  });
});
