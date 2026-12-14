import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Layout.astro has no component-level test harness in this repo (no Astro Container
// API setup), so this checks the source text directly. It guards the Umami analytics
// tag against silent breakage, since the tag is live on every public page.
const layoutSource = readFileSync(
  fileURLToPath(new URL('./Layout.astro', import.meta.url)),
  'utf-8',
);

describe('Layout.astro analytics script', () => {
  it('is gated to production builds', () => {
    expect(layoutSource).toMatch(/import\.meta\.env\.PROD\s*&&/);
  });

  it('points at the live Umami instance with the right website id', () => {
    expect(layoutSource).toContain('src="https://analytics.xn--brutnalften-xfb.se/script.js"');
    expect(layoutSource).toContain('data-website-id="3a917c21-b4e1-4aa1-aa98-0e90c94705f0"');
  });

  it('restricts tracking to the production hostname, so pnpm preview is excluded too', () => {
    // import.meta.env.PROD is also true under `pnpm preview` (which serves the built
    // dist/), so data-domains is required in addition to the PROD check to keep
    // preview/local traffic out of the analytics.
    expect(layoutSource).toContain('data-domains="xn--brutnalften-xfb.se"');
  });
});
