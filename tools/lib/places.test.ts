import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildPlaces,
  decodeDsr,
  keepDates,
  partyAbbreviations,
  placeParties,
  placesConfigSchema,
  regionName,
  scbAreas,
  skrParties,
  slugify,
  valSeats,
} from './places.ts';
import type { Place } from './schema.ts';
import type { Sheet } from './xlsx.ts';

const sheet = (rows: (string | number)[][]): Sheet =>
  new Map(
    rows.flatMap((row, r) =>
      row.map((value, c) => [`${'ABCDE'[c]}${r + 1}`, value] as [string, string | number]),
    ),
  );
const header = ['Kommunkod', 'Kommun', 'Parti', 'Antal mandat 2022', 'Antal mandat 2026'];
const row = (party: string, seats: number) => ['0180', 'Stockholm', party, 1, seats];

describe('names', () => {
  it('make slugs without Region or regionen', () => {
    expect(slugify('Upplands Väsby')).toBe('upplands-vasby');
    expect(slugify(regionName('Västra Götalandsregionen'))).toBe('vastra-gotaland');
    expect(slugify(regionName('Region Jönköpings län'))).toBe('jonkopings-lan');
  });

  it('skip the defunct landsting that share a region code', () => {
    const { regions } = scbAreas(
      {
        '14L': 'Västra Götalandsregionen',
        '14LG': 'Bohuslandstinget',
        '20LG': 'Region Dalarna',
      },
      {},
      { regionCodes: new Set(['14', '20']), kommunCodes: new Set() },
    );
    expect(regions.map((r) => r.name)).toEqual(['Västra Götalandsregionen', 'Region Dalarna']);
  });
});

describe('seats', () => {
  const rows = [
    header,
    row('Moderaterna', 3),
    row('Demokraterna', 2),
    row('Gammalt parti', 0),
    row('Totalt', 5),
  ];

  it('are read per area, without parties that lost theirs', () => {
    expect(valSeats(sheet(rows)).get('0180')).toEqual({
      councilSize: 5,
      parties: [
        { name: 'Moderaterna', seats: 3 },
        { name: 'Demokraterna', seats: 2 },
      ],
    });
  });

  it('must add up to the total row', () => {
    expect(() => valSeats(sheet([...rows.slice(0, -1), row('Totalt', 6)]))).toThrow(/total row/);
  });

  it('give a local party its registered abbreviation', () => {
    const abbreviations = partyAbbreviations(
      'VALTYP;VALOMRÅDESKOD;PARTIBETECKNING;PARTIFÖRKORTNING\nKF;0180;Demokraterna;DEM\n',
    );
    const area = valSeats(sheet(rows)).get('0180')!;
    expect(placeParties('kommun', '0180', area, abbreviations, {}).seats).toEqual({
      M: 3,
      DEM: 2,
    });
    expect(() => placeParties('kommun', '0180', area, new Map(), {})).toThrow(/partyCodes/);
    expect(
      placeParties('kommun', '0180', area, new Map(), { '0180:Demokraterna': 'D' }).seats,
    ).toEqual({ M: 3, D: 2 });
  });
});

describe('SKR', () => {
  const parties: Place['parties'] = [
    { code: 'S', name: 'Socialdemokraterna', national: 'S' },
    { code: 'LL', name: 'Linköpingslistan', national: null },
    { code: 'M', name: 'Moderaterna', national: 'M' },
  ];
  const seats = { S: 4, LL: 2, M: 5 };
  const styre = { parties: 'S, Linköpingslistan', seats: 6, total: 11, majority: 'Majoritet' };

  it('maps governing parties to codes and checks the seats', () => {
    expect(skrParties(styre as never, parties, seats)).toEqual(['S', 'LL']);
    expect(() => skrParties({ ...styre, seats: 7 } as never, parties, seats)).toThrow(/7\/11/);
    expect(() => skrParties({ ...styre, parties: 'V' } as never, parties, seats)).toThrow(/V/);
  });

  it('decodes repeated, empty and dictionary cells', () => {
    const response = {
      results: [
        {
          result: {
            data: {
              dsr: {
                DS: [
                  {
                    PH: [
                      {
                        DM0: [
                          { S: [{ N: 'G0', DN: 'D0' }, { N: 'G1' }], C: [0, 5] },
                          { R: 1, C: [6] },
                          { Ø: 2, C: [1] },
                        ],
                      },
                    ],
                    ValueDicts: { D0: ['a', 'b'] },
                  },
                ],
              },
            },
          },
        },
      ],
    };
    expect(decodeDsr(response)).toEqual([
      ['a', 5],
      ['a', 6],
      ['b', null],
    ]);
  });
});

describe('keepDates', () => {
  const place = (date: string, seats: number): Place => ({
    level: 'region',
    slug: 'x',
    code: '01',
    name: 'X',
    officialName: 'Region X',
    preposition: 'i',
    parties: [{ code: 'S', name: 'Socialdemokraterna', national: 'S' }],
    terms: {
      '2026-2030': {
        councilSize: seats,
        seats: { S: seats },
        seatsSource: { url: 'https://example.org', date },
      },
    },
  });
  const date = (p: Place) => p.terms['2026-2030']!.seatsSource.date;

  it('keeps the old date only while the fact is the same', () => {
    expect(date(keepDates(place('2027-02-01', 3), place('2027-01-01', 3)))).toBe('2027-01-01');
    expect(date(keepDates(place('2027-02-01', 4), place('2027-01-01', 3)))).toBe('2027-02-01');
  });
});

describe('official kommun names', () => {
  const config = placesConfigSchema.parse(
    JSON.parse(readFileSync(new URL('../places-config.json', import.meta.url), 'utf8')),
  );
  const sources = {
    regions: [{ code: '23', name: 'Region Jämtland Härjedalen' }],
    kommuner: [{ code: '2321', name: 'Åre' }],
    regionSeats: new Map(),
    kommunSeats: new Map(),
    abbreviations: new Map(),
    styre: new Map(),
    seatsSource: { url: 'https://example.org', date: '2027-01-01' },
    styreSource: { url: 'https://example.org', date: '2027-01-01' },
  };
  const bare = {
    ...config,
    goal: { region: [], kommun: [] },
    minutesUrls: {},
    access: {},
    governing: {},
  };

  it('come from the config and are never formed from the name', () => {
    const named = { ...bare, officialNames: { '2321': 'Åre kommun' } };
    expect(buildPlaces(sources, named).find((p) => p.slug === 'are')?.officialName).toBe(
      'Åre kommun',
    );
    expect(() => buildPlaces(sources, { ...bare, officialNames: {} })).toThrow(/official name/);
  });

  it('are listed for all 289 kommun records, without a genitive guessed after a vowel', () => {
    expect(Object.keys(config.officialNames)).toHaveLength(289);
    expect(config.officialNames).toMatchObject({
      '0127': 'Botkyrka kommun',
      '0305': 'Håbo kommun',
      '1233': 'Vellinge kommun',
      '1282': 'Landskrona stad',
      '2321': 'Åre kommun',
    });
  });
});
