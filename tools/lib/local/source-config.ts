/**
 * Where a place's council documents are fetched from and on what terms: one file per place,
 * `tools/local-sources/<level>-<slug>.json` (docs/local-ingest.md). The never list and the schedule
 * rules are code, so that no config can open a host the project stays away from.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { httpUrl, isoDateSchema, placeLevelSchema, placeSlugSchema } from '../schema.ts';

export const SCHEDULES = ['allowed', 'ask-first', 'never'] as const;
export type Schedule = (typeof SCHEDULES)[number];

/** `scheduled` is a cron run; `manual` is a run a person started, naming the places. */
export type FetchMode = 'scheduled' | 'manual';

/** Domains (and everything under them) that are never requested, in any mode. */
const NEVER_DOMAINS: ReadonlyArray<readonly [domain: string, reason: string]> = [
  ['skane.se', 'answers 403'],
  ['360online.com', 'OpenGov: robots.txt disallows everything'],
  ['vansterpartiet.se', 'answers automated clients with a block page'],
  ['svt.se', 'robots.txt excludes AI assistants'],
];

/** Why a URL must never be requested, or undefined when the never list does not name it. */
export function neverReason(url: URL): string | undefined {
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  for (const [domain, reason] of NEVER_DOMAINS) {
    if (host === domain || host.endsWith(`.${domain}`)) return reason;
  }
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape: match the path as written.
  }
  if (host === 'drive.google.com' && /^\/+(u\/\d+\/)?uc(\/|$)/i.test(path)) {
    return "drive.google.com/uc is disallowed by Google's robots.txt";
  }
  return undefined;
}

/** `host` or `host:port`, lower case, as in `URL.host`. */
const hostSchema = z
  .string()
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/, 'expected a lowercase host name');

const sourceHostSchema = z
  .strictObject({
    host: hostSchema,
    schedule: z.enum(SCHEDULES),
    reason: z.string().min(1),
    /** When robots.txt (or its absence) was last seen; null when it never answered. */
    robotsRead: isoDateSchema.nullable(),
  })
  .superRefine((h, ctx) => {
    const url = `https://${h.host}/`;
    if (h.schedule !== 'never' && URL.canParse(url) && neverReason(new URL(url))) {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule'],
        message: `${h.host} is on the never list`,
      });
    }
  });
export type SourceHost = z.infer<typeof sourceHostSchema>;

export const sourceConfigSchema = z
  .strictObject({
    level: placeLevelSchema,
    slug: placeSlugSchema,
    /** Which adapter reads the place, e.g. `meetingplus`. */
    adapter: z.string().regex(/^[a-z]+(-[a-z]+)*$/, 'expected an adapter name'),
    /** A variant of the adapter's parser, when the place needs one. */
    parserProfile: z.string().min(1).optional(),
    /** Every host the place may be fetched from, redirect targets included. */
    hosts: z.array(sourceHostSchema).min(1),
    /** Where the adapter starts. */
    start: z.array(httpUrl).min(1),
    /**
     * When the place's data was checked by hand against its minutes (docs/local-ingest.md,
     * "Adding a place"). A scheduled run takes only places that have it.
     */
    handChecked: isoDateSchema.optional(),
    /** Adapter-specific ids, e.g. a Netpublicator account. */
    ids: z.record(z.string(), z.string().min(1)).optional(),
  })
  .superRefine((c, ctx) => {
    const names = c.hosts.map((h) => h.host);
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: 'custom', path: ['hosts'], message: 'duplicate host' });
    }
    c.start.forEach((start, i) => {
      if (!URL.canParse(start)) return;
      const url = new URL(start);
      const host = c.hosts.find((h) => h.host === url.host);
      if (!host || host.schedule === 'never' || neverReason(url)) {
        ctx.addIssue({
          code: 'custom',
          path: ['start', i],
          message: 'a start URL must be on a listed host that may be requested',
        });
      }
    });
  });
export type SourceConfig = z.infer<typeof sourceConfigSchema>;

/** `kommun/malmo`, how a place is named on the command line and in reports. */
export const placeKey = (c: Pick<SourceConfig, 'level' | 'slug'>) => `${c.level}/${c.slug}`;

export const defaultSourcesDir = (root: string) => resolve(root, 'tools/local-sources');

/** Every config in the directory, sorted by file name. A file must be named after its place. */
export function loadSourceConfigs(dir: string): SourceConfig[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => {
      const parsed = sourceConfigSchema.safeParse(
        JSON.parse(readFileSync(resolve(dir, file), 'utf8')),
      );
      if (!parsed.success) throw new Error(`${file}: ${z.prettifyError(parsed.error)}`);
      const expected = `${parsed.data.level}-${parsed.data.slug}.json`;
      if (file !== expected) throw new Error(`${file}: expected the file name ${expected}`);
      return parsed.data;
    });
}

/**
 * The places a run takes. A scheduled run takes the hand-checked places whose hosts are all
 * `allowed`, among the named ones or among all. A manual run takes only named places, `ask-first`
 * and unchecked ones included. A place with no host left to request (every one `never`) is never
 * taken.
 */
export function selectPlaces(
  configs: readonly SourceConfig[],
  options: { mode: FetchMode; names?: readonly string[] },
): { selected: SourceConfig[]; skipped: { place: string; reason: string }[] } {
  const { mode, names } = options;
  if (mode === 'manual' && !names?.length) throw new Error('a manual run must name its places');
  const unknown = (names ?? []).filter((n) => !configs.some((c) => placeKey(c) === n));
  if (unknown.length > 0) throw new Error(`unknown place: ${unknown.join(', ')}`);
  const selected: SourceConfig[] = [];
  const skipped: { place: string; reason: string }[] = [];
  for (const config of configs) {
    const place = placeKey(config);
    if (names && !names.includes(place)) continue;
    const askFirst = config.hosts.filter((h) => h.schedule === 'ask-first');
    if (config.hosts.every((h) => h.schedule === 'never')) {
      skipped.push({ place, reason: 'never' });
    } else if (mode === 'scheduled' && askFirst.length > 0) {
      skipped.push({ place, reason: `ask-first: ${askFirst.map((h) => h.host).join(', ')}` });
    } else if (mode === 'scheduled' && !config.handChecked) {
      skipped.push({ place, reason: 'not hand-checked' });
    } else {
      selected.push(config);
    }
  }
  return { selected, skipped };
}
