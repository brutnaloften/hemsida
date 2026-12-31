/**
 * Atom 1.0 feeds of recent verdict changes. Pure functions: the pages pass in the changes and the
 * site origin, so the output is deterministic and testable without Astro.
 */
import { verdictLabel } from '@/schema/promise';
import type { RecentChange } from '@/lib/recent-changes';

export const FEED_LIMIT = 50;

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Joins a site origin, a base path and a relative path into an absolute URL. */
export function absoluteUrl(site: string, base: string, path: string): string {
  const b = `/${base.replace(/^\/+|\/+$/g, '')}`.replace(/\/$/, '');
  return `${site.replace(/\/+$/, '')}${b}/${path.replace(/^\/+/, '')}`;
}

export interface FeedOptions {
  /** Site origin and base path; the feed-level author URI is the site root. */
  siteUrl: string;
  base: string;
  /** Feed title (Swedish). */
  title: string;
  /** Absolute URL of the feed itself. */
  selfUrl: string;
  /** Absolute URL of the HTML page the feed mirrors. */
  pageUrl: string;
  /** Builds the absolute URL of a promise page from its id. */
  promiseUrl: (id: string) => string;
  /** Changes, newest first (as `buildRecentChanges` returns them). */
  changes: readonly RecentChange[];
  limit?: number;
  /** The term has ended (see `verdictLabel`). */
  ended?: boolean;
}

const stamp = (date: string) => `${date}T00:00:00Z`;

export function buildAtomFeed(opts: FeedOptions): string {
  const entries = opts.changes.slice(0, opts.limit ?? FEED_LIMIT);
  // An empty feed still needs an `updated`; the epoch keeps the output deterministic.
  const updated = stamp(entries[0]?.date ?? '1970-01-01');
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="sv">',
    `  <title>${escapeXml(opts.title)}</title>`,
    `  <id>${escapeXml(opts.selfUrl)}</id>`,
    `  <updated>${updated}</updated>`,
    `  <author><name>Brutna Löften</name><uri>${escapeXml(absoluteUrl(opts.siteUrl, opts.base, ''))}</uri></author>`,
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(opts.selfUrl)}"/>`,
    `  <link rel="alternate" type="text/html" href="${escapeXml(opts.pageUrl)}"/>`,
  ];
  for (const c of entries) {
    const url = opts.promiseUrl(c.id);
    const title = `${c.title}: ${verdictLabel(c.from, opts.ended)} → ${verdictLabel(c.to, opts.ended)}`;
    lines.push(
      '  <entry>',
      `    <title>${escapeXml(title)}</title>`,
      // The date makes a later change to the same promise a new entry. No trailing slash: ids are
      // identifiers, and changing them would show every old entry as new in feed readers.
      `    <id>${escapeXml(`${url.replace(/\/$/, '')}#${c.date}`)}</id>`,
      `    <link rel="alternate" type="text/html" href="${escapeXml(url)}"/>`,
      `    <updated>${stamp(c.date)}</updated>`,
      `    <summary>${escapeXml(`Bedömningen ändrades från ”${verdictLabel(c.from, opts.ended)}” till ”${verdictLabel(c.to, opts.ended)}”.`)}</summary>`,
      '  </entry>',
    );
  }
  lines.push('</feed>', '');
  return lines.join('\n');
}
