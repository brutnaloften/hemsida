import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { isSitemapPage, publishedDefaultTerm } from './src/lib/sitemap-filter.mjs';
import { visibleRedirects } from './src/lib/unpublished-terms.mjs';

const dataDir = new URL('./src/data', import.meta.url).pathname;
const defaultTerm = publishedDefaultTerm(dataDir);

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
    // Leave out pages that are not their own canonical URL.
    sitemap({ filter: (page) => isSitemapPage(page, defaultTerm) }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
