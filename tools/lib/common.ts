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
  const truncated = full.slice(0, 60);
  const lastHyphen = truncated.lastIndexOf('-');
  const trimmed = lastHyphen > 0 ? truncated.slice(0, lastHyphen) : truncated;
  return trimmed.replace(/-+$/g, '');
}
