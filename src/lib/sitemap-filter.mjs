/**
 * Which built pages belong in the sitemap: those that are their own canonical URL. Plain JS so
 * that astro.config.mjs can import it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The latest term flagged `published` in its term record: the one `/` shows.
 * @param {string} dataDir
 * @returns {string | undefined}
 */
export function publishedDefaultTerm(dataDir) {
  return readdirSync(dataDir)
    .filter((name) => /^\d{4}-\d{4}$/.test(name))
    .sort()
    .filter((name) => JSON.parse(readFileSync(join(dataDir, name, 'term.json'), 'utf-8')).published)
    .at(-1);
}

/**
 * Leaves out the redirect stubs, /budget/ and the default term's start page (canonical is `/`).
 * @param {string} page absolute URL
 * @param {string | undefined} defaultTerm
 */
export function isSitemapPage(page, defaultTerm) {
  const { pathname } = new URL(page);
  return !/^\/(search|partier|budget\/?$)(\/|$)/.test(pathname) && pathname !== `/${defaultTerm}/`;
}
