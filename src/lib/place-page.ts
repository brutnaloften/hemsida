/**
 * What a region's or kommun's pages show (docs/design/level-tabs.md, sections 4 and 7): which
 * places have pages, the seats, the latest decisions and motions, and the Swedish text that
 * depends on them. Pure functions over the place records and local files, without Astro.
 */
import type { ResultTone } from '@/lib/decision-text';
import {
  meetingFileName,
  type LocalItem,
  type LocalMeeting,
  type LocalMotions,
  type LocalVote,
} from '../schema/local-meeting';
import type { Place, PlaceLevel, PlaceTerm } from '../schema/place';
import { countWord, joinNames, longDate } from './decision-text';

/** How many decisions and motions the overview lists. */
export const OVERVIEW_ROWS = 5;

/**
 * A place has pages when there is something to show: a link to its minutes, the seats of the
 * current term, or why we do not fetch from it. The others are plain text in the picker.
 */
export function hasPlacePage(place: Place, term: string): boolean {
  return (
    place.minutesUrl !== undefined || place.terms[term] !== undefined || place.access !== undefined
  );
}

/**
 * `/<level>/<slug>/` for every place with a page, at the level of its record (Gotland is a
 * region), and `/<level>/<slug>/<term>/` for each other published term.
 */
export function placePagePaths(
  places: readonly Place[],
  level: PlaceLevel,
  termIds: readonly string[],
  defaultTerm: string,
): { overview: Place[]; older: { place: Place; term: string }[] } {
  const overview = places.filter((p) => p.level === level && hasPlacePage(p, defaultTerm));
  const older = overview.flatMap((place) =>
    termIds.filter((t) => t !== defaultTerm).map((term) => ({ place, term })),
  );
  return { overview, older };
}

/** "Göteborg", "Region Skåne": a region goes by its official name, a kommun by its short one. */
export function placeName(place: Place): string {
  return place.level === 'region' ? place.officialName : place.name;
}

/** "i Borås", "i Region Skåne", "på Gotland" (the island's name, not "på Region Gotland"). */
export function inPlace(place: Place): string {
  const name = place.preposition === 'på' ? place.name : placeName(place);
  return `${place.preposition} ${name}`;
}

export const genitive = (name: string) => (/[sxz]$/i.test(name) ? name : `${name}s`);

/** "www.skane.se/x" -> "skane.se": the domain a link text names. */
export function linkDomain(url: string): string {
  return new URL(url).hostname.replace(/^www\./, '');
}

export interface SeatRow {
  code: string;
  name: string;
  seats: number;
}

export interface SeatGroup {
  /** `Styre`, `Opposition`, or `Mandat` where who governs is not confirmed. */
  label: string;
  role: 'government' | 'opposition' | undefined;
  seats: number;
  parties: SeatRow[];
}

export interface SeatSplit {
  councilSize: number;
  groups: SeatGroup[];
  /** "Styret har 39 av 77 mandat och är i minoritet."; undefined without a governing record. */
  sentence: string | undefined;
}

/** The council's seats, the governing parties first, each group by size. */
export function seatSplit(place: Place, term: PlaceTerm): SeatSplit {
  const names = new Map(place.parties.map((p) => [p.code, p.name]));
  const rows = Object.entries(term.seats)
    .map(([code, seats]) => ({ code, name: names.get(code) ?? code, seats }))
    .sort((a, b) => b.seats - a.seats);
  const group = (
    label: string,
    role: SeatGroup['role'],
    parties: SeatRow[],
  ): SeatGroup | undefined =>
    parties.length === 0
      ? undefined
      : { label, role, parties, seats: parties.reduce((sum, p) => sum + p.seats, 0) };
  const { governing } = term;
  if (!governing) {
    return {
      councilSize: term.councilSize,
      groups: [group('Mandat', undefined, rows)!],
      sentence: undefined,
    };
  }
  const governs = new Set(governing.parties);
  const styre = group(
    'Styre',
    'government',
    rows.filter((r) => governs.has(r.code)),
  )!;
  const opposition = group(
    'Opposition',
    'opposition',
    rows.filter((r) => !governs.has(r.code)),
  );
  return {
    councilSize: term.councilSize,
    groups: opposition ? [styre, opposition] : [styre],
    sentence: `Styret har ${styre.seats} av ${term.councilSize} mandat${governing.minority ? ' och är i minoritet' : ''}.`,
  };
}

export interface AccessNotice {
  heading: string;
  text: string;
}

/**
 * Why a marked place has no decisions. Only a host that refuses us is said to block; a
 * robots.txt asks automated programs not to fetch, and we do as it asks.
 */
export function accessNotice(place: Place): AccessNotice | undefined {
  const { access } = place;
  if (!access) return undefined;
  const name = placeName(place);
  const checked = `Vi kontrollerade webbplatsen den ${longDate(access.checked)}.`;
  if (access.status === 'refused') {
    return {
      heading: 'Vi har inga beslut härifrån',
      text: `${genitive(name)} webbplats ${access.host} blockerar automatisk hämtning, så vi har inte kunnat hämta några beslut. ${checked}`,
    };
  }
  return {
    heading: 'Vi hämtar inga beslut härifrån',
    text: `${genitive(name)} handlingar ligger på ${access.host}. Webbplatsen tillåter inte automatisk hämtning (robots.txt), och vi följer det. ${checked}`,
  };
}

export interface LocalParty {
  code: string;
  name: string;
}

export interface VoteView {
  /** Yes, no, abstain, absent; null where the minutes do not say. */
  totals: LocalVote['totals'];
  /** The parties with at least one member on the yes, no and abstain side. */
  sides: string[][];
  /** What a yes and a no stood for, and what the figures and chips do not show. */
  notes: string[];
}

const hasWording = (vote: LocalVote) => Boolean(vote.meaning.yes || vote.meaning.no);

/** `unreadAbove`: the row says once for all its votes that we could not read them. */
function voteView(vote: LocalVote, unreadAbove: boolean): VoteView {
  const notes: string[] = [];
  if (vote.meaning.yes) notes.push(`Ja: ${vote.meaning.yes}`);
  if (vote.meaning.no) notes.push(`Nej: ${vote.meaning.no}`);
  // A vote can be on a part or an amendment only, so one without wording must not pass for a vote
  // on the decision it is listed under.
  if (!hasWording(vote) && !unreadAbove) {
    notes.push('Vi har inte kunnat läsa vad omröstningen gällde.');
  }
  // Without this an unknown figure would look like 0. An unknown figure or party split may be in
  // the minutes and only unread by us, so the notes do not say that the minutes lack it.
  const noAbstain = vote.totals[2] === null;
  if (vote.detail === 'totals') {
    notes.push(
      noAbstain
        ? 'Vi har ingen uppgift om hur partierna röstade eller hur många som avstod.'
        : 'Vi har ingen uppgift om hur partierna röstade.',
    );
    return { totals: vote.totals, sides: [[], [], []], notes };
  }
  if (noAbstain) notes.push('Vi har ingen uppgift om hur många som avstår.');
  // Members without a party are in the figures but have no chip.
  if (vote.other?.slice(0, 3).some((n) => n)) {
    notes.push('Siffrorna omfattar även ledamöter utan parti.');
  }
  const sides = [0, 1, 2].map((i) =>
    Object.entries(vote.parties)
      .filter(([, row]) => (row[i] ?? 0) > 0)
      .map(([code]) => code),
  );
  return { totals: vote.totals, sides, notes };
}

/** What the bar says aloud. An unknown figure is left out, never read as 0. */
export function voteLabel([yes, no, abstain, absent]: LocalVote['totals']): string {
  return [
    `${yes} ja`,
    `${no} nej`,
    abstain === null ? undefined : `${abstain} avstår`,
    absent === null ? undefined : `${absent} frånvarande`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** The council's answer as a line, or undefined when the minutes give none that we could read. */
export function outcomeLabel(outcome: LocalItem['outcome']): string | undefined {
  switch (outcome) {
    case 'approved':
      return 'Fullmäktige säger ja';
    case 'rejected':
      return 'Fullmäktige säger nej';
    case 'answered':
      return 'Besvarad';
    case 'referred':
      return 'Fullmäktige skickar ärendet vidare';
    case 'tabled':
      return 'Fullmäktige skjuter upp beslutet';
    case 'withdrawn':
      return 'Återtaget';
    case 'lapsed':
      return 'Avskrivet';
    case 'other':
    case 'not_stated':
      return undefined;
  }
}

/** Only a yes or a no gets an icon; the other answers are neutral. */
export function outcomeTone(outcome: LocalItem['outcome'] | undefined): ResultTone {
  if (outcome === 'approved') return 'yes';
  return outcome === 'rejected' ? 'no' : 'neutral';
}

/** The same answer on a motion's own row, where what was withdrawn or dropped is the motion. */
function motionOutcomeLabel(outcome: LocalItem['outcome']): string | undefined {
  if (outcome === 'withdrawn') return 'Återtagen';
  if (outcome === 'lapsed') return 'Avskriven';
  return outcomeLabel(outcome);
}

/** The anchor of an item on its meeting page. */
export const itemAnchor = (paragraph: string) => `p${paragraph}`;

/** `kommun/boras/mote/2026-12-14/`, relative to the site base. */
export function meetingPath(
  meeting: Pick<LocalMeeting, 'level' | 'place' | 'date' | 'sequence'>,
): string {
  return `${meeting.level}/${meeting.place}/mote/${meetingFileName(meeting)}/`;
}

const itemPath = (meeting: LocalMeeting, paragraph: string) =>
  `${meetingPath(meeting)}#${itemAnchor(paragraph)}`;

export interface DecisionView {
  paragraph: string;
  /** The item on its meeting page, relative to the site base. */
  path: string;
  title: string;
  date: string;
  result: string | undefined;
  tone: ResultTone;
  /** A model read the result: the row tags it "AI". */
  modelRead?: boolean;
  /** "Utan omröstning", or that a vote's figures could not be read. */
  method: string | undefined;
  /** Said above the votes, when there are several and none of them has wording. */
  votesNote: string | undefined;
  votes: VoteView[];
  reservations: string[];
}

export function decisionView(meeting: LocalMeeting, item: LocalItem): DecisionView {
  const allUnread = item.votes.length > 1 && !item.votes.some(hasWording);
  return {
    paragraph: item.paragraph,
    path: itemPath(meeting, item.paragraph),
    title: item.title,
    date: meeting.date,
    result: outcomeLabel(item.outcome),
    tone: outcomeTone(item.outcome),
    ...(item.outcomeSource && { modelRead: true }),
    method:
      item.method === 'no_vote'
        ? 'Utan omröstning'
        : item.method === 'vote' && item.votes.length === 0
          ? 'Fullmäktige röstar, men vi har inte kunnat läsa röstsiffrorna.'
          : undefined,
    votesNote: allUnread
      ? `Vi har inte kunnat läsa vad de ${countWord(item.votes.length)} omröstningarna gällde.`
      : undefined,
    votes: item.votes.map((vote) => voteView(vote, allUnread)),
    reservations: item.reservations,
  };
}

export const ofPlace =
  (place: Place, term: string) => (f: { level: string; place: string; term: string }) =>
    f.level === place.level && f.place === place.slug && f.term === term;

export const byParagraph = (a: LocalItem, b: LocalItem) =>
  a.paragraph.localeCompare(b.paragraph, 'sv', { numeric: true });

/** What the lists of decisions show. Elections, interpellations and procedure are left out. */
export const isDecision = (item: LocalItem) =>
  item.kind === 'decision' || item.kind === 'motion_answer';

/** Newest meeting first, in paragraph order within it. */
export function latestDecisions(
  meetings: readonly LocalMeeting[],
  place: Place,
  term: string,
  limit = OVERVIEW_ROWS,
): DecisionView[] {
  return meetings
    .filter(ofPlace(place, term))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.sequence ?? 1) - (a.sequence ?? 1))
    .flatMap((meeting) =>
      meeting.items
        .filter(isDecision)
        .sort(byParagraph)
        .map((item) => decisionView(meeting, item)),
    )
    .slice(0, limit);
}

export interface MotionView {
  title: string;
  /** The answering item on its meeting page; absent without one. */
  path: string | undefined;
  filed: string | undefined;
  status: string | undefined;
  tone: ResultTone;
  /** A model read the answer `status` gives. */
  modelRead?: boolean;
  parties: string[];
}

/** Newest filed first; motions without a date last. */
export function latestMotions(
  lists: readonly LocalMotions[],
  meetings: readonly LocalMeeting[],
  place: Place,
  term: string,
  limit = OVERVIEW_ROWS,
): MotionView[] {
  const own = meetings.filter(ofPlace(place, term));
  return lists
    .filter(ofPlace(place, term))
    .flatMap((list) => list.motions)
    .sort((a, b) => (b.filed ?? '').localeCompare(a.filed ?? ''))
    .slice(0, limit)
    .map((motion) => {
      const { answer } = motion;
      const meeting =
        answer && own.find((m) => m.date === answer.date && m.sequence === answer.sequence);
      const item = meeting?.items.find((i) => i.paragraph === answer!.paragraph);
      // Only an item the meeting page lists has an anchor there.
      const path = item && isDecision(item) ? itemPath(meeting!, item.paragraph) : undefined;
      const status = {
        open: 'Väntar på svar',
        answered: (item && motionOutcomeLabel(item.outcome)) ?? 'Besvarad',
        withdrawn: 'Återtagen',
        lapsed: 'Avskriven',
        unknown: undefined,
      }[motion.status];
      const tone = outcomeTone(motion.status === 'answered' ? item?.outcome : undefined);
      return {
        title: motion.title,
        path,
        filed: motion.filed,
        status,
        tone,
        ...(motion.status === 'answered' && item?.outcomeSource && { modelRead: true }),
        parties: motion.parties,
      };
    });
}

/** The h1: how the place is governed until there are decisions or motions to show. */
export function placeHeading(place: Place, has: { decisions: boolean; motions: boolean }): string {
  const what = [has.decisions && 'beslut', has.motions && 'motioner'].filter(Boolean) as string[];
  if (what.length > 0) {
    const list = joinNames(what);
    return `${list[0]!.toUpperCase()}${list.slice(1)} ${inPlace(place)}`;
  }
  return place.terms && Object.keys(place.terms).length > 0
    ? `Så styrs ${placeName(place)}`
    : placeName(place);
}

export function placeDescription(
  place: Place,
  has: { decisions: boolean; motions: boolean },
): string {
  if (has.decisions && has.motions) {
    return `Se vad fullmäktige ${inPlace(place)} beslutar, vilka motioner partierna lägger fram och vilka partier som reserverar sig.`;
  }
  if (has.decisions) {
    return `Se vad fullmäktige ${inPlace(place)} beslutar och vilka partier som reserverar sig.`;
  }
  if (has.motions) {
    return `Se vilka motioner partierna lägger fram i fullmäktige ${inPlace(place)}.`;
  }
  if (Object.keys(place.terms).length === 0 && place.access) {
    return `Vi hämtar inga beslut från ${placeName(place)}. Se varför.`;
  }
  return `Se vilka partier som styr ${inPlace(place)} och hur mandaten i fullmäktige är fördelade.`;
}
