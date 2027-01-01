/**
 * What the place pickers /region/ and /kommun/ list (docs/design/level-tabs.md, section 3). Pure
 * functions over the place records and local files, without Astro.
 */
import type { LocalMeeting, LocalMotions } from '../schema/local-meeting';
import { placesAtLevel, type Place, type PlaceLevel } from '../schema/place';
import { hasPlacePage, latestDecisions, latestMotions, placeName } from './place-page';

/** Above this many kommuner with data the section that lists them is left out. */
export const WITH_DATA_LIMIT = 40;

/** Why a marked place has nothing, in the list. Only a host that refuses us is said to block. */
export const ACCESS_REASONS: Record<NonNullable<Place['access']>['status'], string> = {
  refused: 'Webbplatsen blockerar automatiska program',
  'robots-disallowed': 'Webbplatsen ber automatiska program att inte hämta handlingarna',
};

export interface PickerEntry {
  /** `Borås`, `Region Skåne`. */
  name: string;
  /** Path below the site base; undefined for a place without a page. */
  path: string | undefined;
  /** Set on a marked place, whose documents we do not fetch. */
  reason: string | undefined;
}

function entry(place: Place, name: string, term: string): PickerEntry {
  return {
    name,
    path: hasPlacePage(place, term) ? `${place.level}/${place.slug}/` : undefined,
    reason: place.access && ACCESS_REASONS[place.access.status],
  };
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'sv');

/** The 21 regions, by their short name, each shown with its official one. */
export function regionEntries(places: readonly Place[], term: string): PickerEntry[] {
  return [...placesAtLevel(places, 'region')].sort(byName).map((p) => entry(p, placeName(p), term));
}

export interface KommunGroup {
  /** The region's short name: `Skåne`. */
  region: string;
  kommuner: PickerEntry[];
}

/** All kommuner by region. Gotland's is the region record, so it leads to /region/gotland/. */
export function kommunGroups(places: readonly Place[], term: string): KommunGroup[] {
  const regions = [...placesAtLevel(places, 'region')].sort(byName);
  const kommuner = placesAtLevel(places, 'kommun');
  return regions.map((region) => ({
    region: region.name,
    kommuner: kommuner
      .filter((k) => (k.level === 'kommun' ? k.region : k.slug) === region.slug)
      .sort(byName)
      .map((k) => entry(k, k.name, term)),
  }));
}

/** The places of a level we show decisions or motions from, by name; none above the limit. */
export function placesWithData(
  places: readonly Place[],
  level: PlaceLevel,
  meetings: readonly LocalMeeting[],
  motionLists: readonly LocalMotions[],
  term: string,
): PickerEntry[] {
  const found = placesAtLevel(places, level).filter(
    (p) =>
      latestDecisions(meetings, p, term, 1).length > 0 ||
      latestMotions(motionLists, meetings, p, term, 1).length > 0,
  );
  return found.length > WITH_DATA_LIMIT
    ? []
    : found.sort(byName).map((p) => entry(p, p.name, term));
}
