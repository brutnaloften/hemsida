import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { localMeetingSchema, type LocalMeeting } from '../schema/local-meeting';
import { placeSchema } from '../schema/place';
import { kommunGroups, placesWithData, regionEntries, WITH_DATA_LIMIT } from './place-picker';

const dir = fileURLToPath(new URL('../data/places', import.meta.url));
const places = readdirSync(dir).map((file) =>
  placeSchema.parse(JSON.parse(readFileSync(`${dir}/${file}`, 'utf8'))),
);
const TERM = '2026-2030';

describe('regionEntries', () => {
  const regions = regionEntries(places, TERM);

  it('lists the 21 regions, all with a page', () => {
    expect(regions).toHaveLength(21);
    expect(regions.every((r) => r.path)).toBe(true);
    expect(regions.find((r) => r.path === 'region/gotland/')?.name).toBe('Region Gotland');
  });

  it('says blocked only of the host that refuses us', () => {
    const reason = (name: string) => regions.find((r) => r.name === name)?.reason;
    expect(reason('Region Skåne')).toContain('blockerar automatisk hämtning');
    expect(reason('Region Uppsala')).toContain('tillåter inte automatisk hämtning');
    expect(reason('Region Uppsala')).not.toContain('blockerar');
    expect(reason('Region Halland')).toBeUndefined();
  });
});

describe('kommunGroups', () => {
  const groups = kommunGroups(places, TERM);
  const all = groups.flatMap((g) => g.kommuner);

  it('lists the 290 kommuner under the 21 regions', () => {
    expect(groups).toHaveLength(21);
    expect(all).toHaveLength(290);
  });

  it('leads Gotland to the region page', () => {
    expect(groups.find((g) => g.region === 'Gotland')?.kommuner).toEqual([
      { name: 'Gotland', path: 'region/gotland/', reason: undefined },
    ]);
  });

  it('links a marked kommun to its page and leaves one without anything as text', () => {
    expect(all.find((k) => k.name === 'Botkyrka')).toMatchObject({
      path: 'kommun/botkyrka/',
      reason: expect.any(String),
    });
    expect(all.find((k) => k.name === 'Ale')?.path).toBeUndefined();
  });
});

describe('placesWithData', () => {
  const meeting = (slug: string): LocalMeeting =>
    localMeetingSchema.parse({
      level: 'kommun',
      place: slug,
      term: TERM,
      date: '2026-11-01',
      url: 'https://example.se/mote',
      documents: [{ url: 'https://example.se/p.pdf', id: '1', sha256: 'a'.repeat(64) }],
      items: [
        {
          paragraph: '1',
          title: 'Budget',
          kind: 'decision',
          outcome: 'approved',
          method: 'no_vote',
          votes: [],
          reservations: [],
        },
      ],
    });

  it('lists the places with decisions', () => {
    expect(placesWithData(places, 'kommun', [meeting('boras')], [], TERM)).toEqual([
      { name: 'Borås', path: undefined, reason: undefined },
    ]);
    expect(placesWithData(places, 'kommun', [], [], TERM)).toEqual([]);
  });

  it('is left out once there are too many to be a short cut', () => {
    const many = places.filter((p) => p.level === 'kommun').slice(0, WITH_DATA_LIMIT + 1);
    const meetings = many.map((p) => meeting(p.slug));
    expect(placesWithData(places, 'kommun', meetings, [], TERM)).toEqual([]);
  });
});
