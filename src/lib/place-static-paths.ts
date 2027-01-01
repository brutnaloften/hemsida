/** getStaticPaths of the place and picker pages, shared by the region and kommun routes (src/local-pages/). */
import { getCollection } from 'astro:content';
import { placePagePaths } from '@/lib/place-page';
import { getDefaultTerm, getTerms } from '@/lib/term-data';
import type { LocalMeeting, LocalMotions } from '@/schema/local-meeting';
import type { Place, PlaceLevel } from '@/schema/place';

export interface PlaceData {
  places: Place[];
  meetings: LocalMeeting[];
  motionLists: LocalMotions[];
}

async function paths(level: PlaceLevel) {
  const places = (await getCollection('places')).map((e) => e.data);
  const termIds = (await getTerms()).map((t) => t.id);
  return placePagePaths(places, level, termIds, await getDefaultTerm());
}

/** The collections are read once here, not once a page. */
export async function overviewPaths(level: PlaceLevel) {
  const { overview } = await paths(level);
  const data = {
    places: (await getCollection('places')).map((e) => e.data),
    meetings: (await getCollection('localMeetings')).map((e) => e.data),
    motionLists: (await getCollection('localMotions')).map((e) => e.data),
  };
  return overview.map((place) => ({ params: { place: place.slug }, props: { place, data } }));
}

export async function olderTermPaths(level: PlaceLevel) {
  const { older } = await paths(level);
  return older.map(({ place, term }) => ({
    params: { place: place.slug, term },
    props: { place, term },
  }));
}

/** The pickers' own pages for the terms we have no data for. */
export async function pickerTermPaths() {
  const defaultTerm = await getDefaultTerm();
  return (await getTerms())
    .filter((t) => t.id !== defaultTerm)
    .map((t) => ({ params: { term: t.id }, props: { term: t.id } }));
}
