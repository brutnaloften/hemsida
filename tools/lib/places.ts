/**
 * Builds the place records (src/data/places) from the official sources, without any I/O:
 * SCB for codes and names, Valmyndigheten for seats, SKR for who governs. `tools/build-places.ts`
 * fetches and writes; docs/data-model.md, "Place records".
 */
import { z } from 'zod';
import {
  PARTIES,
  httpUrl,
  isoDateSchema,
  partyCodeSchema,
  partyCodesSchema,
  placeSchema,
  placeSlugSchema,
  type Place,
  type PlaceLevel,
} from './schema.ts';
import { columnOf, rowOf, type Sheet } from './xlsx.ts';

export const placesConfigSchema = z.strictObject({
  term: z.string(),
  /** Slugs of the places that get seats, governing parties and a minutes link. */
  goal: z.strictObject({
    region: z.array(placeSlugSchema),
    kommun: z.array(placeSlugSchema),
  }),
  /** By `<level>-<slug>`. */
  minutesUrls: z.record(z.string(), httpUrl),
  access: z.record(
    z.string(),
    z.strictObject({
      status: z.enum(['refused', 'robots-disallowed']),
      host: z.string(),
      checked: isoDateSchema,
    }),
  ),
  /**
   * Every kommun's official name by SCB code. Neither SCB nor Valmyndigheten lists them, and
   * they do not follow a grammar rule (Åre kommun, Åres kommun is wrong; Landskrona stad).
   */
  officialNames: z.record(z.string().regex(/^\d{4}$/), z.string().regex(/ (kommun|[Ss]tad)$/)),
  /** Kommuner and regions that take "på" instead of "i". */
  pa: z.array(placeSlugSchema),
  /** A local party whose registered abbreviation is missing or unusable, by `<code>:<name>`. */
  partyCodes: z.record(z.string(), partyCodeSchema),
  /** The council's own statement, where SKR has no answer or disagrees with it. */
  governing: z.record(
    z.string(),
    z.strictObject({
      parties: partyCodesSchema.min(1),
      url: httpUrl,
      date: isoDateSchema,
      reason: z.string().min(1),
    }),
  ),
});
export type PlacesConfig = z.infer<typeof placesConfigSchema>;

export const NATIONAL_NAMES: Record<string, (typeof PARTIES)[number]> = {
  'Arbetarepartiet-Socialdemokraterna': 'S',
  Moderaterna: 'M',
  Sverigedemokraterna: 'SD',
  Centerpartiet: 'C',
  Vänsterpartiet: 'V',
  Kristdemokraterna: 'KD',
  'Liberalerna (tidigare Folkpartiet)': 'L',
  'Miljöpartiet de gröna': 'MP',
};
const SHORT_NAMES: Record<(typeof PARTIES)[number], string> = {
  S: 'Socialdemokraterna',
  M: 'Moderaterna',
  SD: 'Sverigedemokraterna',
  C: 'Centerpartiet',
  V: 'Vänsterpartiet',
  KD: 'Kristdemokraterna',
  L: 'Liberalerna',
  MP: 'Miljöpartiet',
};

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[åä]/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/é/g, 'e')
    .replace(/[^a-z]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Region slugs keep "lan" (`kalmar-lan`) but drop "Region" and "regionen". */
export function regionName(officialName: string): string {
  return officialName.replace(/^Region /, '').replace(/sregionen$/, '');
}

export interface AreaName {
  code: string;
  name: string;
}

/** Region and kommun codes and names from the SCB metadata of TAB2590 and TAB1971. */
export function scbAreas(
  regionLabels: Record<string, string>,
  kommunLabels: Record<string, string>,
  current: { regionCodes: Set<string>; kommunCodes: Set<string> },
): { regions: AreaName[]; kommuner: AreaName[] } {
  const kommuner = [...current.kommunCodes].map((code) => {
    const name = kommunLabels[code];
    if (!name) throw new Error(`SCB has no kommun ${code}`);
    return { code, name };
  });
  const regions = [...current.regionCodes].map((code) => {
    // Codes carry an `L`, Dalarna `LG`; defunct landsting share the digits of a current region.
    const label = Object.entries(regionLabels).find(
      ([key, l]) => key.slice(0, 2) === code && !/(landsting|Bohuslandstinget)$/.test(l),
    )?.[1];
    if (!label) throw new Error(`SCB has no region ${code}`);
    return { code, name: label };
  });
  return { regions, kommuner };
}

/** Seats per full party name, per area code, from one sheet of Valmyndigheten's seat file. */
export interface AreaSeats {
  councilSize: number;
  parties: { name: string; seats: number }[];
}

export function valSeats(sheet: Sheet): Map<string, AreaSeats> {
  const rows: Record<string, string | number>[] = [];
  for (const [ref, value] of sheet) (rows[rowOf(ref)] ??= {})[columnOf(ref)] = value;
  const header = rows.find((r) => r !== undefined)!;
  const column = (title: string) => {
    const found = Object.entries(header).find(([, v]) => v === title)?.[0];
    if (!found) throw new Error(`no column "${title}" in the seat file`);
    return found;
  };
  const code = Object.entries(header).find(([, v]) => /^(Region|Kommun)kod$/.test(String(v)))![0];
  const party = column('Parti');
  const seats = column('Antal mandat 2026');
  const out = new Map<string, AreaSeats>();
  const totals = new Map<string, number>();
  for (const row of rows.slice(rows.indexOf(header) + 1)) {
    if (!row || row[code] === undefined) continue;
    const key = String(row[code]);
    const area = out.get(key) ?? { councilSize: 0, parties: [] };
    out.set(key, area);
    const n = Number(row[seats] ?? 0);
    if (row[party] === 'Totalt') totals.set(key, n);
    else if (n > 0) area.parties.push({ name: String(row[party]), seats: n });
  }
  for (const [key, area] of out) {
    area.councilSize = area.parties.reduce((a, p) => a + p.seats, 0);
    if (area.councilSize !== totals.get(key)) {
      throw new Error(`${key}: seats sum to ${area.councilSize}, total row ${totals.get(key)}`);
    }
  }
  return out;
}

/** Registered abbreviations from `deltagande-partier.csv`, by `<RF|KF>:<code>:<lowercase name>`. */
export function partyAbbreviations(csv: string): Map<string, string> {
  const [head, ...lines] = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
  const columns = head!.split(';');
  const at = (title: string) => {
    const i = columns.indexOf(title);
    if (i < 0) throw new Error(`no column ${title} in the party file`);
    return i;
  };
  const [type, area, name, abbreviation] = [
    at('VALTYP'),
    at('VALOMRÅDESKOD'),
    at('PARTIBETECKNING'),
    at('PARTIFÖRKORTNING'),
  ];
  const out = new Map<string, string>();
  for (const line of lines) {
    const cells = line.split(';');
    const value = cells[abbreviation]?.trim();
    if (!value) continue;
    out.set(`${cells[type]}:${cells[area]}:${cells[name]!.toLowerCase()}`, value);
  }
  return out;
}

export function placeParties(
  level: PlaceLevel,
  code: string,
  area: AreaSeats,
  abbreviations: Map<string, string>,
  overrides: Record<string, string>,
): { parties: Place['parties']; seats: Record<string, number> } {
  const parties: Place['parties'] = [];
  const seats: Record<string, number> = {};
  for (const { name, seats: n } of area.parties) {
    const national = NATIONAL_NAMES[name] ?? null;
    const election = level === 'region' ? 'RF' : 'KF';
    const short =
      national ??
      overrides[`${code}:${name}`] ??
      abbreviations.get(`${election}:${code}:${name.toLowerCase()}`);
    const usable =
      short !== undefined &&
      partyCodeSchema.safeParse(short).success &&
      (national !== null || !(PARTIES as readonly string[]).includes(short.toUpperCase())) &&
      !(short in seats);
    if (!usable) {
      throw new Error(`no usable code for "${name}" in ${code} (${short}): add it to partyCodes`);
    }
    parties.push({ code: short, name: national ? SHORT_NAMES[national] : name, national });
    seats[short] = n;
  }
  parties.sort((a, b) => seats[b.code]! - seats[a.code]! || a.code.localeCompare(b.code, 'sv'));
  return { parties, seats: Object.fromEntries(parties.map((p) => [p.code, seats[p.code]!])) };
}

export interface SkrStyre {
  /** "V, S, MP, Vård för pengarna". */
  parties: string;
  seats: number;
  total: number;
  majority: 'Majoritet' | 'Minoritet';
}

/** SKR's governing parties as the place's codes. Throws when they do not fit the seats. */
export function skrParties(
  styre: SkrStyre,
  parties: Place['parties'],
  seats: Record<string, number>,
): string[] {
  const codes = styre.parties.split(',').map((raw) => {
    const wanted = raw.trim().toLowerCase();
    const party = parties.find(
      (p) => p.code.toLowerCase() === wanted || p.name.toLowerCase() === wanted,
    );
    if (!party) throw new Error(`SKR party "${raw.trim()}" has no seats`);
    return party.code;
  });
  const held = codes.reduce((a, c) => a + seats[c]!, 0);
  const size = Object.values(seats).reduce((a, b) => a + b, 0);
  if (held !== styre.seats || size !== styre.total) {
    throw new Error(`SKR says ${styre.seats}/${styre.total}, the seats give ${held}/${size}`);
  }
  if ((styre.majority === 'Minoritet') !== held * 2 <= size) {
    throw new Error(`SKR says ${styre.majority} with ${held}/${size}`);
  }
  return codes;
}

/** A value of a Power BI `querydata` answer. */
type DsrValue = string | number | null;

/**
 * The rows of a Power BI data shape result: `R` is a bit mask of cells repeated from the row above,
 * `Ø` of empty cells, `C` holds the rest and `DN` names a value dictionary.
 */
export function decodeDsr(response: unknown): DsrValue[][] {
  const data = (response as { results: { result: { data: { dsr: { DS: unknown[] } } } }[] })
    .results[0]!.result.data.dsr.DS[0] as {
    PH: { DM0: Record<string, unknown>[] }[];
    ValueDicts?: Record<string, string[]>;
    RT?: unknown;
  };
  if (data.RT) throw new Error('the answer was cut off');
  const rows = data.PH[0]!.DM0;
  const schema = rows[0]!.S as { N: string; DN?: string }[];
  let previous: DsrValue[] = [];
  return rows.map((row) => {
    const cells = [...((row.C as DsrValue[] | undefined) ?? [])];
    const repeated = (row.R as number | undefined) ?? 0;
    const empty = (row['Ø'] as number | undefined) ?? 0;
    previous = schema.map((column, i) => {
      if (repeated & (1 << i)) return previous[i]!;
      if (empty & (1 << i)) return null;
      const value = (cells.length > 0 ? cells.shift() : row[column.N]) as DsrValue;
      return column.DN && typeof value === 'number' ? data.ValueDicts![column.DN]![value]! : value;
    });
    return previous;
  });
}

export interface PlaceSources {
  regions: AreaName[];
  kommuner: AreaName[];
  regionSeats: Map<string, AreaSeats>;
  kommunSeats: Map<string, AreaSeats>;
  abbreviations: Map<string, string>;
  /** By SCB code (two digits for a region, four for a kommun). */
  styre: Map<string, SkrStyre>;
  seatsSource: { url: string; date: string };
  styreSource: { url: string; date: string };
}

const GOTLAND = { region: '09', kommun: '0980' };

export function buildPlaces(sources: PlaceSources, config: PlacesConfig): Place[] {
  const regionSlugs = new Map<string, string>();
  const regions = [...sources.regions, { code: GOTLAND.region, name: 'Region Gotland' }].map(
    ({ code, name }) => {
      const short = regionName(name);
      const slug = slugify(short);
      regionSlugs.set(code, slug);
      return { level: 'region' as const, code, slug, name: short, officialName: name };
    },
  );
  const kommuner = sources.kommuner
    .filter((k) => k.code !== GOTLAND.kommun)
    .map(({ code, name }) => {
      let slug = slugify(name);
      if (slug === 'habo') slug = code.startsWith('03') ? 'habo-uppsala' : 'habo-jonkoping';
      const officialName = config.officialNames[code];
      if (!officialName) throw new Error(`no official name for ${code} ${name}: add it to config`);
      return {
        level: 'kommun' as const,
        code,
        slug,
        name,
        officialName,
        region: regionSlugs.get(code.slice(0, 2))!,
      };
    });

  const used = new Set<string>();
  const places = [...regions, ...kommuner].map((base) => {
    const id = `${base.level}-${base.slug}`;
    used.add(id);
    const gotland = base.level === 'region' && base.code === GOTLAND.region;
    const place: Record<string, unknown> = {
      ...base,
      preposition: config.pa.includes(base.slug) ? 'på' : 'i',
      ...(gotland && { kommunCode: GOTLAND.kommun }),
      ...(config.access[id] && { access: config.access[id] }),
    };
    if (!config.goal[base.level].includes(base.slug)) return placeSchema.parse(place);

    // Gotland's council is elected in the kommun election.
    const level: PlaceLevel = gotland ? 'kommun' : base.level;
    const code = gotland ? GOTLAND.kommun : base.code;
    const area = (level === 'region' ? sources.regionSeats : sources.kommunSeats).get(code);
    if (!area) throw new Error(`no seats for ${id}`);
    const { parties, seats } = placeParties(
      level,
      code,
      area,
      sources.abbreviations,
      config.partyCodes,
    );
    const own = config.governing[id];
    const styre = sources.styre.get(code);
    let governing;
    if (own || styre) {
      let codes: string[];
      try {
        codes = own ? own.parties : skrParties(styre!, parties, seats);
      } catch (error) {
        throw new Error(`${id}: ${(error as Error).message}`);
      }
      const held = codes.reduce((a, c) => a + (seats[c] ?? 0), 0);
      governing = {
        parties: codes,
        minority: held * 2 <= area.councilSize,
        source: own ? { url: own.url, date: own.date } : sources.styreSource,
      };
    }
    const parsed = placeSchema.safeParse({
      ...place,
      minutesUrl: config.minutesUrls[id],
      parties,
      terms: {
        [config.term]: {
          councilSize: area.councilSize,
          seats,
          seatsSource: sources.seatsSource,
          governing,
        },
      },
    });
    if (!parsed.success) throw new Error(`${id}: ${parsed.error.message}`);
    return parsed.data;
  });

  const unknown = [
    ...config.goal.region.map((s) => `region-${s}`),
    ...config.goal.kommun.map((s) => `kommun-${s}`),
    ...Object.keys(config.access),
    ...Object.keys(config.minutesUrls),
    ...Object.keys(config.governing),
  ].filter((id) => !used.has(id));
  unknown.push(
    ...Object.keys(config.officialNames).filter((code) => !kommuner.some((k) => k.code === code)),
  );
  if (unknown.length > 0) throw new Error(`no such place in the config: ${unknown.join(', ')}`);
  return places;
}

/** Keeps a source's date when what it supports has not changed, so that a rerun is a no-op. */
export function keepDates(next: Place, previous: Place | undefined): Place {
  if (!previous) return next;
  for (const [term, record] of Object.entries(next.terms)) {
    const old = previous.terms[term];
    if (!old) continue;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const seats = (s: Record<string, number>) => Object.entries(s).sort();
    if (
      old.seatsSource.url === record.seatsSource.url &&
      same(seats(old.seats), seats(record.seats))
    ) {
      record.seatsSource = old.seatsSource;
    }
    if (
      old.governing &&
      record.governing &&
      old.governing.source.url === record.governing.source.url &&
      same([...old.governing.parties].sort(), [...record.governing.parties].sort())
    ) {
      record.governing.source = old.governing.source;
    }
  }
  return next;
}
