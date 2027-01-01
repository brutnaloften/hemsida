/**
 * Build-time switch for the Nation / Region / Kommun tabs and the local pages behind them
 * (docs/design/level-tabs.md; epic hemsida-iemu). Plain JS so that astro.config.mjs can import it.
 *
 * Off until every region and the ten biggest kommuner are in (the go-live bead). While it is off
 * there are no tabs and no local routes, and the built site is the one without this feature.
 * `PUBLIC_LOCAL_LEVELS=true` (or `false`) overrides the constant, for previews and CI.
 */

export const LOCAL_LEVELS_ENABLED = false;

/**
 * The effective setting for this build.
 * @param {Record<string, string | undefined>} env usually `process.env`
 * @returns {{ enabled: boolean }}
 */
export function localLevelsConfig(env) {
  const override = env.PUBLIC_LOCAL_LEVELS;
  if (override === 'true') return { enabled: true };
  if (override === 'false') return { enabled: false };
  return { enabled: LOCAL_LEVELS_ENABLED };
}

/**
 * The pages that exist only while local levels are on, and their entry files (src/local-pages/):
 * the two pickers and their page for a term we have no data for, each place's overview and the same
 * for it, its meetings and its list of decisions, and Gotland's stub under /kommun/. `[term]` and
 * `[place]` share a shape, as do `mote/[date]` and `[term]/beslut`; their static paths never
 * overlap. The beads that build the other place pages add theirs here.
 * @type {{ pattern: string, entrypoint: string }[]}
 */
export const LOCAL_LEVEL_ROUTES = [
  ...['region', 'kommun'].flatMap((level) => [
    { pattern: `/${level}`, entrypoint: `./src/local-pages/${level}-index.astro` },
    { pattern: `/${level}/[term]`, entrypoint: `./src/local-pages/${level}-term.astro` },
    { pattern: `/${level}/[place]`, entrypoint: `./src/local-pages/${level}-place.astro` },
    {
      pattern: `/${level}/[place]/[term]`,
      entrypoint: `./src/local-pages/${level}-place-term.astro`,
    },
    {
      pattern: `/${level}/[place]/mote/[date]`,
      entrypoint: `./src/local-pages/${level}-place-meeting.astro`,
    },
    {
      pattern: `/${level}/[place]/[term]/beslut`,
      entrypoint: `./src/local-pages/${level}-place-decisions.astro`,
    },
  ]),
  // One council, both a region and a kommun; its pages are under /region/.
  { pattern: '/kommun/gotland', entrypoint: './src/local-pages/kommun-gotland.astro' },
];
