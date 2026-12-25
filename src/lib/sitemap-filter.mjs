/**
 * Which built pages belong in the sitemap: those that are their own canonical URL. Plain JS so
 * that astro.config.mjs can import it.
 */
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
 * @param {string} page absolute URL
 * @param {string | undefined} defaultTerm
 */
export function isSitemapPage(page, defaultTerm) {
  const { pathname } = new URL(page);
  return (
    !/^\/(search|partier|inskick|budget\/?$)(\/|$)/.test(pathname) &&
    pathname !== `/${defaultTerm}/`
  );
}
