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
    // The PROD check must open the very expression that renders the analytics script, not just
    // appear somewhere in the file: only `&&` conditions may stand between it and the tag.
    expect(layoutSource).toMatch(
      /\{\s*import\.meta\.env\.PROD\s*&&[^{}<]*\(\s*<script\b[^>]*\bsrc="https:\/\/analytics\.xn--brutnalften-xfb\.se\/script\.js"/,
    );
  });

  it('points at the live Umami instance with the right website id', () => {
    expect(layoutSource).toContain('src="https://analytics.xn--brutnalften-xfb.se/script.js"');
    expect(layoutSource).toContain('data-website-id="3a917c21-b4e1-4aa1-aa98-0e90c94705f0"');
  });

  it('restricts tracking to the production hostname, so pnpm preview is excluded too', () => {
    // import.meta.env.PROD is also true under `pnpm preview` (which serves the built
    // dist/), so data-domains is required in addition to the PROD check to keep
    // preview/local traffic out of the analytics.
    // Only the bare domain is listed: www (and the xn-- form) answer with a 301 to
    // https://brutnaloften.se/ (checked 2026-12-26), so no page is served under another hostname.
    expect(layoutSource).toContain('data-domains="brutnaloften.se"');
  });
});
