/** getStaticPaths of the place and picker pages, shared by the region and kommun routes (src/local-pages/). */
import { getCollection } from 'astro:content';
import { decisionListPaths, hasDecisions, meetingPagePaths } from '@/lib/local-meeting-view';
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

const localData = async () => ({
  places: (await getCollection('places')).map((e) => e.data),
  meetings: (await getCollection('localMeetings')).map((e) => e.data),
});

export async function meetingPaths(level: PlaceLevel) {
  const { places, meetings } = await localData();
  return meetingPagePaths(places, meetings, level).map(({ place, meeting, date }) => ({
    params: { place: place.slug, date },
    props: { place, meeting, hasList: hasDecisions(meetings, place, meeting.term) },
  }));
}

export async function decisionPaths(level: PlaceLevel) {
  const { places, meetings } = await localData();
  const termIds = (await getTerms()).map((t) => t.id);
  return decisionListPaths(places, meetings, level, termIds).map(({ place, term, decisions }) => ({
    params: { place: place.slug, term },
    props: { place, term, decisions },
  }));
}

/** The pickers' own pages for the terms we have no data for. */
export async function pickerTermPaths() {
  const defaultTerm = await getDefaultTerm();
  return (await getTerms())
    .filter((t) => t.id !== defaultTerm)
    .map((t) => ({ params: { term: t.id }, props: { term: t.id } }));
}
