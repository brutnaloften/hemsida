import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { isSitemapPage, publishedDefaultTerm } from './src/lib/sitemap-filter.mjs';

const defaultTerm = publishedDefaultTerm(new URL('./src/data', import.meta.url).pathname);

export default defineConfig({
  output: 'static',
  site: 'https://brutnaloften.se',
  base: '/',
  // The share cards (src/pages/og) spend most of their time encoding PNGs off the main thread, so
  // rendering several pages at once cuts their build time several times over.
  build: { concurrency: 4 },
  // Old promise pages that were split into several promises (tools/split-promises.ts).
  redirects: JSON.parse(
    readFileSync(new URL('./src/data/promise-redirects.json', import.meta.url), 'utf-8'),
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
