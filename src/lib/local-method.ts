/**
 * What the method page says about regions and kommuner, computed from the place records and
 * meeting files so that no figure or place is written by hand. Pure functions, without Astro.
 */
import type { LocalMeeting } from '../schema/local-meeting';
import type { Place, PlaceLevel } from '../schema/place';
import { isDecision, ofPlace, placeName } from './place-page';

export interface CoveredPlace {
  name: string;
  /** Date of the first meeting we have a decision from. */
  since: string;
}

export interface MarkedPlaces {
  level: PlaceLevel;
  names: string[];
}

export interface LocalMethod {
  /** The places we have decisions from, by name. */
  covered: CoveredPlace[];
  /** Decisions and motion answers, and how many of them have a vote. */
  decisions: number;
  voted: number;
  /** Places whose site blocks automated fetching. */
  refused: string[];
  /** Places whose documents are on a site whose robots.txt disallows fetching. */
  disallowed: MarkedPlaces[];
}

const byName = (a: string, b: string) => a.localeCompare(b, 'sv');

export function localMethod(
  places: readonly Place[],
  meetings: readonly LocalMeeting[],
  term: string,
): LocalMethod {
  const covered: CoveredPlace[] = [];
  let decisions = 0;
  let voted = 0;
  for (const place of places) {
    let since: string | undefined;
    for (const meeting of meetings.filter(ofPlace(place, term))) {
      const items = meeting.items.filter(isDecision);
      if (items.length === 0) continue;
      decisions += items.length;
      voted += items.filter((item) => item.method === 'vote').length;
      if (since === undefined || meeting.date < since) since = meeting.date;
    }
    if (since !== undefined) covered.push({ name: placeName(place), since });
  }

  const marked = (status: 'refused' | 'robots-disallowed', level?: PlaceLevel) =>
    places
      .filter((p) => p.access?.status === status && (level === undefined || p.level === level))
      .map(placeName)
      .sort(byName);

  return {
    covered: covered.sort((a, b) => byName(a.name, b.name)),
    decisions,
    voted,
    refused: marked('refused'),
    disallowed: (['region', 'kommun'] as const).flatMap((level) => {
      const names = marked('robots-disallowed', level);
      return names.length > 0 ? [{ level, names }] : [];
    }),
  };
}
