/**
 * Names out of an item's text before a model reads it. A word with a capital is kept only if it is
 * a party's, a listed word, or one the document also writes in lower case and never beside a party;
 * every other one becomes "X". Stricter than needed on purpose: what is lost is context.
 */
import { isPartyName, squash } from './parties.ts';
import { ALLOWED, type KnownNames } from './names.ts';
import type { MinutesProfile } from './profile.ts';

const WORD = /\p{L}[\p{L}'’\-]*/gu;

/** Words that often only ever start a sentence in minutes. */
const STARTERS = new Set(
  (
    'Att Den Det De Enligt Efter Vid Med Mot Till Från För Om Och Inga Ingen Samtliga Därefter Därmed ' +
    'Beslut Beslutet Beslutsgång Ordföranden Fullmäktige Regionfullmäktige Kommunfullmäktige ' +
    'Regionfullmäktiges Kommunfullmäktiges Regionstyrelsen Kommunstyrelsen Regionstyrelsens ' +
    'Kommunstyrelsens Motionen Förslaget Ärendet Yrkanden Omröstning Reservationer Anser ' +
    // The verbs that open a point of a decision.
    'Godkänner Fastställer Beviljar Antar Noterar Avslår Bifaller Besvarar Överlämnar Lägger Utser ' +
    'Ger Uppdrar Beslutar Återremitterar Bordlägger Avskriver Tilldelar Förordnar Väljer Entledigar'
  ).split(' '),
);

/** Swedish phone numbers, written with a space or hyphen after the area code, or mobile ones. */
const PHONE =
  /(?<![\p{L}\d/-])(?:(?:\+46[\s-]?|0)\d{1,3}[\s-]\d{2,3}(?:\s?\d{2}){1,3}|07\d{8})(?![\d/-])/gu;

export function nameMask(
  document: string,
  names: KnownNames,
  profile: MinutesProfile,
): (text: string) => string {
  const written = new Set(document.match(WORD)?.filter((w) => !/\p{Lu}/u.test(w)));
  const named = new Set([...names.full, ...names.last].flatMap((n) => n.split(' ')));
  const listed = new Set(
    [...profile.titleWords, ...profile.titleNames, ...Object.keys(profile.parties)].flatMap(
      (n) => n.match(WORD) ?? [],
    ),
  );
  const keeps = (word: string) => {
    const bare = word.replace(/s$/u, '');
    if (isPartyName(word, profile)) return true;
    if (named.has(word) || named.has(bare)) return false;
    return (
      STARTERS.has(word) || ALLOWED.has(word) || listed.has(word) || written.has(word.toLowerCase())
    );
  };
  return (text) =>
    squash(text)
      .replace(/\S+@\S+/gu, 'X')
      .replace(/\d{6,8}[-+]\d{4}/gu, 'X')
      .replace(PHONE, 'X')
      .replace(WORD, (w) => (!/\p{Lu}/u.test(w) || keeps(w) ? w : 'X'));
}
