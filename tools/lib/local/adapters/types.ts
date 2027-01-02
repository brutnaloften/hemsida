/**
 * What an adapter does for `tools/lib/local/ingest.ts`: read a place's meeting list, and find the
 * minutes on a meeting's page. Both are pure functions of HTML; all fetching is the ingest's, through
 * `../fetch.ts`.
 */
export interface MeetingRef {
  /** The meeting's page, as the list links it. */
  url: string;
  date: string;
  /** Start time `HH:MM`, used to order two meetings on one day. */
  time?: string;
  /**
   * The minutes, where the list itself links them and a meeting has no page of its own. `url` is
   * then the list's with the date as its fragment, and no meeting page is fetched.
   */
  documents?: DocumentRef[];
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
  listMeetings(html: string, listUrl: string): MeetingRef[];
  /** Dates of files on the list that look like minutes and are not understood. */
  unread?(html: string, listUrl: string): string[];
  /** Further lists that a list points to, such as a folder per year of the term. */
  moreLists?(body: string, listUrl: string, term: string): string[];
  /** The page that lists the minutes, where that is not the meeting's own; none while there is none. */
  minutesPage?(body: string, meetingUrl: string): string | undefined;
  /** The minutes of the meeting; empty while there are none. */
  minutes(html: string, meetingUrl: string): DocumentRef[];
}
