/**
 * Keeps people out of the two free texts that are stored, an item's title and what a yes and a no
 * stood for. No member, mover or private person is named in the output: where a name cannot be cut
 * out cleanly, a generic title or no meaning is returned instead.
 */
import type { LocalItemKind } from './types.ts';
import { escapeRegExp, isPartyName, partyCode, partyMarks, squash } from './parties.ts';
import type { MinutesProfile } from './profile.ts';

const WORD = String.raw`\p{Lu}[\p{L}'’\-]*`;
const PARTICLE = String.raw`(?:(?:af|von|van|de|da|der|el|al)\s+)`;
const NAME = String.raw`${WORD}(?:\s+${PARTICLE}*${WORD}){0,4}`;
const PARTY_MARK = partyMarks().source;

/** Words that can stand before "(P)" without being a surname. */
const NOT_A_SURNAME =
  /^(Region|Regionen|Kommun|Kommunen|Kommunfullmäktige|Regionfullmäktige|Stad|Staden|Län|Länet|Ledamot|Ersättare|Motion|Fråga|Interpellation|Gävleborg)$/;

/**
 * Abbreviations of job titles that look like a party mark, as in "… Officer (CCO)". The words before
 * one are not a name next to a party, and it is not a party in a title.
 */
const NOT_A_PARTY = new Set(['CCO', 'SMR', 'VIP']);

export interface KnownNames {
  /** "Anna Andersson". */
  full: Set<string>;
  /** "Andersson". */
  last: Set<string>;
}

/** Every name the document writes next to a party. Used only to filter; never returned. */
export function namesIn(text: string): KnownNames {
  const full = new Set<string>();
  const last = new Set<string>();
  const pattern = new RegExp(String.raw`(${NAME})\s*${PARTY_MARK}`, 'gu');
  for (const match of squash(text).matchAll(pattern)) {
    if (NOT_A_PARTY.has(match[2]!)) continue;
    const words = match[1]!.split(' ');
    const surname = words.at(-1)!;
    if (NOT_A_SURNAME.test(surname)) continue;
    if (surname.length > 2) last.add(surname);
    if (words.length > 1) {
      // A title such as "Borgarrådet" may precede the name: keep the last two words too.
      full.add(words.join(' '));
      full.add(words.slice(-2).join(' '));
    }
  }
  return { full, last };
}

const hasWord = (text: string, word: string) =>
  new RegExp(`(?<![\\p{L}])${escapeRegExp(word)}s?(?![\\p{L}])`, 'u').test(text);

/**
 * Capitalised words any title may keep. Listed words only: no pattern or ending, since a surname
 * could fit it. Add a word only if it cannot be a person's name.
 */
export const ALLOWED = new Set(
  (
    'Region Regionen Kommun Sverige Europa Norra Södra Östra Västra Hovrätten EU AB HPV OPF KR IT LSS VA En Ett ' +
    // Nouns that start a title, or the part after a dash.
    'Anmälan Anmälningar Anmälningsärenden Ansvar Ansökan Arvodering Arvodesregler Avsägelse Avskrivning Avslutning ' +
    'Avtackning Begäran Beslut Besvarande Bestämmelser Bordlagda Budget Delårsrapport Detaljplan Ekonomisk Entledigande ' +
    'Fastställande Fråga Frågestund Fyllnadsval Förskola Förslag Gemensam Genomförandebeslut Gåva Hållbarhetsrapport ' +
    'Inkomna Inriktningsbeslut Interpellation Justering Kommunfullmäktiges Kommunstyrelsens Medborgarförslag Motion Mål ' +
    'Mötet Mötets Närvaro Ny Nya Nyväckta Partistöd Policy Prisceremonier Redovisning Regionfullmäktiges Reglemente ' +
    'Rekommendation Reviderad Reviderat Revidering Revisionsrapport Riktlinjer Sammanträdet Skrivelse Stadsgemensam ' +
    'Strategi Svar Tecknande Tillväxtkommissionen Trafik Upprop Uppdrag Uppräkning Utnämning Utredning Utseende ' +
    'Val Valförslag Valärende Valärenden Vägledning Återrapport Ändring Överenskommelse Överlåtelse Övriga ' +
    'Antagande Arbetsordning Arvoden Avtalssamverkan Avveckling Bordläggning Borgensram Centrala Demokratiberedning ' +
    'Exploateringsavtal Fastighets Finanspolicy God Granskning Hälso Investeringsstrategi Kollektivtrafiknämnd Ledning ' +
    'Lokalanskaffning Miljöredovisning Minnesdokument Objektsgodkännande Omställningsstöd Organisation Patientnämnd ' +
    'Protokoll Rapport Regionplan Regionstyrelse Regional Regler Revisionsrapport Revisorernas Sammanträdesdagar SoL ' +
    'Taxa Tillstånd Uppdatering Uppföljning Valberedning Återrapportering ' +
    // Common words the pilot's titles also capitalise, and abbreviations of plans and rules.
    'Ajournering Allmänpolitisk Anförande Anordna Arbetsmarknad Avfallstaxa Avsägelser Bestämmande Budgetdebatt ' +
    'Centrum DP Dp Enklare Entledigad Ersätt FM Finans Forum Funktionsstöd Föredragningspromemoria Förlängning ' +
    'Förvaltningsrätten Ingen Inför Inledningsanförande Kommunfullmäktige Kultur Linje Miljö Minoritetsåterremiss ' +
    'Nytt Projekt Regionfullmäktige Reinvesteringsprogram Renovering Riksväg Samlad Skifte Skola Slutgiltig Slutlig ' +
    'Stadsbyggnad Stadshus Stadshuset Särskild Teknik Tertialrapport Yttrandefrihets Äldreomsorg Öp'
  ).split(' '),
);

/** Names of more than one word that hold a word which alone could be a person's. */
const PHRASES = ['Svea hovrätt'];

/**
 * A property designation ("Hyllie 20:1", "fastigheterna Älvsjö 1:1 och Cikadan 1"): the official
 * name of a piece of land, never a person's.
 */
const PROPERTY = String.raw`\p{Lu}[\p{Ll}\-]+ \d+(?::\d+)?`;
const PROPERTIES = new RegExp(
  String.raw`(?<!\p{L})[Ff]astighete(?:n|rna) ${PROPERTY}(?:(?:,| och)(?: del av(?: fastigheten)?)? ${PROPERTY})*|(?<!\p{L})\p{Lu}[\p{Ll}\-]+ \d+:\d+`,
  'gu',
);

/** The party marks of a title; "(OPF)" and other listed abbreviations are not parties. */
const titleMarks = (text: string) =>
  [...text.matchAll(partyMarks())].filter((m) => !ALLOWED.has(m[1]!) && !NOT_A_PARTY.has(m[1]!));

const MOVER = String.raw`(?:${NAME})\s*${PARTY_MARK}`;
/** "bifallen motion av A (M) och B (S) om X", anywhere in a title: the movers go. */
const MOVERS_INSIDE = new RegExp(
  String.raw`(?<=(?<!\p{L})[Mm]otion(?:en)? )(?:av|från) ${MOVER}(?:(?:,| och) ${MOVER})* (?=(?:om|angående|gällande|rörande) )`,
  'gu',
);

/** "… om X från A (M) och B (S) m.fl." where a place names the movers after the subject. */
const TRAILING_MOVERS = new RegExp(
  String.raw` (?:från|av) (?:${NAME})(?: m\.fl\.)?\s*${PARTY_MARK}(?:(?:,| och) (?:${NAME})\s*${PARTY_MARK})*(?: m\.fl\.)?$`,
  'u',
);

const GENERIC: Record<LocalItemKind, string> = {
  decision: 'Ärende',
  motion_answer: 'Motion',
  motions_filed: 'Anmälan av motioner',
  interpellation: 'Interpellation',
  election: 'Valärende',
  procedural: 'Ärende',
};

const TYPES = String.raw`([Ss]var på |(?:(?:[Bb]ordlagd|[Åå]terremitterad) )+)?([Mm]otion|[Ii]nterpellation|[Ee]nkel fråga|[Ff]råga|[Mm]edborgarförslag|[Mm]edborgarinitiativ|[Ii]nitiativärende)(en)?`;
const CONNECTOR = String.raw`(om|angående|gällande|rörande|beträffande|kring|-|–|:)`;

/** "Motion Anna Andersson (V) om X" and "Interpellation från A (M) till B (S) om X" lose the movers. */
function cutMover(title: string): string {
  const head = new RegExp(`^${TYPES}`, 'u').exec(title);
  if (!head) return title;
  const rest = title.slice(head[0].length);
  const marks = titleMarks(rest);
  if (marks.length === 0) return title;
  const after = marks.at(-1)!.index + marks.at(-1)![0].length;
  const connector = new RegExp(String.raw`(?<=\s)${CONNECTOR}(?=\s)`, 'u').exec(rest.slice(after));
  if (!connector) return head[0];
  const subject = rest.slice(after + connector.index);
  return `${head[0]}${subject.startsWith(':') ? '' : ' '}${subject}`;
}

const MOTION_SUBJECT = new RegExp(
  String.raw`^(?:Svar på |Besvarande av |(?:(?:[Bb]ordlagd|[Åå]terremitterad) )+)?[Mm]otion ?${CONNECTOR} `,
  'u',
);

/** Whether a word with a capital in it is known not to be a person's name. */
function explained(word: string, names: KnownNames, profile: MinutesProfile): boolean {
  const bare = word.replace(/s$/, '');
  if (names.last.has(word) || names.last.has(bare)) return false;
  if (isPartyName(word, profile)) return true;
  return [word, bare].some(
    (w) =>
      ALLOWED.has(w) ||
      NOT_A_PARTY.has(w) ||
      profile.titleWords.includes(w) ||
      profile.titleNames.includes(w),
  );
}

/**
 * The title with every known name of more than one word, and every property designation, in lower
 * case, so that their capitals need no other explanation. The length and the positions are kept.
 * One holding a surname the document writes next to a party stays as it is.
 */
function maskKnown(title: string, names: KnownNames, profile: MinutesProfile): string {
  const lower = (found: string) =>
    (found.match(/[\p{L}]+/gu) ?? []).some((word) => names.last.has(word))
      ? found
      : found.toLowerCase();
  const phrases = [...PHRASES, ...profile.titleNames.filter((n) => n.includes(' '))];
  let out = title;
  for (const phrase of phrases) {
    const pattern = new RegExp(`(?<![\\p{L}])${escapeRegExp(phrase)}(?![\\p{L}])`, 'gu');
    out = out.replace(pattern, lower);
  }
  out = out.replace(PROPERTIES, lower);
  // A property's name is often a surname too, so it is cleared elsewhere only where it names the
  // project: "fastigheten Cikadan 1, projekt Cikadan", but not before another capitalised word.
  const properties = [...title.matchAll(PROPERTIES)].flatMap(
    (m) => m[0].match(/\p{Lu}[\p{Ll}\-]+(?= \d)/gu) ?? [],
  );
  for (const word of properties) {
    const pattern = new RegExp(
      `(?<=(?<![\\p{L}])[Pp]rojekt(?:et)? )${escapeRegExp(word)}(?![\\p{L}\\-]| \\p{Lu})`,
      'gu',
    );
    out = out.replace(pattern, lower);
  }
  return out;
}

export interface SafeTitle {
  title: string;
  /** Something was left out because it could not be cleared of names. */
  shortened: boolean;
}

/**
 * Keeps only what is known to be free of names: every word with a capital after the first must be
 * explained. A decision's title is cut before the first that is not; other kinds, whose titles
 * carry movers and candidates, become generic.
 */
export function safeTitle(
  raw: string,
  kind: LocalItemKind,
  names: KnownNames,
  profile: MinutesProfile,
): SafeTitle {
  const full = squash(raw);
  const own = profile.moversLast ? full.replace(TRAILING_MOVERS, '') : full;
  const title = cutMover(own).replace(MOVERS_INSIDE, '');
  const generic = { title: GENERIC[kind], shortened: title !== GENERIC[kind] };
  const masked = maskKnown(title, names, profile);
  const words = [...masked.matchAll(/[\p{L}\p{N}'’]+/gu)];
  const first = words[0]?.[0];
  if (!first || !/\p{Ll}/u.test(title)) return generic;
  // A first word that the mask lowered begins a known name.
  const masks = title.slice(words[0]!.index, words[0]!.index + first.length) !== first;
  if (!masks && !explained(first, names, profile)) {
    return generic;
  }
  const unclear =
    titleMarks(title).length > 0 || [...names.full].some((name) => hasWord(title, name))
      ? words[1]
      : words.slice(1).find((w) => /\p{Lu}/u.test(w[0]) && !explained(w[0], names, profile));
  // A title that ran on past the lines read already ends in "…".
  if (!unclear) return { title, shortened: squash(raw) !== title || title.endsWith('…') };
  // A motion's subject may be cut too; other kinds carry movers and candidates.
  const subject = kind === 'motion_answer' && MOTION_SUBJECT.test(title);
  if (kind !== 'decision' && kind !== 'procedural' && !subject) return generic;
  // "el-Hajs": the cut is before the whole word, not at its capital.
  const at = title.slice(0, unclear.index).search(/\s\S*$/);
  const kept = title.slice(0, Math.max(at, 0)).replace(/[\s,;:\-–(”"]+$/u, '');
  return kept.split(' ').length < (subject ? 3 : 2) || titleMarks(kept).length > 0
    ? generic
    : { title: `${kept} …`, shortened: true };
}

/** "Name (P)" in a wording, with the title that would be left in front of the party. */
const MEANING_MOVER = new RegExp(
  String.raw`(?:(?<!\p{L})(?:[Kk]ommunalrådet|[Oo]ppositionsrådet)\s+)?(?:${NAME})\s*\(([^()]{1,45})\)`,
  'gu',
);
/** What makes the name before it a genitive. */
const OWNED = /^ (?:\p{Ll}*yrkanden?|förslag)(?!\p{L})/u;

/**
 * What a yes or a no stood for, or null. Strict: after "Name (P)" has become the party, the only
 * capitalised words allowed are parties and the place's `meaningNames`, each only as the whole
 * phrase, so no other name can pass. A name right before "yrkande" or "förslag" is in the
 * genitive, which the party code then takes too: "C:s yrkande".
 */
export function safeMeaning(raw: string, profile: MinutesProfile): string | null {
  const text = squash(raw)
    .replace(MEANING_MOVER, (found: string, party: string, at: number, all: string) => {
      const code = partyCode(party, profile, true);
      if (!code || code === 'other') return '\u0000';
      return OWNED.test(all.slice(at + found.length)) ? `${code}:s` : code;
    })
    .replace(/[.,;:]+$/, '');
  if (!text || text.includes('\u0000') || text.length > 200) return null;
  // Any word with a capital anywhere: "el-Hajs" counts.
  const rest = (profile.meaningNames ?? []).reduce(
    (left, name) =>
      left.replace(new RegExp(`(?<![\\p{L}-])${escapeRegExp(name)}(?![\\p{L}-])`, 'gu'), ' '),
    text,
  );
  const capitalised = (rest.match(/[\p{L}-]+/gu) ?? []).filter((w) => /\p{Lu}/u.test(w));
  return capitalised.every((word) => isPartyName(word, profile)) ? text : null;
}
