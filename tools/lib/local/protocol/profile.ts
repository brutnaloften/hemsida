/**
 * What differs between places' minutes. The core (parse.ts) has no branches per place: a place that
 * needs something else gets a field here. The defaults cover the layouts of the pilot places.
 */

/**
 * How a vote appendix lists the members:
 * - `named`: "Name (P), Ledamot Ja", running text or one per line;
 * - `columns`: a table where the column of an X is the vote (needs the layout text);
 * - `grouped`: a heading per answer ("Röstat JA") followed by the names;
 * - `sheets`: a printed sheet per vote from the voting system, with its figures and the names under
 *   "Följande personer har röstat: …";
 * - `numbered`: a list per vote headed "Voteringslista 2, bilaga 3", with "Ja - 67" figures and
 *   "Name (P) Ja" rows; the item cites the list's number;
 * - `attached`: a "Protokollsbilaga 58" per vote, a table of two members a row with the answer
 *   spelled out, closed by "Resultat 34 31"; the item cites the appendix's number;
 * - `summed`: a table per vote headed "Voteringslista nr. 2" at the end of its item, an X per member
 *   and "SUMMA:" with the figures (needs the grid layout);
 * - `seated`: an appendix per vote headed "Bilaga 2", "Antal Ja: 42" figures and a "Namn Parti Plats
 *   Funktion Resultat" table; the item cites the appendix's number;
 * - `resulted`: pages headed "Voteringsresultat" with the item's "§" number, "Antal Ja: 43" figures
 *   and "2 (M) Name Ledamot Ja" rows;
 * - `appended`: an appendix per vote headed "Bilaga § 100 Votering.", "Ja: 55" figures and one
 *   "seat name (P) Ja" row per member.
 */
import {
  GAVLEBORG_SHAPES,
  GOTEBORG_SHAPES,
  GOTLAND_SHAPES,
  HALLAND_SHAPES,
  KALMAR_SHAPES,
  OREBRO_LAN_SHAPES,
  JONKOPING_SHAPES,
  JONKOPING_KOMMUN_SHAPES,
  OREBRO_SHAPES,
  OSTERGOTLAND_SHAPES,
  STOCKHOLM_SHAPES,
  type PlaceShapes,
} from './shapes.ts';

export type VoteListFormat =
  | 'named'
  | 'columns'
  | 'grouped'
  | 'sheets'
  | 'numbered'
  | 'attached'
  | 'summed'
  | 'seated'
  | 'resulted'
  | 'appended';

export interface MinutesProfile {
  /** Matches the case number in the head of an item. */
  diarienummer: RegExp;
  voteLists: readonly VoteListFormat[];
  /** The place's own headings inside an item, to the ones in `SECTION_HEADINGS` (text.ts). */
  headings: Readonly<Record<string, string>>;
  /** A word split over two lines with a hyphen or a soft hyphen is joined. */
  joinWraps?: boolean;
  /**
   * Another body's handling retold inside an item: the lines from `from` up to `to` are not read, so
   * that its votes and reservations are not taken for the council's.
   */
  otherBodies?: { from: RegExp; to: RegExp };
  /**
   * A title may wrap early and runs to the case number line under it, however short its lines are.
   * Without one, the lengths of the lines decide.
   */
  titleRunsToCaseNumber?: boolean;
  /**
   * The line that leads into a decision ("Kommunfullmäktige beslutar:"): it is dropped, and so are
   * the dashes that mark its points.
   */
  decisionLead?: RegExp;
  /**
   * The points under the lead-in are each opened by "att" and a wide space, with no number or dash
   * to tell them apart.
   */
  attPoints?: boolean;
  /** The points under the lead-in may be marked with bullets, not only dashes. */
  bulletPoints?: boolean;
  /** Sentence shapes of this place alone (shapes.ts). */
  shapes?: PlaceShapes;
  /** Paragraphs adjusted apart are printed on their own, with numbers that are not consecutive. */
  paragraphGaps?: boolean;
  /** Each item prints its reservations under "Reservation", the last one too. */
  reservationSection?: boolean;
  /** Heads a correction that adds reservations; merged as an addition (`../merge.ts`). */
  correctionHeading?: string;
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
  /**
   * Whole phrases with capitals that are no person's name and that the wording of a vote may keep.
   */
  meaningNames?: readonly string[];
  /**
   * The title is every line up to the case number, a heading or a blank, however short the lines:
   * without it a short line that does not end mid-phrase ends the title.
   */
  titleUntilBreak?: boolean;
  /** The minutes open with a list of their paragraphs: those are the items, and no others. */
  contentsList?: boolean;
  /** Lines at the top or bottom of a page that are its header or footer, however few repeat them. */
  pageFurniture?: RegExp;
  /**
   * `pageFurniture` names every header and footer line, so no line is dropped for being repeated:
   * the lead-in of a decision would be, where it stands near the top of many pages.
   */
  furnitureOnly?: boolean;
  /** Lists of documents wrap a "§ 117" onto a line of its own, which is no paragraph heading. */
  wrappedReferences?: boolean;
  /**
   * The case number is printed in the title, in parentheses: it does not end the title (`titleTail`
   * takes it off), and only one in the title is stored.
   */
  caseNumberInTitle?: boolean;
  /** A line that ends the title of an item without a case number. */
  titleStop?: RegExp;
  /**
   * An item ends at its list of recipients: what is printed after it is an appendix, of which only
   * the vote lists are read.
   */
  endsAtRecipients?: boolean;
  /** A title names the movers after the subject ("… om X från A (M)"): they are taken off. */
  moversLast?: boolean;
  /**
   * What follows the number on a paragraph heading, the case number: no other line with a "§" is a
   * heading, and it is no part of the title.
   */
  headingHead?: RegExp;
  /**
   * A paragraph heading is its number alone on a line: "§ 3 Avgiftstyper" is a clause of an
   * appended regulation or tariff.
   */
  bareHeadings?: boolean;
  /** The end of a title that names who moved the matter: taken off. */
  titleTail?: RegExp;
  /** A passage in quotation marks in a decision is the adopted wording, not a decision of its own. */
  quotedWordings?: boolean;
  /** A line where the appendices begin: the last item ends there. */
  appendixStart?: RegExp;
  /** No other line begins them: an item's own text names appendices ("Bilaga 2 Ekonomiska …"). */
  appendixStartOnly?: boolean;
  /** Taken off each line before it is read: rules between parts, bullets before a wording. */
  lineMarks?: readonly RegExp[];
  /**
   * Lines that begin a section that has no heading of its own. `afterSentence`: only where the line
   * before ends a sentence, and not inside the decision.
   */
  sectionStarts?: readonly { pattern: RegExp; heading: string; afterSentence?: boolean }[];
}

const DEFAULT: MinutesProfile = {
  diarienummer: /\b[A-ZÅÄÖ]{1,6}[- ]?\d{4}[-/]\d{1,5}\b/,
  voteLists: ['named'],
  headings: {},
  parties: {},
  titleWords: [],
  titleNames: [],
};

const PROFILES: Record<string, Partial<MinutesProfile>> = {
  'kommun/goteborg': {
    diarienummer: /\bSLK-\d{4}-\d{5}\b/u,
    voteLists: ['seated'],
    headings: {
      'Protokollsutdrag skickas till': 'Expedieras till',
      // Over "Protokollet under denna paragraf förklaras omedelbart justerat".
      Justering: 'Anteckning',
      'Tidigare behandling': 'Ärendet',
      Handling: 'Handlingar i ärendet',
      Handlingar: 'Handlingar i ärendet',
      'Omröstning - Huvudvotering': 'Omröstning',
    },
    headingHead: /^Ärendenummer(?!\p{L})/u,
    // The board's or a claim's proposal, in whose words the decision then stands.
    decisionLead:
      /^\s*Enligt (?:(?:kommunstyrelsens|(?:kommun)?fullmäktiges presidiums|arvodesberedningens|valberedningens) förslag|(?:återremiss)?yrkande(?:t)? från [\p{Lu}, ]+(?: och \p{Lu}{1,3})?):\s*$/u,
    bulletPoints: true,
    appendixStart: /^\s*(?:BILAGA|Bilaga) 1\s*$/u,
    appendixStartOnly: true,
    // A file of paragraphs adjusted at once skips numbers.
    paragraphGaps: true,
    furnitureOnly: true,
    pageFurniture:
      /^\s*(?:Protokoll nr \d+|Sammanträdesdatum: \d{4}-\d\d-\d\d|Kommunfullmäktige|Göteborgs Stad [Kk]ommunfullmäktige,? protokoll(?: \d+ \(\d+\))?|\d+ \(\d+\))\s*$/u,
    reservationSection: true,
    endsAtRecipients: true,
    titleUntilBreak: true,
    shapes: GOTEBORG_SHAPES,
    parties: { D: 'DEM' },
    titleWords: ['Göteborg', 'Göteborgs'],
    // What follows a heading without a blank line, and may name people.
    titleStop:
      /^(?:Fråga 1(?!\d)|Kommunfullmäktiges tidigare|Med anledning av|Länsstyrelsen har)(?!\p{L})/u,
    titleNames: [
      ...[
        'AI',
        'Angered',
        'Anmälan',
        'Anteckning',
        'Antagande',
        'Arendal',
        'Arbetet',
        'Implementering',
        'Bergums',
        'Avsägelse',
        'Avsägelser',
        'Bemyndigande',
        'Communityskolan',
        'E6',
        'Förteckning',
        'Frågestund',
        'Gårdsten',
        'Göteborgsregionens',
        'Halvtidsuppföljning',
        'Hemställan',
        'IM',
        'Information',
        'Kompletterande',
        'LOV',
        'Länsstyrelsens',
        'Lokala',
        'Nämndernas',
        'Ny',
        'Ordningsfråga',
        'Parentation',
        'Redovisning',
        'Revidering',
        'Ringön',
        'Räddningstjänsten',
        'Räddningstjänstförbundet',
        'Rävebergsvägen',
        'Stad',
        'Stads',
        'Stadsrevisionens',
        'Storgöteborg',
        'Tolkförmedling',
        'Uppdrag',
        'Utbetalning',
        'Val',
        'Valberedningens',
        'Västs',
        'Änggårdsbergen',
        'Ändringar',
        'Översyn',
        'Kommunfullmäktiges',
        'Kommunalförbundet',
        'Packhuskajen',
        'Lindholmen',
        'Älvsborg',
      ],
      ...[
        'Förvaltnings AB Framtiden',
        'Göteborgs Hamn AB',
        'Norra Älvstranden Utveckling AB',
        'Öxnäs',
        'Tumlehed',
        'Bergums-Högen',
        'Stora Hamnkanalen',
        'Stora Tullhuset',
        'Härlanda tjärn',
        'Långedrags båtvarv',
        'Fiskebäcks hamn',
        'Lilla hjärtat',
        'Broströmska stiftelsen',
        'Stiftelsen Dalheimers donation',
        'Stiftelsen Göteborgs Ungdomsbostäder',
        'Stiftelsen Wilhelm och Martina Lundgrens Vetenskapsfond',
        'Wilhelm och Martina Lundgrens Understödsfond',
      ],
    ],
  },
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
    shapes: OSTERGOTLAND_SHAPES,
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
  'kommun/uppsala': {
    diarienummer: /\b[A-Z]{2,4}-\d{4}-\d{5}\b/,
    voteLists: ['grouped'],
    parties: { UP: 'UPDEM' },
    titleWords: ['Uppsala'],
    titleNames: [
      ...['Delårsuppföljning', 'Godkännande', 'Inlämnade', 'Inträdesordning', 'IOP'],
      ...['Funktionsrätt', 'Jälla', 'Jällagymnasiet', 'Justitieombudsmannens', 'Kulturlyftet'],
      ...['Löten', 'Storvreta', 'Tantjour', 'UKK'],
      'Gunsta Busshållplats',
      'IK Sirius',
      'Ko på rot',
      'Stadsskogens naturreservat',
      'Svenska Kommun Försäkrings AB',
      'Uppsala konsert & kongress',
      'Uppsala konsert och kongress',
    ],
    titleUntilBreak: true,
    moversLast: true,
  },
  'kommun/orebro': {
    diarienummer: /\bKs \d{1,5}\/20\d\d\b/,
    voteLists: [],
    headings: {
      Ärendebeskrivning: 'Ärendet',
      Yrkande: 'Yrkanden',
      Proposition: 'Propositionsordning',
    },
    decisionLead: /^\s*Kommunfullmäktige beslutar:\s*$/u,
    shapes: OREBRO_SHAPES,
    parties: { ÖrP: 'ÖrP' },
    titleUntilBreak: true,
    paragraphGaps: true,
    reservationSection: true,
    titleWords: ['Örebro', 'Örebros'],
    titleNames: [
      ...['AI', 'Aktieöverlåtelse', 'Drottninggatan', 'FINSAM', 'Fullmäktiges', 'Kommunstyrelse'],
      ...['Kumbro', 'Lekeberg', 'Meetings', 'Ordning', 'QR', 'Resecentrum', 'Reviderade'],
      ...['Revisionskollegiet', 'Riktlinjer', 'Sammanträdestider', 'Skattesats', 'Stadsrevisionen'],
      ...['Södercity', 'Upprättande', 'Välkomsthälsning', 'Årsredovisning', 'Ölmbrotorp'],
      ...['Örebroporten', 'Övergripande', 'ÖSB'],
      'Närkes Kil',
      'Kilsmo',
      'Ej',
      'Enkel',
    ],
  },
  'region/stockholm': {
    // Not the protocol's own number, which every page header carries.
    diarienummer: /(?<!PROTOKOLL {1,3})\bRS \d{4}-\d{4}\b(?! {0,3}PROTOKOLL)/u,
    voteLists: ['sheets'],
    headings: {
      'I ärendet yttrar sig': 'Yttranden',
      'I ärendet yttrade sig': 'Yttranden',
      'Särskilda uttalanden': 'Särskilda yttranden',
      'Skickas till': 'Expedieras till',
    },
    decisionLead:
      /^\s*(?:Regionfullmäktige|Fullmäktige) beslut(?:ar|ade)(?: även)? följande[.:]\s*$/u,
    contentsList: true,
    reservationSection: true,
    pageFurniture:
      /^\s*(?:Regionfullmäktige|(?:RS \d{4}-\d{4} )?PROTOKOLL(?: RS \d{4}-\d{4})?|\d{4}-\d\d-\d\d(?: ?[–-] ?\d{4}-\d\d-\d\d)?|Ordförande Justerare Exp\. datum Sign\.|\d{1,3} \(\d{1,3}\))\s*$/u,
    titleStop: /^Inled(?:s|des) kl\./u,
    endsAtRecipients: true,
    shapes: STOCKHOLM_SHAPES,
    titleUntilBreak: true,
    titleWords: ['Stockholm', 'Stockholms', 'Region'],
    titleNames: [
      ...['Arvodesreglemente', 'Befrielse', 'Bekräftande', 'Bordlagd', 'Delårsrapport'],
      ...['Entledigande', 'Folktandvården', 'Förnyat', 'Genomförandeavtal', 'Hagabron'],
      ...['Hagastaden', 'Hemställan', 'Inledning', 'Kommunalförbundet', 'Landstingshuset'],
      ...['Locum', 'LOCUM', 'Länsplan', 'Partiöverenskommelse', 'Reglemente', 'Reglementen'],
      ...['Reviderade', 'Roslagsbanans', 'Räntmästartrappan', 'Saltsjöbanan', 'SKR', 'SL'],
      ...['Slutregleringsavtal', 'Stiftelsernas', 'Södertörn', 'Tillkännagivande'],
      ...['Tvärförbindelse', 'Valberedningens', 'Årsredovisning', 'Årsredovisningar'],
      'AB Storstockholms Lokaltrafik',
      'För anmälan',
      'kvarter 15, Sapienza',
      'Mälartorgets busshållplats',
      'Program Saltsjöbanan',
      'Roslagsbanans Fordon',
      'SL Nya Tunnelbanan AB',
      'Svenskt Ambulansflyg',
      'Waxholms Ångfartygs AB',
    ],
  },
  'region/jonkopings-lan': {
    diarienummer: /(?<=Diarienummer:\s{0,3})RJL \d{4}\/\d+\b/u,
    voteLists: ['numbered'],
    headings: { Omröstningsresultat: 'Omröstning' },
    decisionLead: /^\s*Regionfullmäktige\s*$/u,
    bulletPoints: true,
    furnitureOnly: true,
    wrappedReferences: true,
    pageFurniture:
      /^\s*(?:PROTOKOLL|Regionfullmäktige|Sammanträdesdatum|\d{4}-\d\d-\d\d|Protokollsutdrag, bestyrkande|Sida \d+ av \d+|Signature reference: [\w-]+)\s*$/u,
    reservationSection: true,
    titleUntilBreak: true,
    shapes: JONKOPING_SHAPES,
    parties: { VD: 'VD', Vårddemokraterna: 'VD' },
    titleWords: ['Jönköping', 'Jönköpings', 'Region'],
    titleNames: [
      ...['AER', 'AI', 'Airport', 'ALMI', 'Almi', 'Anmälningsärenden', 'Assemblyn', 'Avslutning'],
      ...[
        'Delårsrapport',
        'Demokratiberedningen',
        'European',
        'Frågor',
        'Inkallelseordning',
        'Intern',
      ],
      ...['Inrättande', 'Interpellationer', 'Invest', 'Kommunalförbundet'],
      ...['Krösatågen', 'Kungörelse', 'Nämnd', 'Småland'],
      ...['Patientnämnden', 'Regionens', 'Regionråd', 'Regionrevisionen', 'Regionrevisionens'],
      ...[
        'Regions',
        'Regionstyrelsen',
        'Skattesats',
        'Stärk',
        'Säkrad',
        'Öppnande',
        'Överlämnande',
      ],
      ...['Viltförvaltningsdelegationen', 'Övervakningsnämnden'],
      'Bostadsbyggen i Jönköping AB',
      'Finnvedens Samordningsförbund',
      'Höglandets Samordningsförbund',
      'Jönköping Airport AB',
      'Kommunalt forum',
      'Parlamentariska nämnden',
      'RJL Tågdepån Nässjö AB',
      'RJL Älghunden 4 AB',
      'Samordningsförbundet Södra Vätterbygden',
      'Samverkansnämnden för sydöstra sjukvårdsregionen',
      'TvNo Textilservice AB',
      'Regionsamverkan Sydsverige',
      'Svenskt ambulansflyg',
      'Länsstyrelsen',
    ],
  },
  'kommun/jonkoping': {
    diarienummer: /\bKs\/\d{4}:\d+\b/u,
    voteLists: ['resulted'],
    headings: {
      'Kommunfullmäktiges beslut': 'Beslut',
      'Kommunstyrelsens förslag till kommunfullmäktiges beslut': 'Förslag till beslut',
      'Beslutet expedieras till:': 'Expedieras till',
      'Anmäls vid sammanträdet': 'Anteckning',
    },
    joinWraps: true,
    otherBodies: {
      from: /^\s*(?!Kommunfullmäktiges )\p{Lu}[\p{L} -]+s behandling \d{4}-\d\d-\d\d\s*$/u,
      to: /^\s*(?:Kommunfullmäktiges behandling \d{4}-\d\d-\d\d|Beslut)\s*$/u,
    },
    decisionLead:
      /^\s*På förslag av (?:ålderspresidenten|ordföranden) beslutar kommunfullmäktige följande:\s*$/u,
    bulletPoints: true,
    // Points are marked with symbol-font dashes, bullets and "o".
    lineMarks: [/^\s*[\uF02D\u25AA\u2212]\s*/u, /^\s*[•–-]\s+(?=\p{Lu})/u, /^\s*o\s+(?=\p{Lu})/u],
    // The list of notifications that is printed after the decision to file it.
    // The council's own handling, which follows another body's reservations.
    // The budget's parts have no headings, and each follows the reservations of the one before.
    sectionStarts: [
      { pattern: /^\s*Sidan\s+\d+\s+av\s+\d+\s*$/u, heading: 'Handlingar i ärendet' },
      { pattern: /^\s*Kommunfullmäktiges behandling \d{4}-\d\d-\d\d\s*$/u, heading: 'Anteckning' },
      {
        pattern:
          /^\s*(?:Taxa för |Säryrkande|Huvudförslagen(?: |$)|Det noteras att |Kommunfullmäktige har (?:därmed )?beslutat|Reservationer finns redovisade|För utseende av motförslag|(?:Härefter|Ordföranden) (?:ställer|fastställer|godkänner)|\p{Lu}[\p{L}-]+(?: \p{Lu}[\p{L}-]+)+s \((?:\p{Lu}{1,2})\) (?:avslags)?yrkande)/u,
        heading: 'Beslutsgång',
        afterSentence: true,
      },
    ],
    furnitureOnly: true,
    pageFurniture:
      /^\s*(?:Sida \d+ av \d+|Justerandes sign(?:\s+Utdragsbestyrkande)?|Utdragsbestyrkande|Sammanträdesprotokoll|Kommunfullmäktige(?: \d{4}-\d\d-\d\d)?|\d{4}-\d\d-\d\d)\s*$/u,
    reservationSection: true,
    titleUntilBreak: true,
    bareHeadings: true,
    // The last item is followed by the documents it adopts, tariffs with paragraphs among them.
    endsAtRecipients: true,
    shapes: JONKOPING_KOMMUN_SHAPES,
    titleWords: ['Jönköping', 'Jönköpings'],
    // In the heading of a fee that is voted on.
    meaningNames: ['LSS'],
    titleNames: [
      ...['Avsiktsförklaring', 'Bostadsbyggandet', 'Driftstöd', 'Fiskevårdsplan', 'Förteckning'],
      ...['Godkännande', 'Inledning', 'Jönköpingsförslag', 'Koncernbidrag', 'Kulturplan'],
      ...['Lokalprogram', 'Meddelanden', 'Nominering', 'Redaktionella', 'Samverkansforum'],
      ...['Sammanträdesplan', 'Seniorernas', 'SMR', 'Tjänstgöringsordning', 'Upphävande'],
      ...['Uppdaterade', 'Utdelning', 'Utökning', 'Yttrande', 'Våtmarksplan', 'Översyn'],
      // Places, and the bodies named after them.
      ...['Axamos', 'Bankeryds', 'Dunkehallaravinen', 'Gislaveds', 'Habo', 'Kortebovägen'],
      ...['Lekeryd', 'Lovsjö', 'Mullsjö', 'Månsarpsskolan', 'Stallkvarn', 'Svarttorp', 'Torsvik'],
      ...['Åsasjön', 'Åsastigen'],
      'Bostads AB Vätterhem',
      'Jönköping Airport',
      'Jönköpings Rådhus AB',
      'Näringslivets hus i Jönköping AB',
      'Samordningsförbundet Södra Vätterbygden',
      'Trafikplats Torsvik',
    ],
  },
  'region/kalmar-lan': {
    diarienummer: /\bRS \d{4}\/\d+\b/u,
    voteLists: ['attached'],
    headings: {
      Bakgrund: 'Ärendet',
      Yttrande: 'Yttranden',
      Överläggning: 'Yrkanden',
      Förslag: 'Beslutsgång',
      Handling: 'Handlingar i ärendet',
      Handlingar: 'Handlingar i ärendet',
    },
    headingHead: /^Ärendenummer(?!\p{L})/u,
    quotedWordings: true,
    titleTail: /,? ställd av [^]*$/u,
    titleStop: /^Revisorerna informerar(?!\p{L})/u,
    appendixStart: /^\s*(?:UNDERSKRIFTSSIDA|Protokollsbilaga \d+)\s*$/u,
    lineMarks: [
      // The signature stamp can run into the first line of an appendix.
      /^\s*Comfact Signature Referensnummer: \d+SE(?=Protokollsbilaga)/u,
      /^\s*-{3}\s*$/u,
      /^\s*•\s+(?=\p{Lu})/u,
      /^\s*[-–]\s+(?=Ledamot som )/u,
    ],
    sectionStarts: [
      { pattern: /^\s*Expedier(?:at till|ad):/u, heading: 'Expedieras till' },
      {
        pattern:
          /^\s*(?:Efter (?:avslutad|att) |(?:Ordföranden?|Ålderspresidenten|Han|Hon) (?:frågar|finner)|Omröstning(?:en)? (?:begärs|genomförs)|Under behandlingen av )/u,
        heading: 'Beslutsgång',
        afterSentence: true,
      },
    ],
    pageFurniture:
      /^\s*(?:SAMMANTRÄDESPROTOKOLL|Regionfullmäktige|Sammanträdesdatum|Datum|Sida|\d{4}-\d\d-\d\d|Sida \d+ av \d+|(?:Sida )?\d{1,3} \(\d{1,3}\)|Region Kalmar län|Comfact Signature Referensnummer: \w+?(?:Region Kalmar län)?)\s*$/u,
    furnitureOnly: true,
    reservationSection: true,
    titleUntilBreak: true,
    shapes: KALMAR_SHAPES,
    titleWords: ['Kalmar', 'Region'],
    titleNames: [
      ...[
        'AI',
        'Anmälningsärenden',
        'Besluts',
        'Ekonomiskt',
        'Energieffektiviseringsplan',
        'Nationell',
      ],
      ...['Förlängning', 'Godkännande', 'Information', 'Inkallelseordning', 'Inriktnings'],
      ...['Inriktningsbeslut', 'Länsstyrelsen', 'Nominering', 'Ombyggnad', 'Regional'],
      ...['Regionplan', 'Samordnare', 'Tillägg', 'Växande', 'Återredovisning', 'Överlämning'],
      ...['CT', 'MR', 'NATO', 'TBE', 'EGTC', 'Regler', 'Regionsamverkan', 'Länssjukhuset'],
      'Borglanda flygplats',
      'Kalmar Öland Airport AB',
      'Kalmar Läns Pensionskapitalförvaltning AB',
      'Kalmar Läns Trafik AB',
      'Almi Småland och öarna AB',
      'Samordningsförbundet i Kalmar län',
      'Sydöstra sjukvårdsregionen',
      'Öresundståg AB',
      'Krösatågen AB',
      'Regionsamverkan Sydsverige',
      'Svenskt Ambulansflyg',
      'EGTC Euroregion Baltic Youth Council',
      'EGTC Euroregion Baltic',
      'Strategiskt partnerskap Småland och Öarna',
      'Förvaltningsrätten i Linköping',
      'förvaltningsrätten i Linköping',
      'förvaltningsrätten i Växjö',
      'Göta hovrätt',
      'AB Transitio',
      'E22 AB',
      'Kommuninvest ekonomisk förening',
      'Västerviks sjukhus',
      'Löf - regionernas ömsesidiga försäkringsbolag',
    ],
  },
  'region/halland': {
    // On a line of its own; one in running text is another matter's.
    diarienummer: /(?<=^[^\S\n]*)RS\d{6}(?=[^\S\n]*$)/mu,
    voteLists: ['columns'],
    headings: { 'Regionfullmäktiges handläggning av ärendet': 'Beslutsgång' },
    titleUntilBreak: true,
    shapes: HALLAND_SHAPES,
    titleWords: ['Halland', 'Hallands', 'Vårdval', 'Region'],
    titleNames: [
      ...['Information', 'Nominering', 'Nutritionsöverenskommelsens', 'Presentation'],
      'Regionpensionärsrådets',
      ...['Uppföljande', 'Viltförvaltningsdelegationen'],
      'Stiftelsen Hallands Länsmuseer',
      'Teater Halland AB',
      'Omvärlds- och framtidsanalys',
    ],
    meaningNames: ['Vårdval Specialiserad öppenvård Halland'],
  },
  'region/gavleborg': {
    diarienummer: /\bRS \d{4}\/\d+\b/u,
    caseNumberInTitle: true,
    titleTail: / ?\(RS \d{4}\/\d+\)$/u,
    voteLists: ['summed'],
    // A party alone after these words, which would otherwise make the whole title generic.
    lineMarks: [
      /(?<=Anmälan av (?:gruppledare|motion för fortsatt beredning)) \((?:S|M|SD|V|C|KD|L|MP|SVG)\)/u,
    ],
    furnitureOnly: true,
    pageFurniture:
      /^\s*(?:(?:\d{1,3} \(\d{1,3}\))?\s*Protokoll|Sammanträdesdatum|Regionfullmäktige\s+\d{4}-\d\d-\d\d|Justerande sign\s+Utdragsbestyrkande|\d{1,3} \(\d{1,3}\))\s*$/u,
    titleUntilBreak: true,
    shapes: GAVLEBORG_SHAPES,
    parties: { SVG: 'SJPG', 'Sjukvårdspartiet Gävleborg': 'SJPG' },
    titleWords: ['Gävleborg', 'Gävleborgs', 'Gävle', 'Region'],
    titleNames: [
      ...['AB', 'Allmän', 'Avgiftshandbok', 'Behovet', 'Bobygden', 'Bollnäs', 'BUP'],
      ...['Byggnadsinvestering', 'Det', 'Etablera', 'Falun', 'Flickors', 'Folkteatern', 'För'],
      ...['Företagshälsovårdsnämnden', 'Förstärkt', 'Ge', 'Generalplan', 'Hudiksvall'],
      ...['Hudiksvalls', 'Inrätta', 'Jämlikhetsmotion', 'KOL', 'Låneram', 'Lära', 'ME', 'CFS'],
      ...['Mobila', 'Nordanstig', 'Personalpolitisk', 'Plexus', 'Polisförberedande'],
      ...['Professionella', 'Sandviken', 'Skattesats', 'Snabbspår', 'Stockholm', 'Stärk'],
      ...['Sjukhus', 'Söderhamns', 'TalTjänst', 'TBE', 'Tillgänglighet', 'Uppgradering'],
      ...['Utveckla', 'Utveckling', 'Västerbergs', 'Välkommen', 'Vad', 'Hur', 'Årsredovisning'],
      ...[
        'Öppna',
        'Övervikt',
        'Öka',
        'Yttrandefrihet',
        'Ökad',
        'Angående',
        'Om',
        'Samordningsförbund',
      ],
      ...['Stärkta', 'Föräldraskapsstöd', 'Instifta', 'Främja', 'En', 'Förbättrad'],
      ...['Är', 'Vill', 'Vet', 'Varför', 'Från', 'I'],
      'Din Hälsocentral',
      'Stiftelsen Folkteatern',
      'Folktandvården',
      'Närsjukhus',
    ],
  },
  'region/orebro-lan': {
    diarienummer: /(?<=Diarienummer:\s{0,3})\d{2}RS\d+\b/u,
    voteLists: [],
    headings: { 'Skickas till': 'Expedieras till', 'Fortsättning yrkanden': 'Yrkanden' },
    decisionLead: /^\s*Regionfullmäktige beslutar\s*$/u,
    attPoints: true,
    titleUntilBreak: true,
    titleStop:
      /^(?:Regionfullmäktiges (?:ordförande|ålderspresident)|Ordföranden (?:meddelar|avslutade)|Region Örebro län har beslutat|Företas upprop)(?!\p{L})/u,
    reservationSection: true,
    shapes: OREBRO_LAN_SHAPES,
    parties: { ÖrP: 'ÖrP', Örp: 'ÖrP' },
    titleWords: ['Örebro', 'Region'],
    titleNames: [
      'Chief Compliance Officer',
      ...[
        'Aktuell',
        'Allmän',
        'Besvarande',
        'Protokollsjustering',
        'Resurser',
        'Sammanträdets',
        'Skrivelser',
      ],
      ...['Fellingsbro', 'Tobiasregistret', 'Upprop', 'Utdelning', 'Årsredovisningar'],
    ],
  },
  'region/gotland': {
    // After its label only: one in running text is another matter's.
    diarienummer: /(?<=Ärendenummer:\s{0,3})RS \d{4}\/\d+\b/u,
    voteLists: ['appended'],
    headings: {
      'Regionfullmäktiges beslut': 'Beslut',
      'Ärendets behandling under mötet': 'Beslutsgång',
      'Skickas till': 'Expedieras till',
      // A correction printed on its own, which adds the reservations left out of the minutes.
      Rättelse: 'Reservation',
    },
    correctionHeading: 'Rättelse',
    // "RF § 219 Val av justerare", and the bullets before the points of a decision.
    lineMarks: [/^\s*RF (?=§ ?\d{1,4} \p{Lu})/u, /^\s*[·•]\s+/u],
    furnitureOnly: true,
    pageFurniture:
      /^\s*(?:Regionfullmäktige|Region Gotland|Sammanträdesdatum(?: \d{4}-\d\d-\d\d)?|\d{4}-\d\d-\d\d|Protokoll|Sida \d+ \(\d+\)|Digital justering)\s*$/u,
    reservationSection: true,
    titleUntilBreak: true,
    shapes: GOTLAND_SHAPES,
    // Printed for a member who has left a party.
    parties: { O: 'other', '--': 'other' },
    titleWords: ['Gotland', 'Gotlands', 'Visby', 'Region'],
    // Words of the titles, none of them a person's name.
    titleNames: [
      ...['Angående', 'Avsägelser', 'Barn', 'Bolag', 'Bubbelbadet', 'Den', 'Enkla', 'Erbjud'],
      ...['Exploateringsplan', 'Filmstrategi', 'Förlängd', 'Försäljning', 'Förrådet'],
      ...['Gotlandsförslag', 'Gotlandshem', 'Handläggningen', 'Hemse', 'Hemställan', 'Hur'],
      ...['Individrapportering', 'Information', 'Konstmuseum', 'Kulturpris', 'Lanternan'],
      ...['Motverka', 'Nämnder', 'Omarbeta', 'Pensionsmedelspolicy', 'Program', 'Regionråd'],
      'Revisorer',
      ...['Rodret', 'Råd', 'Solbergaområdet', 'Stiftelser', 'Södervärnskolans', 'Södra', 'Taxor'],
      ...['TBE', 'Tillgänglig', 'Tilläggsanslag', 'Utveckling', 'Utvärdering', 'Övrig'],
      'Östercentrum',
    ],
  },
};

/** The profile of `level/slug`; the defaults for a place without one. */
export const minutesProfile = (place: string): MinutesProfile => ({
  ...DEFAULT,
  ...PROFILES[place],
});
