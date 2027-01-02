import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { localMeetingSchema, type LocalMeeting } from '../schema/local-meeting';
import { PLACE_LEVELS, placeSchema } from '../schema/place';
import {
  decisionListPaths,
  meetingDescription,
  meetingHeading,
  meetingPagePaths,
  meetingTitle,
  meetingView,
} from './local-meeting-view';
import { itemAnchor, latestDecisions, latestMotions, meetingPath } from './place-page';
import { splitTerms } from './unpublished-terms.mjs';

const dataDir = fileURLToPath(new URL('../data', import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const places = readdirSync(`${dataDir}/places`).map((f) =>
  placeSchema.parse(json(`${dataDir}/places/${f}`)),
);
const terms = splitTerms(dataDir).published.map((t) => t.id);
const meetings: LocalMeeting[] = terms.flatMap((term) => {
  const root = `${dataDir}/${term}/local`;
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => /meetings\/[^/]+\.json$/.test(f))
    .map((f) => localMeetingSchema.parse(json(`${root}/${f}`)));
});
const place = (level: string, slug: string) =>
  places.find((p) => p.level === level && p.slug === slug)!;

describe('anchors', () => {
  it('resolves every link of the lists to an item on a built meeting page', () => {
    const anchors = new Set(
      PLACE_LEVELS.flatMap((level) => meetingPagePaths(places, meetings, level)).flatMap(
        ({ meeting }) => {
          const { decisions, filed } = meetingView(meeting);
          return [...decisions, ...filed].map(
            (i) => `${meetingPath(meeting)}#${itemAnchor(i.paragraph)}`,
          );
        },
      ),
    );
    const linked = PLACE_LEVELS.flatMap((level) =>
      decisionListPaths(places, meetings, level, terms).flatMap((l) => l.decisions),
    ).map((d) => d.path);
    expect(linked.length).toBeGreaterThan(0);
    expect(linked.filter((path) => !anchors.has(path))).toEqual([]);
  });

  it('has a per-party vote and reservations among the pilot places', () => {
    const of = (level: string, slug: string) =>
      latestDecisions(meetings, place(level, slug), '2026-2030', Infinity);
    expect(of('region', 'vastmanland').some((d) => d.votes.length > 0)).toBe(true);
    expect(of('kommun', 'malmo').some((d) => d.reservations.length > 0)).toBe(true);
    expect(of('kommun', 'stockholm').some((d) => !d.result && !d.method)).toBe(true);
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
const vote = {
  detail: 'totals',
  meaning: { yes: null, no: null },
  totals: [33, 23, null, null],
};
const meeting = (items: object[], extra: object = {}) =>
  localMeetingSchema.parse({
    level: 'kommun',
    place: 'malmo',
    term: '2026-2030',
    date: '2026-12-14',
    url: 'https://example.se/m',
    documents: [{ url: 'https://example.se/d.pdf', id: 'd', sha256: 'a'.repeat(64) }],
    items,
    ...extra,
  });

describe('meetingView', () => {
  const view = meetingView(
    meeting([
      item('10', { method: 'vote', votes: [vote] }),
      item('2'),
      item('3', { kind: 'election' }),
      item('4', { kind: 'election', method: 'vote', votes: [vote] }),
      item('5', { kind: 'procedural' }),
      item('6', { kind: 'interpellation' }),
      item('7', { kind: 'motions_filed', outcome: 'not_stated' }),
      item('8', { kind: 'election', reservations: ['M'] }),
    ]),
  );

  it('lists decisions in paragraph order, and an election only with a vote or reservation', () => {
    expect(view.decisions.map((d) => d.paragraph)).toEqual(['2', '4', '8', '10']);
    expect(view.decisions[2]!.reservations).toEqual(['M']);
    expect(view.filed).toEqual([{ paragraph: '7', title: 'Ärende 7' }]);
  });

  it('gives a totals-only vote no party on any side and says so', () => {
    const [totals] = view.decisions.at(-1)!.votes;
    expect(totals!.sides).toEqual([[], [], []]);
    expect(totals!.notes.join(' ')).toContain('hur partierna röstade');
  });

  it('builds no page for a meeting with nothing to list', () => {
    const empty = meeting([item('1', { kind: 'procedural' })]);
    const none = meeting([], { documents: [] });
    expect(meetingPagePaths(places, [empty, none], 'kommun')).toEqual([]);
  });

  it('links an answered motion to its item', () => {
    const answered = meeting([item('8', { kind: 'motion_answer' })]);
    const [motion] = latestMotions(
      [
        {
          level: 'kommun',
          place: 'malmo',
          term: '2026-2030',
          sourceUrl: 'https://example.se/l',
          motions: [
            {
              title: 'Fler bänkar',
              parties: [],
              status: 'answered',
              answer: { date: '2026-12-14', paragraph: '8' },
            },
          ],
        },
      ],
      [answered],
      place('kommun', 'malmo'),
      '2026-2030',
    );
    expect(motion!.path).toBe('kommun/malmo/mote/2026-12-14/#p8');
  });
});

describe('text', () => {
  it('names the council, the place and the date', () => {
    const m = meeting([item('1')]);
    expect(meetingHeading(place('kommun', 'malmo'), m)).toBe(
      'Kommunfullmäktige i Malmö 14 december 2026',
    );
    expect(meetingHeading(place('region', 'gotland'), m)).toBe(
      'Regionfullmäktige på Gotland 14 december 2026',
    );
    expect(meetingDescription(place('kommun', 'malmo'), m)).not.toContain('reserverar');
    expect(meetingTitle(place('kommun', 'malmo'), { ...m, sequence: 2 })).toMatch(/\(möte 2\)$/);
  });
});
