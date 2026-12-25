/**
 * The layout sets <base href>, so a bare "#id" goes to the start page: an in-page link needs the
 * page's own path. The 404 page is built as the file 404.html, not as the directory Astro reports.
 */
export function inPageHref(pathname: string, id: string): string {
  return `${pathname.replace(/^\/404\/?$/, '/404.html')}#${id}`;
}
