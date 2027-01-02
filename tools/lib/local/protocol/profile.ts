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
  /** The place's own headings inside an item, to the ones in `SECTION_HEADINGS` (text.ts). */
  headings: Readonly<Record<string, string>>;
  /**
   * A title may wrap early and runs to the case number line under it, however short its lines are.
   * Without one, the lengths of the lines decide.
   */
  titleRunsToCaseNumber: boolean;
  /** Local parties and other spellings, as the minutes write them, to party codes. */
  parties: Readonly<Record<string, string>>;
  /**
   * Capitalised words a title may keep (with or without a genitive s): the place's own names. Every
   * other capitalised word could be a person's, and the title is cut before it.
   */
  titleWords: readonly string[];
  /**
   * Names of districts, projects and organisations that titles alone may keep (`titleWords` also
   * clears URLs). A word, or a whole name of several words where one of them could be a person's.
   */
  titleNames: readonly string[];
}

const DEFAULT: MinutesProfile = {
  diarienummer: /\b[A-ZÅÄÖ]{1,6}[- ]?\d{4}[-/]\d{1,5}\b/,
  voteLists: ['named'],
  headings: {},
  titleRunsToCaseNumber: false,
  parties: {},
  titleWords: [],
  titleNames: [],
};

const PROFILES: Record<string, Partial<MinutesProfile>> = {
  'kommun/malmo': {
    diarienummer: /\bSTK-\d{4}-\d+\b/,
    parties: { Malmölistan: 'Mal', ML: 'Mal' },
    titleWords: ['Malmö', 'Malmöbor', 'Länsstyrelsen', 'Skåne'],
    titleNames: [
      ...['Hyllie', 'Jägersro', 'Malmöhus', 'MKB', 'NET', 'Residenset', 'Rådhus', 'Sydvatten'],
      'Forum för demokrati',
      'Fri från våld',
      'Ramar för upplåning',
      'Räddningstjänsten Syd',
      'Sydsvenska Handelskammaren',
    ],
  },
  'kommun/stockholm': {
    diarienummer: /\bKS \d{4}\/\d+\b/,
    voteLists: ['grouped'],
    titleWords: ['Stockholm'],
    titleNames: [
      ...['Bjursätragatan', 'Djursätra', 'Farsta', 'Färgarplan', 'Hammarbyhöjden', 'Hyppinge'],
      ...['Högdalen', 'Liljeholmen', 'Lövholmen', 'Nykroppagatan', 'Risinge', 'Rågsved'],
      ...['Stadshustornet', 'Storsthlm', 'Sätra', 'Södermalm', 'Tensta', 'Älvsjö', 'Årstafältet'],
      'Folkhem Ceder AB',
      'Högdalens Centrum Rangstaplan',
      'Nytt vattenverk Lovö Södra',
      'Stockholm Vatten',
    ],
  },
  'region/vastmanland': {
    diarienummer: /\b[A-ZÅÄÖ]{2,4}\d{6}\b/,
    voteLists: ['grouped'],
    titleWords: ['Västmanland', 'Västerås'],
    titleNames: [
      ...['Folktandvården', 'Godsstråket', 'Malmkärra', 'Uppsala'],
      'Mobilt Akutpsykiatriskt team',
      'Västmanlands Teater',
    ],
  },
  'region/ostergotland': {
    diarienummer: /\bRÖ \d{4}\/\d+\b/,
    voteLists: [],
    headings: {
      'Regionfullmäktiges beslut': 'Beslut',
      'Regionstyrelsens förslag till beslut': 'Förslag till beslut',
      'Regionledningskontorets förslag till beslut': 'Förslag till beslut',
      'Förslag till beslut på sammanträdet': 'Yrkanden',
      'Beskrivning av ärendet': 'Ärendet',
      Inlägg: 'Anteckning',
      // Over the account of a debated interpellation, right after the decision.
      Sammanträdet: 'Anteckning',
    },
    titleRunsToCaseNumber: true,
    titleWords: ['Östergötland', 'Östergötlands', 'Region'],
    titleNames: [
      ...['Arvodesbestämmelser', 'Avgiftsbestämmelser', 'Bas', 'Bedömning', 'Folktandvården'],
      ...[
        'Folktandvårdens',
        'Föredragningslistan',
        'Förvaltningsberättelse',
        'Granskning',
        'IT',
        'Meddelanden',
      ],
      ...[
        'Nulägesanalys',
        'Ordning',
        'Patientnämnden',
        'Reglering',
        'Samverkansnämnden',
        'Skänninge',
        'Sydöstra',
      ],
      ...['Treårsbudget', 'Utse', 'Återtagande'],
      'Hur skyddas förvaring',
    ],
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
