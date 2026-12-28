/**
 * Build-time switch for submitting from the site without a GitHub account
 * (docs/design/submission-flow.md, section 5 step 2; bead hemsida-9as6). Plain JS so that
 * astro.config.mjs can import it.
 *
 * Web submissions are on. While `WEB_SUBMISSIONS_ENABLED` is false the new pages (/skicka-in/,
 * /inskick/, /integritet/) are not routed at all, and every entry point keeps its GitHub Issue Form
 * link. `TURNSTILE_SITE_KEY` is public by design: it goes into the page. To stop taking submissions
 * without rebuilding the site, set the Worker's `SUBMISSIONS_OPEN` to false (`worker/README.md`).
 *
 * For local testing, `PUBLIC_SUBMISSION_API_URL` / `PUBLIC_TURNSTILE_SITE_KEY` point it at a local
 * `wrangler dev` (the real site key is not valid on localhost).
 */

export const WEB_SUBMISSIONS_ENABLED = true;

/** The Worker's custom domain (worker/README.md, "Owner setup", step 6). */
export const SUBMISSION_API_URL = 'https://inskick.brutnaloften.se';

/** The Turnstile widget's site key (worker/README.md, "Owner setup", step 4). */
export const TURNSTILE_SITE_KEY = '0x4AAAAAAHFK__Xe9mWf6_js';

/** Cloudflare's documented test key that always passes; used only by the dev server. */
const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA';

/**
 * @typedef {{ enabled: boolean, apiUrl: string, turnstileSiteKey: string }} WebSubmissionConfig
 */

/**
 * The effective settings for this build.
 * @param {Record<string, string | undefined>} env usually `process.env`
 * @param {{ dev?: boolean }} [opts]
 * @returns {WebSubmissionConfig}
 */
export function webSubmissionConfig(env, opts = {}) {
  const enabled = WEB_SUBMISSIONS_ENABLED || env.PUBLIC_WEB_SUBMISSIONS === 'true';
  const apiUrl = (env.PUBLIC_SUBMISSION_API_URL || SUBMISSION_API_URL).replace(/\/+$/, '');
  const turnstileSiteKey =
    env.PUBLIC_TURNSTILE_SITE_KEY ||
    TURNSTILE_SITE_KEY ||
    (opts.dev ? TURNSTILE_TEST_SITE_KEY : '');
  return { enabled, apiUrl, turnstileSiteKey };
}

/** The pages that exist only while web submissions are on, and their entry files. */
export const WEB_SUBMISSION_ROUTES = [
  { pattern: '/skicka-in', entrypoint: './src/submission-pages/skicka-in.astro' },
  { pattern: '/inskick', entrypoint: './src/submission-pages/inskick.astro' },
  { pattern: '/integritet', entrypoint: './src/submission-pages/integritet.astro' },
];
