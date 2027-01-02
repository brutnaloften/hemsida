/**
 * What an adapter does for `tools/lib/local/ingest.ts`: read a place's meeting list, and find the
 * minutes on a meeting's page. Both are pure functions of a response; all fetching is the ingest's, through
 * `../fetch.ts`.
 */
export interface MeetingRef {
  /** The meeting's page for people: what is stored. As the list links it, where it links one. */
  url: string;
  /** What `minutes` reads, when that is not the page. */
  source?: string;
  date: string;
  /** Start time `HH:MM`, used to order two meetings on one day. */
  time?: string;
  /**
   * The minutes, where the list itself links them and a meeting has no page of its own. `url` is
   * then the list's with the date as its fragment, and no meeting page is fetched.
   */
  documents?: DocumentRef[];
  /** Further pages with minutes of the same meeting, such as paragraphs adjusted at once. */
  also?: string[];
}

export interface DocumentRef {
  /** As the meeting page links it. This, never the URL after redirects, is stored. */
  url: string;
  /** The host's file name for the document. */
  id: string;
  /** The link's text. */
  label: string;
}

export interface Adapter {
  listMeetings(body: string, listUrl: string): MeetingRef[];
  /** Dates of files on the list that look like minutes and are not understood. */
  unread?(body: string, listUrl: string): string[];
  /** Further lists that a list points to, such as a folder per year of the term. */
  moreLists?(body: string, listUrl: string, term: string): string[];
  /** The page that lists the minutes, where that is not the meeting's own; none while there is none. */
  minutesPage?(body: string, meetingUrl: string): string | undefined;
  /** The minutes of the meeting; empty while there are none. */
  minutes(body: string, sourceUrl: string): DocumentRef[];
  /** What stays the same when a meeting's page moves; without it the URL is the meeting's key. */
  meetingKey?(url: string): string;
}
