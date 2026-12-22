import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  output: 'static',
  site: 'https://xn--brutnalften-xfb.se',
  base: '/',
  // Old promise pages that were split into several promises (tools/split-promises.ts).
  redirects: JSON.parse(
    readFileSync(new URL('./src/data/promise-redirects.json', import.meta.url), 'utf-8'),
  ),
  integrations: [
    react(),
    // Leave out pages that are not their own canonical URL: the redirect stubs and /budget/.
    sitemap({
      filter: (page) => !/^\/(search|partier|budget\/?$)(\/|$)/.test(new URL(page).pathname),
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
