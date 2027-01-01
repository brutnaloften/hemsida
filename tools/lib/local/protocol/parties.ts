/** Party names and abbreviations as minutes write them, to the codes that are stored. */
import type { MinutesProfile } from './profile.ts';

const NATIONAL = ['S', 'M', 'SD', 'V', 'C', 'KD', 'L', 'MP'];

const NAMES: Record<string, string> = {
  'arbetarepartiet socialdemokraterna': 'S',
  'socialdemokratiska arbetarpartiet': 'S',
  socialdemokraterna: 'S',
  moderaterna: 'M',
  sverigedemokraterna: 'SD',
  vänsterpartiet: 'V',
  centerpartiet: 'C',
  kristdemokraterna: 'KD',
  liberalerna: 'L',
  'miljöpartiet de gröna': 'MP',
  miljöpartiet: 'MP',
};

const NO_PARTY = /^(-|–|politiskt obunden|obunden|oberoende|partilös|opolitisk)$/i;

export const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * A party code, `other` for a member without a party, or undefined for something not recognised.
 * `abbreviations`: also take an unknown upper-case abbreviation as a local party's, which is only
 * safe where the parenthesis is known to hold a party (a vote list).
 */
export function partyCode(
  raw: string,
  profile: MinutesProfile,
  abbreviations = false,
): string | 'other' | undefined {
  const name = squash(raw);
  if (NO_PARTY.test(name)) return 'other';
  const local = Object.entries(profile.parties).find(
    ([alias]) => alias.toLowerCase() === name.toLowerCase(),
  );
  if (local) return local[1];
  const national = NATIONAL.find((code) => code === name.toUpperCase());
  if (national) return national;
  const byName = NAMES[name.toLowerCase()];
  if (byName) return byName;
  return abbreviations && /^[A-ZÅÄÖ]{1,4}$/.test(name) ? name : undefined;
}

/** Party names (also in the genitive) found in a text, as codes. */
export function partiesNamed(text: string, profile: MinutesProfile): string[] {
  const names = [...Object.keys(NAMES), ...Object.keys(profile.parties)];
  const found: string[] = [];
  let rest = squash(text).toLowerCase();
  // Longest first, so that "arbetarepartiet socialdemokraterna" is taken whole.
  for (const name of names.sort((a, b) => b.length - a.length)) {
    const pattern = new RegExp(`(?<!\\p{L})${escapeRegExp(name.toLowerCase())}s?(?!\\p{L})`, 'gu');
    if (!pattern.test(rest)) continue;
    rest = rest.replace(pattern, ' ');
    const code = partyCode(name, profile);
    if (code && code !== 'other') found.push(code);
  }
  return found;
}

/**
 * The party marks of a text, "(S)", "(-)", "(båda M)"; not "(or)" or "(Storstadspaketet)". A new
 * regexp each time, for `matchAll` and `replace`.
 */
export const partyMarks = () =>
  /\((?:(?:båda|alla) )?((?:\p{Lu}\p{L}{0,3})|[-–]|partilös|oberoende|obunden|(?=\p{Lu})[\p{L} ]*(?:partiet|demokraterna|Moderaterna|Liberalerna)[\p{L} ]*|Politiskt obunden)\)/gu;

export const hasPartyMark = (text: string) => partyMarks().test(text);

export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a word is a party's name, possibly in the genitive. */
export const isPartyName = (word: string, profile: MinutesProfile) =>
  partyCode(word, profile) !== undefined ||
  partyCode(word.replace(/s$/, ''), profile) !== undefined;
