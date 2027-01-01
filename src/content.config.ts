import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { fileURLToPath } from 'node:url';
import { collectionPatterns } from './lib/unpublished-terms.mjs';
import { promiseSchema, statisticSeriesSchema, sourceSchema } from './schema/promise';
import { decisionSchema } from './schema/decision';
import { decisionTextSchema } from './schema/decision-text';
import { motionSchema } from './schema/motion';
import { termSchema } from './schema/term';
import { placeSchema } from './schema/place';
import { localMeetingSchema, localMotionsSchema } from './schema/local-meeting';

// Unpublished terms are never loaded, so nothing on the site can show or link them. Always go
// through these patterns for term data.
const patterns = collectionPatterns(fileURLToPath(new URL('./data', import.meta.url)));

// One directory per term: src/data/<term>/promises/*.json
const promises = defineCollection({
  loader: glob({ pattern: patterns.promises, base: 'src/data' }),
  schema: promiseSchema,
});

// Origin documents that promises cite: src/data/sources/*.json
const sources = defineCollection({
  loader: glob({ pattern: patterns.sources, base: 'src/data/sources' }),
  schema: sourceSchema,
});

// Term records (government, support, opposition, agreements): src/data/<term>/term.json
const terms = defineCollection({
  loader: glob({
    pattern: patterns.terms,
    base: 'src/data',
    // `<term>/term.json` -> `<term>`, so `getEntry('terms', '2022-2026')` works.
    generateId: ({ entry }) => entry.split('/')[0]!,
  }),
  schema: termSchema,
});

// Official statistics series that statistic evidence cites: src/data/<term>/statistics/*.json
const statistics = defineCollection({
  loader: glob({ pattern: patterns.statistics, base: 'src/data' }),
  schema: statisticSeriesSchema,
});

// What the Riksdag decided, one betänkande each: src/data/<term>/decisions/<id>.json
const decisions = defineCollection({
  loader: glob({ pattern: patterns.decisions, base: 'src/data' }),
  schema: decisionSchema,
});

// Model-written texts about decisions: src/data/<term>/decision-texts/<id>.json
const decisionTexts = defineCollection({
  loader: glob({ pattern: patterns.decisionTexts, base: 'src/data' }),
  schema: decisionTextSchema,
});

// Party and committee motions with a page: src/data/<term>/motions/<id>.json
const motions = defineCollection({
  loader: glob({ pattern: patterns.motions, base: 'src/data' }),
  schema: motionSchema,
});

// The default id of the glob loader is a file's `slug` field, which a region and a kommun can
// share (Stockholm), so the local collections are keyed by path.
const idFromPath = ({ entry }: { entry: string }) => entry.replace(/\.json$/, '');

// Regions and kommuner: src/data/places/<level>-<slug>.json. Not term data: a record's `terms`
// can include a term that is not published, so pages read it only for published ones.
const places = defineCollection({
  loader: glob({ pattern: '*.json', base: 'src/data/places', generateId: idFromPath }),
  schema: placeSchema,
});

// Council meetings: src/data/<term>/local/<level>/<slug>/meetings/<date>.json
const localMeetings = defineCollection({
  loader: glob({ pattern: patterns.localMeetings, base: 'src/data', generateId: idFromPath }),
  schema: localMeetingSchema,
});

// A place's motion list: src/data/<term>/local/<level>/<slug>/motions.json
const localMotions = defineCollection({
  loader: glob({ pattern: patterns.localMotions, base: 'src/data', generateId: idFromPath }),
  schema: localMotionsSchema,
});

export const collections = {
  promises,
  sources,
  terms,
  statistics,
  decisions,
  decisionTexts,
  motions,
  places,
  localMeetings,
  localMotions,
};
