/**
 * The meeting page and the list of a term's decisions (docs/design/level-tabs.md, sections 5 and
 * 6): what each shows, which of them are built, and their Swedish text. Pure functions over the
 * place records and meeting files, without Astro.
 */
import { meetingFileName, type LocalItem, type LocalMeeting } from '../schema/local-meeting';
import type { Place, PlaceLevel } from '../schema/place';
import { longDate } from './decision-text';
import {
  byParagraph,
  decisionView,
  inPlace,
  isDecision,
  latestDecisions,
  ofPlace,
  type DecisionView,
} from './place-page';

export interface FiledMotion {
  paragraph: string;
  title: string;
}

export interface MeetingView {
  /**
   * The decisions and motion answers, in paragraph order. An election is here only when the council
   * votes on it or a party reserves itself: that is what the page would otherwise lose.
   */
  decisions: DecisionView[];
  /** The motions handed in at the meeting. */
  filed: FiledMotion[];
}

const onMeetingPage = (item: LocalItem) =>
  isDecision(item) ||
  (item.kind === 'election' && (item.votes.length > 0 || item.reservations.length > 0));

export function meetingView(meeting: LocalMeeting): MeetingView {
  const items = [...meeting.items].sort(byParagraph);
  return {
    decisions: items.filter(onMeetingPage).map((item) => decisionView(meeting, item)),
    filed: items
      .filter((item) => item.kind === 'motions_filed')
      .map(({ paragraph, title }) => ({ paragraph, title })),
  };
}

/** A meeting has a page when there is something to list, which takes minutes. */
export function hasMeetingPage(meeting: LocalMeeting): boolean {
  const { decisions, filed } = meetingView(meeting);
  return decisions.length + filed.length > 0;
}

export function meetingPagePaths(
  places: readonly Place[],
  meetings: readonly LocalMeeting[],
  level: PlaceLevel,
): { place: Place; meeting: LocalMeeting; date: string }[] {
  return places
    .filter((p) => p.level === level)
    .flatMap((place) =>
      meetings
        .filter((m) => m.level === place.level && m.place === place.slug && hasMeetingPage(m))
        .map((meeting) => ({ place, meeting, date: meetingFileName(meeting) })),
    );
}

/** Every term in which a place has a decision to list, with the decisions, newest first. */
export function decisionListPaths(
  places: readonly Place[],
  meetings: readonly LocalMeeting[],
  level: PlaceLevel,
  termIds: readonly string[],
): { place: Place; term: string; decisions: DecisionView[] }[] {
  return places
    .filter((p) => p.level === level)
    .flatMap((place) =>
      termIds.flatMap((term) => {
        const decisions = latestDecisions(meetings, place, term, Infinity);
        return decisions.length > 0 ? [{ place, term, decisions }] : [];
      }),
    );
}

export function hasDecisions(
  meetings: readonly LocalMeeting[],
  place: Place,
  term: string,
): boolean {
  return meetings.filter(ofPlace(place, term)).some((m) => m.items.some(isDecision));
}

const council = (level: PlaceLevel) =>
  level === 'region' ? 'Regionfullmäktige' : 'Kommunfullmäktige';

/** "Kommunfullmäktige i Borås 14 december 2026"; a region goes without "Region" here. */
export function meetingHeading(place: Place, meeting: LocalMeeting): string {
  return `${council(place.level)} ${place.preposition} ${place.name} ${longDate(meeting.date)}`;
}

/** Tells a second meeting of a day apart from the first in the window title. */
export function meetingTitle(place: Place, meeting: LocalMeeting): string {
  const nth = meeting.sequence === undefined ? '' : ` (möte ${meeting.sequence})`;
  return `${meetingHeading(place, meeting)}${nth}`;
}

export function meetingDescription(place: Place, meeting: LocalMeeting): string {
  const reserved = meetingView(meeting).decisions.some((d) => d.reservations.length > 0);
  return `Se vad ${council(place.level).toLowerCase()} ${place.preposition} ${place.name} beslutar den ${longDate(meeting.date)}${reserved ? ' och vilka partier som reserverar sig' : ''}.`;
}

export const decisionsHeading = (place: Place) => `Beslut ${inPlace(place)}`;

export const decisionsDescription = (place: Place) =>
  `Se vad fullmäktige ${inPlace(place)} beslutar, med de nyaste besluten först.`;
