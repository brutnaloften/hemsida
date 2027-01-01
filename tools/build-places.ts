/**
 * Writes the region and kommun records in src/data/places from official open sources.
 *
 *   node --experimental-strip-types tools/build-places.ts [--offline] [--dry-run] [--root <dir>]
 *
 * SCB PxWebApi (codes, names and a cross-check of the seats), Valmyndigheten (seats per party,
 * local parties included) and SKR (who governs, from its public report). Curated facts are in
 * tools/places-config.json. Responses are cached in tools/out/places; `--offline` reads only the
 * cache. Run by hand after an election or a change of government; no scheduled job, no model.
 * See docs/data-model.md, "Place records".
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadJson } from './lib/json.ts';
import {
  buildPlaces,
  decodeDsr,
  keepDates,
  NATIONAL_NAMES,
  partyAbbreviations,
  placesConfigSchema,
  scbAreas,
  valSeats,
  type AreaSeats,
  type SkrStyre,
} from './lib/places.ts';
import { placeFileName, placeSchema, placeSetIssues } from './lib/schema.ts';
import { SCB_BASE } from './lib/statistics-ingest.ts';
import { readWorkbook } from './lib/xlsx.ts';

const VAL_PAGE = 'https://www.val.se/valresultat-och-statistik/statistik-och-data/radata-val-2026';
const VAL_PARTIES = 'https://data.val.se/filer/val2026/parti/deltagande-partier.csv';
/** Links SKR's public report "Styren i kommuner och regioner efter valet 2026". */
const SKR_PAGE = 'https://skr.se/demokratiutveckling/310valikommunerochregioner.9469.html';
const USER_AGENT = 'brutnaloften-ingest (political promise tracker)';

const { values: args } = parseArgs({
  options: {
    offline: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    root: { type: 'string', default: resolve(import.meta.dirname, '..') },
  },
});
const cacheDir = resolve(args.root, 'tools/out/places');
mkdirSync(cacheDir, { recursive: true });

let lastRequest = 0;
async function cached(name: string, url: string, init: RequestInit = {}): Promise<Buffer> {
  const file = resolve(cacheDir, name);
  if (args.offline) return readFileSync(file);
  const wait = lastRequest + 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequest = Date.now();
  const res = await fetch(url, {
    ...init,
    headers: { 'User-Agent': USER_AGENT, ...init.headers },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  const body = Buffer.from(await res.arrayBuffer());
  writeFileSync(file, body);
  return body;
}
const json = async <T>(name: string, url: string, init?: RequestInit): Promise<T> =>
  JSON.parse((await cached(name, url, init)).toString('utf8')) as T;
const required = (match: RegExpMatchArray | null, what: string): string => {
  if (!match) throw new Error(`${what} not found`);
  return match[1]!;
};

// Valmyndigheten: the file's URL carries a version, so it is read from the page.
const valPage = (await cached('val.html', VAL_PAGE)).toString('utf8');
const seatFile = required(
  valPage.match(/href="([^"]*\/mandatfordelning-jamforelser-mellan-2022-och-2026\.xlsx)"/),
  'the seat file',
);
const workbook = readWorkbook(await cached('mandat.xlsx', new URL(seatFile, VAL_PAGE).href));
const regionSeats = valSeats(workbook.sheets.get('Region')!);
const kommunSeats = valSeats(workbook.sheets.get('Kommun')!);
const abbreviations = partyAbbreviations(
  (await cached('partier.csv', VAL_PARTIES)).toString('utf8'),
);

// SCB: codes, names, and its own count of the seats to check Valmyndigheten's against.
type Meta = { dimension: { Region: { category: { label: Record<string, string> } } } };
const meta = (table: string) =>
  json<Meta>(`${table}.meta.json`, `${SCB_BASE}tables/${table}/metadata?lang=sv`);
const areas = scbAreas(
  (await meta('TAB2590')).dimension.Region.category.label,
  (await meta('TAB1971')).dimension.Region.category.label,
  { regionCodes: new Set(regionSeats.keys()), kommunCodes: new Set(kommunSeats.keys()) },
);

async function checkAgainstScb(table: string, seats: Map<string, AreaSeats>, suffix: string) {
  const data = await json<{
    id: string[];
    size: number[];
    value: (number | null)[];
    dimension: Record<string, { category: { index: Record<string, number> } }>;
  }>(
    `${table}.data.json`,
    `${SCB_BASE}tables/${table}/data?lang=sv&valueCodes[Region]=*&valueCodes[Parti]=*` +
      `&valueCodes[ContentsCode]=*&valueCodes[Tid]=2026&outputFormat=json-stat2`,
  );
  const rows = Object.entries(data.dimension.Region!.category.index);
  const parties = Object.entries(data.dimension.Parti!.category.index);
  const stride = (dim: string) =>
    data.size.slice(data.id.indexOf(dim) + 1).reduce((a, b) => a * b, 1);
  const differences: string[] = [];
  for (const [code, area] of seats) {
    // A region's code carries `L`, Dalarna's `LG`; defunct landsting have no seats in 2026.
    const found = rows.filter(([key]) => key === code || (suffix && key.startsWith(code + suffix)));
    if (found.length === 0) throw new Error(`${table}: no row for ${code}`);
    const ours = new Map<string, number>();
    for (const p of area.parties) {
      const key = NATIONAL_NAMES[p.name] ?? 'ÖVRIGA';
      ours.set(key, (ours.get(key) ?? 0) + p.seats);
    }
    for (const [scbParty, i] of parties) {
      const key = scbParty === 'FP' ? 'L' : scbParty;
      const value = found.reduce(
        (a, [, row]) => a + (data.value[row * stride('Region') + i * stride('Parti')] ?? 0),
        0,
      );
      if (value !== (ours.get(key) ?? 0)) {
        differences.push(`${code} ${key}: SCB ${value}, Valmyndigheten ${ours.get(key) ?? 0}`);
      }
    }
  }
  return differences;
}
const differences = [
  ...(await checkAgainstScb('TAB1971', kommunSeats, '')),
  ...(await checkAgainstScb('TAB2590', regionSeats, 'L')),
];
for (const d of differences) console.warn(`seat mismatch: ${d}`);

// SKR: the public report's own data endpoint, as the page in a browser reads it.
const skrPage = (await cached('skr.html', SKR_PAGE)).toString('utf8');
const report = required(
  skrPage.match(/href="(https:\/\/app\.powerbi\.com\/view\?r=[\w=]+)"[^>]*>Styren i kommuner/),
  "SKR's report link",
);
const { k: key } = JSON.parse(
  Buffer.from(new URL(report).searchParams.get('r')!, 'base64').toString('utf8'),
) as { k: string };
const view = (await cached('powerbi.html', report)).toString('utf8');
const api = required(view.match(/resolvedClusterUri = '([^']+)'/), 'the report cluster')
  .replace('-redirect', '-api')
  .replace(/\/$/, '');
const headers = { 'X-PowerBI-ResourceKey': key, 'Content-Type': 'application/json' };
const model = await json<{ models: { id: number; LastRefreshTime: string }[] }>(
  'model.json',
  `${api}/public/reports/${key}/modelsAndExploration?preferReadOnlySession=true`,
  { headers },
);
async function query(entity: string, columns: string[]) {
  const command = {
    SemanticQueryDataShapeCommand: {
      Query: {
        Version: 2,
        From: [{ Name: 't', Entity: entity, Type: 0 }],
        Select: columns.map((property) => ({
          Column: { Expression: { SourceRef: { Source: 't' } }, Property: property },
          Name: `t.${property}`,
        })),
      },
      Binding: {
        Primary: { Groupings: [{ Projections: columns.map((_, i) => i) }] },
        DataReduction: { DataVolume: 4, Primary: { Window: { Count: 5000 } } },
        Version: 1,
      },
    },
  };
  return decodeDsr(
    await json(`${entity}.json`, `${api}/public/reports/querydata?synchronous=true`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        version: '1.0.0',
        queries: [{ Query: { Commands: [command] } }],
        modelId: model.models[0]!.id,
      }),
    }),
  );
}
const columns = ['Styrande partier', 'Styrets mandat', 'Mandat totalt', 'Majoritetsläge'];
const styre = new Map<string, SkrStyre>();
const officialNames = new Map<string, string>();
for (const [entity, codeColumn, nameColumn, width] of [
  ['factStyreKommun', 'Kommunkod', 'Kommun', 4],
  ['factStyreRegion', 'län_kod', 'Region', 2],
] as const) {
  for (const row of await query(entity, [codeColumn, nameColumn, ...columns])) {
    const [rawCode, name, parties, seats, total, majority] = row;
    const code = String(rawCode).padStart(width, '0');
    if (width === 4) officialNames.set(code, String(name));
    if (!parties) continue;
    // Region Gotland is a kommun in the election data; its place is built from the kommun code.
    if (width === 2 && code === '09') continue;
    styre.set(code, {
      parties: String(parties),
      seats: Number(seats),
      total: Number(total),
      majority: majority as SkrStyre['majority'],
    });
  }
}

const today = new Date().toISOString().slice(0, 10);
const config = placesConfigSchema.parse(loadJson(resolve(args.root, 'tools/places-config.json')));
const dir = resolve(args.root, 'src/data/places');
const built = buildPlaces(
  {
    ...areas,
    regionSeats,
    kommunSeats,
    abbreviations,
    styre,
    officialNames,
    seatsSource: { url: VAL_PAGE, date: today },
    styreSource: { url: SKR_PAGE, date: today },
  },
  config,
);
const issues = placeSetIssues(built);
if (issues.length > 0) throw new Error(issues.join('\n'));

let changed = 0;
mkdirSync(dir, { recursive: true });
for (const place of built) {
  const path = resolve(dir, `${placeFileName(place)}.json`);
  const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  const previous = before ? placeSchema.parse(JSON.parse(before)) : undefined;
  const text = `${JSON.stringify(keepDates(place, previous), null, 2)}\n`;
  // Compared as data: the formatter folds short arrays after the file is written.
  if (before && JSON.stringify(JSON.parse(before)) === JSON.stringify(JSON.parse(text))) continue;
  changed++;
  if (!args['dry-run']) writeFileSync(path, text);
}

const goal = built.filter((p) => config.term in p.terms);
const without = goal.filter((p) => !p.terms[config.term]!.governing).map(placeFileName);
console.log(
  `${built.length} places, ${goal.length} with seats, ${changed} files ` +
    `${args['dry-run'] ? 'would be ' : ''}written; SKR report refreshed ` +
    `${model.models[0]!.LastRefreshTime.slice(0, 10)}; no governing parties: ` +
    (without.join(', ') || 'none'),
);
