/**
 * Which built pages belong in the sitemap: those that are their own canonical URL. Plain JS so
 * that astro.config.mjs can import it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { splitTerms } from './unpublished-terms.mjs';

/**
 * The latest term flagged `published` in its term record: the one `/` shows.
 * @param {string} dataDir
 * @returns {string | undefined}
 */
export function publishedDefaultTerm(dataDir) {
  return splitTerms(dataDir).published.at(-1)?.id;
}

/**
 * Leaves out the redirect stubs, /budget/, the default term's start page (canonical is `/`) and
 * the submission status page /inskick/ (noindex; its URL can carry a reply link's secret).
 * An Analys page is also left out when it was built as noindex, which is what a stale one is; so is a
 * region or kommun page (no decisions yet, marked, or a term we have no data for).
 * @param {string} page absolute URL
 * @param {string | undefined} defaultTerm
 * @param {string} [outDir] the built site, complete by the time the sitemap is written
 */
export function isSitemapPage(page, defaultTerm, outDir) {
  const { pathname } = new URL(page);
  if (outDir && /^\/(lofte\/[^/]+\/analys|(region|kommun)(\/[^/]+)+)\/?$/.test(pathname)) {
    const file = `${outDir}/${pathname.replace(/\/?$/, '/')}index.html`;
    if (existsSync(file) && readFileSync(file, 'utf8').includes('content="noindex"')) return false;
  }
  return (
    !/^\/(search|partier|inskick|budget\/?$)(\/|$)/.test(pathname) &&
    pathname !== `/${defaultTerm}/`
  );
}
