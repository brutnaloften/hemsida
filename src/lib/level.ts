/**
 * Level (nation, region, kommun), place and term of a page, read from its path, and the links that
 * follow from them (docs/design/level-tabs.md). The URL rule is one prefix in front of the national
 * path: `/kommun/boras/2026-2030/beslut/`. Paths are relative to the site base, without a leading
 * slash. Pure functions, so they can be tested without Astro.
 */

export const LEVELS = ['nation', 'region', 'kommun'] as const;
export type Level = (typeof LEVELS)[number];
export type LocalLevel = Exclude<Level, 'nation'>;

export const LEVEL_LABELS: Record<Level, string> = {
  nation: 'Nation',
  region: 'Region',
  kommun: 'Kommun',
};

/** The sections a place can have besides Om metoden, in header order. */
export const LOCAL_SECTIONS = ['beslut', 'motioner'] as const;
export type LocalSection = (typeof LOCAL_SECTIONS)[number];

const LOCAL_SECTION_LABELS: Record<LocalSection, string> = {
  beslut: 'Beslut',
  motioner: 'Motioner',
};

export interface PathLocation {
  level: Level;
  /** Place slug; undefined on national pages and on the pickers. */
  place?: string;
  /** Term named in the path; undefined where the path means the default term. */
  term?: string;
}

/** One council, both a region and a kommun. Its pages live under /region/. */
export const BOTH_LEVELS_PLACE = 'gotland';

const TERM_SEGMENT = /^\d{4}-\d{4}$/;
const asTerm = (segment: string | undefined) =>
  segment !== undefined && TERM_SEGMENT.test(segment) ? segment : undefined;

export function locatePath(path: string): PathLocation {
  const [first, second, third] = path.split('/').filter(Boolean);
  if (first !== 'region' && first !== 'kommun') return { level: 'nation', term: asTerm(first) };
  // A term right after the prefix is a picker's page for another period, not a place.
  const pickerTerm = asTerm(second);
  if (second === undefined || pickerTerm) return { level: first, term: pickerTerm };
  return { level: first, place: second, term: asTerm(third) };
}

/** The tabs to mark as current. Gotland is both a region and a kommun. */
export function activeLevels({ level, place }: PathLocation): Level[] {
  return level !== 'nation' && place === BOTH_LEVELS_PLACE ? ['region', 'kommun'] : [level];
}

/**
 * Whether the period bar of a page carries the level tabs. Local data is for the current term
 * only, so national pages of older terms have none. Local pages keep them on every period.
 */
export function showLevelTabs(level: Level, term: string, defaultTerm: string): boolean {
  return level !== 'nation' || term >= defaultTerm;
}

/** Where a tab leads: the start page, or the picker of the level (also from inside a place). */
export function levelHref(base: string, level: Level): string {
  return level === 'nation' ? base : `${base}${level}/`;
}

/**
 * The page a period link leads to from a local page: the place's (or picker's) own page for that
 * term, which for a term without data says so. Never a national page.
 */
export function localPeriodPath(
  { level, place }: PathLocation & { level: LocalLevel },
  term: string,
  defaultTerm: string,
): string {
  const placePart = place ? `${place}/` : '';
  const termPart = term === defaultTerm ? '' : `${term}/`;
  return `${level}/${placePart}${termPart}`;
}

export function isLocal(location: PathLocation): location is PathLocation & { level: LocalLevel } {
  return location.level !== 'nation';
}

/**
 * Header links of a place: the sections it has (none are known unless the page says so). The
 * pickers have none.
 */
export function localNavLinks(
  base: string,
  { level, place }: PathLocation,
  term: string,
  sections: readonly LocalSection[],
): { href: string; label: string; section: LocalSection }[] {
  if (level === 'nation' || !place) return [];
  return LOCAL_SECTIONS.filter((s) => sections.includes(s)).map((section) => ({
    href: `${base}${level}/${place}/${term}/${section}/`,
    label: LOCAL_SECTION_LABELS[section],
    section,
  }));
}
