// Manual regression guard: fail if any built page scrolls horizontally on a phone, or if an AI-tag
// popup (opened by hover and by keyboard focus) is not fully inside the viewport. HTTP errors and
// page crashes fail the run.
// Needs Playwright (not a repo dependency): `npm i --no-save playwright && npx playwright install chromium`
// or point PLAYWRIGHT at an existing install (absolute path to its index.mjs). Usage:
//   pnpm build && pnpm preview --port 4321 &
//   node tools/check-mobile-overflow.mjs [--width 320] [--sample 1] [--base http://localhost:4321]
// --sample N checks every Nth page (default 1 = all; try 20 for a quick pass).
// --max-tags N opens at most N evenly spread AI tags per page (default 12).
// --concurrency N checks N pages at a time (default: half the CPUs, at most 8).
// Requests to other hosts than --base (analytics) are not resolved.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const width = Number(arg('width', 320));
const sample = Number(arg('sample', 1));
const maxTags = Number(arg('max-tags', 12));
const base = arg('base', 'http://localhost:4321');
const concurrency = Math.max(
  1,
  Number(arg('concurrency', Math.min(8, Math.floor(availableParallelism() / 2)))) || 1,
);
const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');

const root = 'dist';
const paths = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f === 'index.html' && !readFileSync(p, 'utf8').includes('http-equiv="refresh"'))
      // With the trailing slash: the site has trailingSlash 'always', so preview 404s without it.
      paths.push(dir === root ? '/' : `${dir.slice(root.length)}/`);
  }
})(root);

// Keeps a slow third-party host from holding back the load event.
const browser = await chromium.launch({
  args: [`--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${new URL(base).hostname}`],
});
let failed = 0;
let checked = 0;
let tagsChecked = 0;
const fail = (msg) => {
  failed++;
  console.log(msg);
};

/**
 * Wait until the page can answer an interaction: islands hydrated (a re-render can blur a tag and
 * close its popup) and the popup script's delegated listeners attached, probed with a synthetic
 * focusin. A popup that never opens is left to the checks to report.
 */
const waitForScripts = async (page) => {
  await page
    .waitForFunction(
      () => {
        if (document.querySelector('astro-island[ssr]')) return false;
        const tag = document.querySelector('.ai-tag');
        const popup = document.getElementById('ai-warning');
        if (!tag || !popup) return true;
        tag.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        const attached = !popup.hidden;
        popup.hidden = true;
        return attached;
      },
      undefined,
      { timeout: 10_000, polling: 50 },
    )
    .catch((e) => {
      if (e.name !== 'TimeoutError') throw e;
    });
};

/** Close the shared popup, so one left open by an earlier step cannot pass for this one. */
const closePopup = (page) =>
  page.evaluate(() => {
    const popup = document.getElementById('ai-warning');
    if (popup) popup.hidden = true;
  });

/** The shared popup, opened from the n-th AI tag with `open`, as a rect plus the overflow it causes. */
const measureTag = (page, n, open, block) =>
  page.evaluate(
    async ([n, open, block]) => {
      const tag = document.querySelectorAll('.ai-tag')[n];
      const anchor = tag.firstElementChild;
      // One popup for all tags, rendered by Layout.astro (AI_WARNING_ID in ai-tag.tsx).
      const popup = document.getElementById('ai-warning');
      // Scroll first, then open: the popup must follow the tag, not sit at its unscrolled position.
      anchor.scrollIntoView({ block, inline: 'nearest' });
      if (open === 'focus') anchor.focus({ preventScroll: true });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!popup) return { shown: false, over: 0 };
      const r = popup.getBoundingClientRect();
      const out = {
        left: r.left,
        right: r.right,
        shown: r.width > 0,
        over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        vw: window.innerWidth,
        vh: window.innerHeight,
        top: r.top,
        bottom: r.bottom,
        anchorY: anchor.getBoundingClientRect().bottom,
      };
      if (open === 'focus') anchor.blur();
      return out;
    },
    [n, open, block],
  );

const checkPage = async (page, state, path) => {
  state.problem = null;
  const res = await page.goto(base + path, { waitUntil: 'load' });
  if (!res || res.status() >= 400) {
    fail(`${path}: HTTP ${res?.status()}`);
    return;
  }
  await waitForScripts(page);
  checked++;
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (over > 0) fail(`${path}: ${over}px wider than the ${width}px viewport`);

  // Open AI tags by keyboard focus and by hover; the popup must stay inside [0, innerWidth].
  const count = await page.locator('.ai-tag').count();
  const step = Math.max(1, Math.ceil(count / maxTags));
  for (let n = 0; n < count; n += step) {
    for (const [how, block] of [
      ['focus', 'center'],
      ['hover', 'center'],
      ['focus', 'start'],
    ]) {
      await closePopup(page);
      if (how === 'hover') {
        await page
          .locator('.ai-tag')
          .nth(n)
          .evaluate((t, block) => {
            t.scrollIntoView({ block, inline: 'nearest' });
          }, block);
        await page.locator('.ai-tag').nth(n).hover();
      }
      const m = await measureTag(page, n, how, block);
      if (how === 'hover') await page.mouse.move(0, 0);
      tagsChecked++;
      const label = `${path} (AI tag #${n}, ${how}, scrolled to ${block})`;
      if (!m.shown) fail(`${label}: popup #ai-warning not shown`);
      else if (m.left < -0.5 || m.right > m.vw + 0.5)
        fail(
          `${label}: popup spans ${m.left.toFixed(0)}..${m.right.toFixed(0)}, viewport 0..${m.vw}`,
        );
      else if (m.top < 0 || m.bottom > m.vh)
        fail(
          `${label}: popup spans y ${m.top.toFixed(0)}..${m.bottom.toFixed(0)}, viewport 0..${m.vh}`,
        );
      else if (m.top - m.anchorY < -1 || m.top - m.anchorY > 40)
        fail(
          `${label}: popup is not directly below its tag (gap ${(m.top - m.anchorY).toFixed(0)}px)`,
        );
      if (m.over > Math.max(over, 0))
        fail(`${label}: opening it makes the page ${m.over}px too wide`);
    }
  }
  if (state.problem) fail(`${path}: ${state.problem}`);
};

const queue = paths.filter((_, i) => i % sample === 0);
let next = 0;
// One context per worker, so each has its own mouse and focus.
const worker = async () => {
  const page = await (await browser.newContext({ viewport: { width, height: 800 } })).newPage();
  // Page errors and crashes are failures, not something to swallow.
  const state = { problem: null };
  page.on('pageerror', (e) => (state.problem = `page error: ${e.message}`));
  page.on('crash', () => (state.problem = 'page crashed'));
  while (next < queue.length) await checkPage(page, state, queue[next++]);
};
await Promise.all(Array.from({ length: concurrency }, worker));
await browser.close();
console.log(
  `checked ${checked} pages and ${tagsChecked} AI-tag popups at ${width}px, ${failed} problems`,
);
process.exit(failed ? 1 : 0);
