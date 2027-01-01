/**
 * The search of the kommun picker (docs/design/level-tabs.md, section 3): a kommun matches on the
 * start of a word in its name, and from three letters also on the start of a word in its region's
 * name. Case and the marks of å, ä, ö and é do not count. No imports, so the browser can use it.
 */

export const REGION_QUERY_MIN = 3;

export function foldText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[-\s]+/g, ' ')
    .trim();
}

export interface SearchEntry {
  name: string;
  region: string;
}

/**
 * The entries a query finds, name matches before region matches and otherwise in the given order.
 * Undefined for an empty query, which is no search.
 */
export function searchPlaces<T extends SearchEntry>(
  entries: readonly T[],
  query: string,
): T[] | undefined {
  const q = foldText(query);
  if (!q) return undefined;
  const startsWord = (text: string) => ` ${foldText(text)}`.includes(` ${q}`);
  // "län" is part of many region names and says nothing about which.
  const byRegion = q.length >= REGION_QUERY_MIN && q !== 'lan';
  const names = entries.filter((e) => startsWord(e.name));
  const regions = byRegion
    ? entries.filter((e) => !startsWord(e.name) && startsWord(e.region))
    : [];
  return [...names, ...regions];
}
