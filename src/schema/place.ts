/**
 * A region or kommun: facts about its council, one file per place,
 * `src/data/places/<level>-<slug>.json` (docs/data-model.md, "Local data"). Party level only,
 * never a member's name; every object is strict so that one cannot be added by accident.
 *
 * Imported by tooling via tools/lib/schema.ts; keep it free of Astro and browser imports so plain
 * Node can load it.
 */
import { z } from 'zod';
import { PARTIES, httpUrl, partySchema } from './promise.ts';

export const PLACE_LEVELS = ['region', 'kommun'] as const;
export type PlaceLevel = (typeof PLACE_LEVELS)[number];
export const placeLevelSchema = z.enum(PLACE_LEVELS);

export const isoDateSchema = z.iso.date();
export const termIdSchema = z.string().regex(/^\d{4}-\d{4}$/, 'expected YYYY-YYYY');

/**
 * Lower case ascii, no "kommun" or "Region" (docs/design/level-tabs.md, "URLs"). Habo (Jönköpings
 * län) and Håbo (Uppsala län) would both be `habo`, so that slug is never used: they are
 * `habo-jonkoping` and `habo-uppsala`.
 */
export const placeSlugSchema = z
  .string()
  .regex(/^[a-z]+(?:-[a-z]+)*$/, 'expected a lowercase slug')
  .refine((s) => s !== 'habo', 'ambiguous slug: use habo-jonkoping or habo-uppsala');

/**
 * A party as the place's council knows it: a national party's id (`S`) or the abbreviation of a
 * local one (`D`). Local parties are not added to `PARTIES`.
 */
export const partyCodeSchema = z
  .string()
  .regex(/^[A-ZÅÄÖa-zåäö0-9]{1,6}$/, 'expected a party abbreviation of 1-6 characters');

/** A list of party codes without repeats. */
export const partyCodesSchema = z
  .array(partyCodeSchema)
  .refine((codes) => new Set(codes).size === codes.length, 'duplicate party code');

const placePartySchema = z
  .strictObject({
    code: partyCodeSchema,
    name: z.string().min(1),
    /** The national party this is the local branch of; null for a local party. */
    national: partySchema.nullable(),
  })
  .superRefine((p, ctx) => {
    // Case is ignored to find the party, so that `Mp` cannot pass as a local one.
    const nationalId = PARTIES.find((id) => id === p.code.toUpperCase());
    if (p.national !== (nationalId ?? null) || (nationalId && p.code !== nationalId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['national'],
        message: 'a national party code and `national` must agree',
      });
    }
  });

/** Where a fact was read. svt.se's robots.txt excludes AI assistants, so it is never a source. */
const factSourceSchema = z.strictObject({
  // Zod runs a refinement even when the URL check has failed, so it must not throw on one.
  url: httpUrl.refine(
    (url) => !URL.canParse(url) || !/(^|\.)svt\.se$/.test(new URL(url).hostname),
    'svt.se',
  ),
  date: isoDateSchema,
});

const placeTermSchema = z
  .strictObject({
    councilSize: z.number().int().positive(),
    /** Seats per party code. */
    seats: z.record(partyCodeSchema, z.number().int().positive()),
    seatsSource: factSourceSchema,
    /** Left out when it cannot be confirmed. */
    governing: z
      .strictObject({
        /** The parties that govern, not support parties. */
        parties: partyCodesSchema.min(1),
        /** The governing parties hold no majority of the seats on their own. */
        minority: z.boolean(),
        source: factSourceSchema,
      })
      .optional(),
  })
  .superRefine((t, ctx) => {
    const sum = Object.values(t.seats).reduce((a, b) => a + b, 0);
    if (sum !== t.councilSize) {
      ctx.addIssue({
        code: 'custom',
        path: ['seats'],
        message: `seats sum to ${sum}, not the council size ${t.councilSize}`,
      });
    }
    if (!t.governing) return;
    const { parties, minority } = t.governing;
    const unseated = parties.filter((code) => !(code in t.seats));
    if (unseated.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['governing', 'parties'],
        message: `governing party without seats: ${unseated.join(', ')}`,
      });
    } else if (
      minority !==
      parties.reduce((a, code) => a + t.seats[code]!, 0) * 2 <= t.councilSize
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['governing', 'minority'],
        message: 'minority does not match the seats of the governing parties',
      });
    }
  });
export type PlaceTerm = z.infer<typeof placeTermSchema>;

/** Why a place's documents are not fetched. */
export const ACCESS_STATUSES = ['refused', 'robots-disallowed'] as const;

export const placeSchema = z
  .strictObject({
    level: placeLevelSchema,
    slug: placeSlugSchema,
    /** SCB code: two digits for a region, four for a kommun. */
    code: z.string().regex(/^(\d{2}|\d{4})$/, 'expected an SCB code'),
    /** `Göteborg`. */
    name: z.string().min(1),
    /** `Göteborgs Stad`, `Region Skåne`. */
    officialName: z.string().min(1),
    /** "i Borås", "på Gotland". */
    preposition: z.enum(['i', 'på']),
    /** The slug of the region a kommun lies in. */
    region: placeSlugSchema.optional(),
    /**
     * Only for a region whose council is also a kommun's (Gotland): the kommun code. The place
     * has this one record and is listed under both levels; it has no `kommun` record.
     */
    kommunCode: z
      .string()
      .regex(/^\d{4}$/, 'expected four digits')
      .optional(),
    minutesUrl: httpUrl.optional(),
    parties: z.array(placePartySchema).default([]),
    /** Per term id. */
    terms: z.record(termIdSchema, placeTermSchema).default({}),
    access: z
      .strictObject({
        status: z.enum(ACCESS_STATUSES),
        host: z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'expected a host name'),
        checked: isoDateSchema,
      })
      .optional(),
  })
  .superRefine((p, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (p.code.length !== (p.level === 'region' ? 2 : 4)) {
      issue(['code'], 'a region code has two digits, a kommun code four');
    }
    if (p.level === 'kommun' && p.region === undefined) issue(['region'], 'a kommun needs one');
    if (p.level === 'region' && p.region !== undefined) issue(['region'], 'only for a kommun');
    if (p.level === 'kommun' && p.kommunCode !== undefined) {
      issue(['kommunCode'], 'only for a region');
    }
    const codes = p.parties.map((party) => party.code);
    if (new Set(codes).size !== codes.length) issue(['parties'], 'duplicate party code');
    for (const [term, record] of Object.entries(p.terms)) {
      for (const code of Object.keys(record.seats)) {
        if (!codes.includes(code)) {
          issue(['terms', term, 'seats', code], 'party is not listed in `parties`');
        }
      }
    }
  });
export type Place = z.infer<typeof placeSchema>;

/** File name without `.json`. */
export const placeFileName = (p: Pick<Place, 'level' | 'slug'>) => `${p.level}-${p.slug}`;

/** The places listed under a level, which for `kommun` includes a region that is also one. */
export function placesAtLevel(places: readonly Place[], level: PlaceLevel): Place[] {
  return places.filter(
    (p) => p.level === level || (level === 'kommun' && p.kommunCode !== undefined),
  );
}

/** What is wrong across the place records: repeated slugs or codes, and unknown regions. */
export function placeSetIssues(places: readonly Place[]): string[] {
  const issues: string[] = [];
  for (const level of PLACE_LEVELS) {
    const slugs = new Set<string>();
    const codes = new Set<string>();
    for (const p of placesAtLevel(places, level)) {
      const code = p.level === level ? p.code : p.kommunCode!;
      if (slugs.has(p.slug)) issues.push(`${level}: duplicate slug ${p.slug}`);
      if (codes.has(code)) issues.push(`${level}: duplicate code ${code}`);
      slugs.add(p.slug);
      codes.add(code);
    }
  }
  const regions = new Set(places.filter((p) => p.level === 'region').map((p) => p.slug));
  for (const p of places) {
    if (p.region !== undefined && !regions.has(p.region)) {
      issues.push(`${placeFileName(p)}: unknown region ${p.region}`);
    }
  }
  return issues;
}
