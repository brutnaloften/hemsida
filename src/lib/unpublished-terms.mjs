/**
 * Keeps unpublished terms off the site (docs/data-model.md, "Unpublished terms").
 *
 * The one place that decides what is hidden. The content collections (src/content.config.ts) never
 * load a hidden term's files, so no page, feed, JSON endpoint or share card can see them, and
 * astro.config.mjs drops redirects into them. Tools and data tests read `src/data` directly and
 * still see every term.
 *
 * Plain JS so that astro.config.mjs can import it.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** @param {string} file */
const readJson = (file) => JSON.parse(readFileSync(file, 'utf-8'));

/** @param {string} dir */
const jsonFiles = (dir) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];

/**
 * Term ids under `dataDir`, oldest first, split on the `published` flag of `term.json`. A term
 * directory without the flag, or without a `term.json`, is hidden.
 * @param {string} dataDir
 */
export function splitTerms(dataDir) {
  const published = [];
  const hidden = [];
  for (const id of readdirSync(dataDir)
    .filter((name) => /^\d{4}-\d{4}$/.test(name))
    .sort()) {
    const file = join(dataDir, id, 'term.json');
    const record = existsSync(file) ? readJson(file) : undefined;
    if (record?.published === true) published.push({ id, record });
    else hidden.push({ id, record });
  }
  return { published, hidden };
}

/**
 * Files in `dataDir/sources` that only a hidden term uses: an agreement listed by hidden terms
 * only, or a manifesto for a hidden term's election (the year of its date).
 * @param {string} dataDir
 */
function hiddenSourceFiles(dataDir) {
  const { published, hidden } = splitTerms(dataDir);
  /** @param {typeof published} terms */
  const agreements = (terms) => new Set(terms.flatMap((t) => t.record?.agreements ?? []));
  const shown = agreements(published);
  const unshown = agreements(hidden);
  const hiddenYears = new Set(hidden.map((t) => t.id.slice(0, 4)));
  return jsonFiles(join(dataDir, 'sources')).filter((file) => {
    const source = readJson(join(dataDir, 'sources', file));
    if (source.kind === 'manifesto') return hiddenYears.has(String(source.date).slice(0, 4));
    return unshown.has(source.id) && !shown.has(source.id);
  });
}

/**
 * Glob patterns for the content collections, with hidden terms excluded. `sources` is relative to
 * `dataDir/sources`, the others to `dataDir`.
 * @param {string} dataDir
 */
export function collectionPatterns(dataDir) {
  const skip = splitTerms(dataDir).hidden.map((t) => `!${t.id}/**`);
  return {
    promises: ['*/promises/*.json', ...skip],
    terms: ['*/term.json', ...skip],
    statistics: ['*/statistics/*.json', ...skip],
    decisions: ['*/decisions/*.json', ...skip],
    motions: ['*/motions/*.json', ...skip],
    decisionTexts: ['*/decision-texts/*.json', ...skip],
    localMeetings: ['*/local/*/*/meetings/*.json', ...skip],
    localMotions: ['*/local/*/*/motions.json', ...skip],
    sources: ['*.json', ...hiddenSourceFiles(dataDir).map((file) => `!${file}`)],
  };
}

/**
 * The redirects whose old and new URL both avoid a hidden term's promise pages.
 * @param {Record<string, string>} redirects
 * @param {string} dataDir
 */
export function visibleRedirects(redirects, dataDir) {
  const hiddenPaths = new Set(
    splitTerms(dataDir).hidden.flatMap((t) =>
      jsonFiles(join(dataDir, t.id, 'promises')).map((f) => `/lofte/${f.replace(/\.json$/, '')}`),
    ),
  );
  /** @param {string} url */
  const isHidden = (url) => hiddenPaths.has(url.replace(/\/$/, ''));
  return Object.fromEntries(
    Object.entries(redirects).filter(([from, to]) => !isHidden(from) && !isHidden(to)),
  );
}
