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

/** Capitalised words that are not part of a person's name, for the checks below. */
const NOT_A_NAME =
  /^(Region|Regionen|Kommun|Kommunen|Stad|Staden|Län|Länet|Sverige|AB|Stiftelsen|Förbundet|Motion|Interpellation|Fråga|Ledamot|Ersättare)$/;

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
    if (NOT_A_NAME.test(surname)) continue;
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

/** Two capitalised words in a row that are not at the start and not an organisation. */
function looksLikeName(text: string): boolean {
  const pattern = /(?<=\s)(\p{Lu}\p{Ll}+(?:-\p{Lu}\p{Ll}+)?)\s+(\p{Lu}\p{Ll}+)/gu;
  return [...text.matchAll(pattern)].some(
    (m) => !NOT_A_NAME.test(m[1]!) && !NOT_A_NAME.test(m[2]!),
  );
}

const GENERIC: Record<LocalItemKind, string> = {
  decision: 'Ärende',
  motion_answer: 'Motion',
  motions_filed: 'Anmälan av motioner',
  interpellation: 'Interpellation',
  election: 'Valärende',
  procedural: 'Ärende',
};

const TYPES = String.raw`(Svar på )?(Motion|Interpellation|Enkel fråga|Fråga|Medborgarförslag|Medborgarinitiativ|Initiativärende|Begäran|Ansökan|Skrivelse)(en)?`;
const CONNECTOR = String.raw`(om|angående|gällande|rörande|beträffande|kring|-|–|:)`;

/** "Motion Anna Andersson (V) om X" and "Interpellation från A (M) till B (S) om X" lose the names. */
function cutMover(title: string): { title: string; cut: boolean } {
  const head = new RegExp(`^${TYPES}`, 'u').exec(title);
  if (!head) return { title, cut: false };
  const rest = title.slice(head[0].length);
  const marks = [...rest.matchAll(partyMarks())];
  const from = new RegExp(String.raw`^\s+(av|från|till)\s+(?=.*?\p{Lu})`, 'u').test(rest);
  if (marks.length === 0 && !(from && looksLikeName(rest))) return { title, cut: false };
  const after = marks.length ? marks.at(-1)!.index + marks.at(-1)![0].length : 0;
  const connector = new RegExp(String.raw`(?<=\s)${CONNECTOR}(?=\s)`, 'u').exec(rest.slice(after));
  if (!connector) {
    // "Motion Anna A (S) En aktivare vardag": what follows the last party, if it is not a name.
    const tail = rest.slice(after).trim();
    const words = /^\p{Lu}[\p{Ll}]* \p{Ll}/u.test(tail) && !looksLikeName(` ${tail}`);
    return { title: marks.length && words ? `${head[0]}: ${tail}` : head[0], cut: true };
  }
  const subject = rest.slice(after + connector.index);
  const separator = /^[-–:]/.test(subject) ? (subject.startsWith(':') ? '' : ' ') : ' ';
  return { title: `${head[0]}${separator}${subject}`, cut: true };
}

/** "regiondirektör Anna Andersson": a title or role followed by a first and a last name. */
const AFTER_A_ROLE =
  /(?:direktör|chef|ledamot|ledamoten|ordförande|revisor|ombud|ombudsman|medborgare|stipendiat|pristagare)\s+\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}+/u;

export function safeTitle(raw: string, kind: LocalItemKind, names: KnownNames): string {
  const { title, cut } = cutMover(squash(raw));
  const personal = kind === 'election' || kind === 'interpellation' || kind === 'motion_answer';
  const named =
    hasPartyMark(title) ||
    AFTER_A_ROLE.test(title) ||
    [...names.full].some((name) => hasWord(title, name)) ||
    (personal && !cut && [...names.last].some((name) => hasWord(title, name))) ||
    ((kind === 'election' || kind === 'procedural') && looksLikeName(title));
  return !named && title ? title : GENERIC[kind];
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
  const capitalised = text.match(/(?<![\p{L}-])\p{Lu}[\p{L}-]*/gu) ?? [];
  return capitalised.every((word) => isPartyName(word, profile)) ? text : null;
}
