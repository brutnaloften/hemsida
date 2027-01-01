import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { LOCAL_LEVEL_ROUTES, localLevelsConfig } from './src/lib/local-levels-config.mjs';
import { isSitemapPage, publishedDefaultTerm } from './src/lib/sitemap-filter.mjs';
import { visibleRedirects } from './src/lib/unpublished-terms.mjs';
import { WEB_SUBMISSION_ROUTES, webSubmissionConfig } from './src/lib/web-submission-config.mjs';

const dataDir = new URL('./src/data', import.meta.url).pathname;
const defaultTerm = publishedDefaultTerm(dataDir);
const outDir = new URL('./dist', import.meta.url).pathname;

export default defineConfig({
  output: 'static',
  site: 'https://brutnaloften.se',
  base: '/',
  // GitHub Pages redirects a directory URL without the slash, so links must have it. This makes the
  // dev server reject them too.
  trailingSlash: 'always',
  // The share cards (src/pages/og) spend most of their time encoding PNGs off the main thread, so
  // rendering several pages at once cuts their build time several times over.
  build: { concurrency: 4 },
  // Old promise pages that were split into several promises (tools/split-promises.ts).
  redirects: visibleRedirects(
    JSON.parse(
      readFileSync(new URL('./src/data/promise-redirects.json', import.meta.url), 'utf-8'),
    ),
    dataDir,
  ),
  integrations: [
    react(),
    webSubmissionPages(),
    localLevelPages(),
    // Leave out pages that are not their own canonical URL.
    sitemap({ filter: (page) => isSitemapPage(page, defaultTerm, outDir) }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});

/**
 * Routes /skicka-in/, /inskick/ and /integritet/ only while web submissions are on
 * (src/lib/web-submission-config.mjs), so a build with the flag off is the site as before.
 * @returns {import('astro').AstroIntegration}
 */
function webSubmissionPages() {
  return {
    name: 'web-submission-pages',
    hooks: {
      'astro:config:setup': ({ command, injectRoute }) => {
        const config = webSubmissionConfig(process.env, { dev: command === 'dev' });
        if (!config.enabled) return;
        if (!config.turnstileSiteKey) {
          throw new Error(
            'Web submissions are on but TURNSTILE_SITE_KEY is empty (src/lib/web-submission-config.mjs)',
          );
        }
        for (const route of WEB_SUBMISSION_ROUTES) injectRoute(route);
      },
    },
  };
}

/**
 * Routes the region and kommun pages only while local levels are on
 * (src/lib/local-levels-config.mjs).
 * @returns {import('astro').AstroIntegration}
 */
function localLevelPages() {
  return {
    name: 'local-level-pages',
    hooks: {
      'astro:config:setup': ({ injectRoute }) => {
        if (!localLevelsConfig(process.env).enabled) return;
        for (const route of LOCAL_LEVEL_ROUTES) injectRoute(route);
      },
    },
  };
}
