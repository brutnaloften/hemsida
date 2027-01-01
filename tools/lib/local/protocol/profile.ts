/**
 * What differs between places' minutes. The core (parse.ts) has no branches per place: a place that
 * needs something else gets a field here. The defaults cover the layouts of the pilot places.
 */

/**
 * How a vote appendix lists the members:
 * - `named`: "Name (P), Ledamot Ja", running text or one per line;
 * - `columns`: a table where the column of an X is the vote (needs the layout text);
 * - `grouped`: a heading per answer ("Röstat JA") followed by the names.
 */
export type VoteListFormat = 'named' | 'columns' | 'grouped';

export interface MinutesProfile {
  /** Matches the case number in the head of an item. */
  diarienummer: RegExp;
  voteLists: readonly VoteListFormat[];
  /** Local parties and other spellings, as the minutes write them, to party codes. */
  parties: Readonly<Record<string, string>>;
  /**
   * Capitalised words a title may keep (with or without a genitive s): the place's own names. Every
   * other capitalised word could be a person's, and the title is cut before it.
   */
  titleWords: readonly string[];
}

const DEFAULT: MinutesProfile = {
  diarienummer: /\b[A-ZÅÄÖ]{1,6}[- ]?\d{4}[-/]\d{1,5}\b/,
  voteLists: ['named'],
  parties: {},
  titleWords: [],
};

const PROFILES: Record<string, Partial<MinutesProfile>> = {
  'kommun/malmo': {
    diarienummer: /\bSTK-\d{4}-\d+\b/,
    parties: { Malmölistan: 'Mal', ML: 'Mal' },
    titleWords: ['Malmö', 'Malmöbor', 'Länsstyrelsen', 'Skåne'],
  },
  'kommun/stockholm': {
    diarienummer: /\bKS \d{4}\/\d+\b/,
    voteLists: ['grouped'],
    titleWords: ['Stockholm'],
  },
  'region/vastmanland': {
    diarienummer: /\b[A-ZÅÄÖ]{2,4}\d{6}\b/,
    voteLists: ['grouped'],
    titleWords: ['Västmanland', 'Västerås'],
  },
  'region/halland': {
    diarienummer: /\bRS\d{6}\b/,
    voteLists: ['columns'],
    titleWords: ['Halland', 'Vårdval'],
  },
};

/** The profile of `level/slug`; the defaults for a place without one. */
export const minutesProfile = (place: string): MinutesProfile => ({
  ...DEFAULT,
  ...PROFILES[place],
});
