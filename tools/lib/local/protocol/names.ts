/**
 * Keeps people out of the two free texts that are stored, an item's title and what a yes and a no
 * stood for. No member, mover or private person is named in the output: where a name cannot be cut
 * out cleanly, a generic title or no meaning is returned instead.
 */
import type { LocalItemKind } from './types.ts';
import {
  escapeRegExp,
  hasPartyMark,
  isPartyName,
  partyCode,
  partyMarks,
  squash,
} from './parties.ts';
import type { MinutesProfile } from './profile.ts';

const WORD = String.raw`\p{Lu}[\p{L}'’\-]*`;
const PARTICLE = String.raw`(?:(?:af|von|van|de|da|der|el|al)\s+)`;
const NAME = String.raw`${WORD}(?:\s+${PARTICLE}*${WORD}){0,4}`;
const PARTY_MARK = partyMarks().source;

/** Words that can stand before "(P)" without being a surname. */
const NOT_A_SURNAME = /^(Region|Regionen|Kommun|Kommunen|Stad|Staden|Län|Länet|Ledamot|Ersättare)$/;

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

/** Capitalised words any title may keep. Listed words only: never a pattern a surname could fit. */
const ALLOWED = [
  'Region',
  'Regionen',
  'Kommun',
  'Sverige',
  'Europa',
  'Norra',
  'Södra',
  'Östra',
  'Västra',
  'EU',
  'AB',
  'HPV',
  'OPF',
  'KR',
  'IT',
  'LSS',
  'VA',
  'En',
  'Ett',
];

/** Definite and compound endings of places and institutions that Swedish surnames do not have. */
const PLACE_ENDING =
  /(gatan|vägen|torget|parken|skolan|höjden|holmen|hamnen|kajen|staden|området|sjukhuset|sjukhusen|rätten|styrelsen|nämnden|fullmäktige)s?$/;

/**
 * A first word that is a noun of the kind titles start with. Listed words and long compounds only,
 * so that a first name or a surname does not pass.
 */
const FIRST_WORD = new RegExp(
  '^(' +
    [
      String.raw`\p{L}{4,}(ning|ningen|ningar|ering|eringen|else|elser|ande|anden|ende|ation|ationer|beslut|rapport|budget|reglemente|program|strategi|frågor|ärende|ärenden|förslag|skrivelser|bokslut|regler|valet|avtal)s?`,
      'Svar|Frågestund|Reglemente|Utredning|Val|Valärenden?|Fyllnadsval|Upprop|Närvaro|Justering|Mötet|Mötets|Sammanträdet|Begäran|Ansökan|Inkomna|Besvarande|Utseende|Anmälan|Nyväckta|Bordlagda|Reviderat|Reviderad|Ekonomisk|Ny|Nya|Övriga|Gemensam|Förskola|Rekommendation|Överenskommelse|Uppdrag|Återrapport|Medborgarförslag|Motion|Interpellation|Entledigande|Ändring|Ansvar|Trafik|Beslut|Plan|Budget|Taxa|Policy|Fråga|Partistöd|Ärende|Avtackning|Utnämning|Gåva|Skrivelse|Avsägelse|Detaljplan|Vägledning|Delårsrapport|Revisionsrapport|Årsredovisning|Tillväxtkommissionen|Kommunstyrelsens|Kommunfullmäktiges|Regionfullmäktiges|Prisceremonier|Strategi|Avgift',
    ].join('|') +
    ')$',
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

const TYPES = String.raw`([Ss]var på )?([Mm]otion|[Ii]nterpellation|[Ee]nkel fråga|[Ff]råga|[Mm]edborgarförslag|[Mm]edborgarinitiativ|[Ii]nitiativärende)(en)?`;
const CONNECTOR = String.raw`(om|angående|gällande|rörande|beträffande|kring|-|–|:)`;

/** "Motion Anna Andersson (V) om X" and "Interpellation från A (M) till B (S) om X" lose the movers. */
function cutMover(title: string): string {
  const head = new RegExp(`^${TYPES}`, 'u').exec(title);
  if (!head) return title;
  const rest = title.slice(head[0].length);
  const marks = [...rest.matchAll(partyMarks())];
  if (marks.length === 0) return title;
  const after = marks.at(-1)!.index + marks.at(-1)![0].length;
  const connector = new RegExp(String.raw`(?<=\s)${CONNECTOR}(?=\s)`, 'u').exec(rest.slice(after));
  if (!connector) return head[0];
  const subject = rest.slice(after + connector.index);
  return `${head[0]}${subject.startsWith(':') ? '' : ' '}${subject}`;
}

/** Whether a word with a capital in it is known not to be a person's name. */
function explained(word: string, names: KnownNames, profile: MinutesProfile): boolean {
  const bare = word.replace(/s$/, '');
  if (names.last.has(word) || names.last.has(bare)) return false;
  // A title noun is no name wherever it stands: "Återrapport - Utredning av …".
  if (isPartyName(word, profile) || FIRST_WORD.test(word)) return true;
  if ([word, bare].some((w) => ALLOWED.includes(w) || profile.titleWords.includes(w))) return true;
  return /^\p{Lu}\p{Ll}{2,}/u.test(word) && PLACE_ENDING.test(word);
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
  const title = cutMover(squash(raw));
  const generic = { title: GENERIC[kind], shortened: title !== GENERIC[kind] };
  const words = [...title.matchAll(/[\p{L}\p{N}'’]+/gu)];
  const first = words[0]?.[0];
  if (!first || !/\p{Ll}/u.test(title)) return generic;
  if (names.last.has(first) || !(FIRST_WORD.test(first) || explained(first, names, profile))) {
    return generic;
  }
  const unclear =
    hasPartyMark(title) || [...names.full].some((name) => hasWord(title, name))
      ? words[1]
      : words.slice(1).find((w) => /\p{Lu}/u.test(w[0]) && !explained(w[0], names, profile));
  if (!unclear) return { title, shortened: squash(raw) !== title };
  if (kind !== 'decision' && kind !== 'procedural') return generic;
  // "el-Hajs": the cut is before the whole word, not at its capital.
  const at = title.slice(0, unclear.index).search(/\s\S*$/);
  const kept = title.slice(0, Math.max(at, 0)).replace(/[\s,;:\-–(”"]+$/u, '');
  return kept.split(' ').length < 2 || hasPartyMark(kept)
    ? generic
    : { title: `${kept} …`, shortened: true };
}

/**
 * What a yes or a no stood for, or null. Strict: after "Name (P)" has become the party, the only
 * capitalised words allowed are parties, so no other name can pass.
 */
export function safeMeaning(raw: string, profile: MinutesProfile): string | null {
  const text = squash(raw)
    .replace(new RegExp(String.raw`(?:${NAME})\s*\(([^()]{1,45})\)`, 'gu'), (_, party: string) => {
      const code = partyCode(party, profile, true);
      return code && code !== 'other' ? code : '\u0000';
    })
    .replace(/[.,;:]+$/, '');
  if (!text || text.includes('\u0000') || text.length > 200) return null;
  // Any word with a capital anywhere: "el-Hajs" counts.
  const capitalised = (text.match(/[\p{L}-]+/gu) ?? []).filter((w) => /\p{Lu}/u.test(w));
  return capitalised.every((word) => isPartyName(word, profile)) ? text : null;
}
