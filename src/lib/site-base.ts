/**
 * The site's base path with exactly one trailing slash ("/" in dev, "/hemsida/" on Pages).
 * Pages build root-absolute links as `${siteBase()}${path}`; this is the one place that
 * normalises `import.meta.env.BASE_URL`.
 */
export function siteBase(base: string | undefined = import.meta.env.BASE_URL): string {
  return (base ?? '/').replace(/\/?$/, '/');
}
