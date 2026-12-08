/** Helpers shared by the Tidö and manifesto tools. No SDK imports, so they load fast. */

/** Riksdag committee codes the model may pick from (matches data.riksdagen.se `org`). */
export const COMMITTEES = [
  'AU',
  'CU',
  'FiU',
  'FöU',
  'JuU',
  'KU',
  'KrU',
  'MJU',
  'NU',
  'SfU',
  'SkU',
  'SoU',
  'TU',
  'UbU',
  'UFöU',
  'UU',
] as const;

export function slugify(s: string): string {
  const full = s
    .toLowerCase()
    .replace(/å|ä/g, 'a')
    .replace(/ö/g, 'o')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (full.length <= 60) {
    return full;
  }

  // Cut at the last word boundary (hyphen) at or before the 60-char limit,
  // so truncation never leaves a partial-word stub at the end of the slug.
  // Search the FULL string with 60 as the starting position (inclusive), not
  // a pre-sliced 60-char prefix: a hyphen can legitimately sit AT index 60
  // (a word ending exactly at the limit), and slicing first would miss it,
  // backing off to the previous hyphen and dropping a whole extra word.
  const lastHyphen = full.lastIndexOf('-', 60);
  // Slicing up to (but excluding) the hyphen's own index means the result
  // never ends in a hyphen either way, so there's nothing left to strip here.
  return lastHyphen > 0 ? full.slice(0, lastHyphen) : full.slice(0, 60);
}
