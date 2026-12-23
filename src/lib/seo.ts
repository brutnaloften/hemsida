/**
 * Page titles, meta descriptions and JSON-LD (schema.org) for search engines. Pure functions so
 * they can be unit-tested. Only facts that are on the site go into the structured data.
 */
import { partyName } from './promise-labels';
import { PUBLISHER } from './publisher';
import { REPO_URL } from './repo';
import { VERDICT_LABELS, type VERDICTS } from '../schema/promise';

export const SITE_NAME = 'Brutna Löften';
const MAX_TITLE = 65;
const MAX_DESCRIPTION = 160;

type Verdict = (typeof VERDICTS)[number];
export type JsonLd = Record<string, unknown>;

/** `JSON.stringify` for a script element: `<` is escaped so data cannot close the tag. */
export function serializeJsonLd(data: JsonLd): string {
  return JSON.stringify(data).replaceAll('<', '\\u003c');
}

/** Absolute URL of a site-relative page path, with the trailing slash the built pages have. */
export function pageUrl(path: string, site: string | URL): string {
  const slashed = path === '' || path.endsWith('/') ? path : `${path}/`;
  return new URL(slashed, site).href;
}

/** Cuts at a word boundary and marks the cut with an ellipsis. */
export function truncate(text: string, max = MAX_DESCRIPTION): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

function listNames(parties: readonly string[]): string {
  const names = parties.length > 3 ? [...parties] : parties.map(partyName);
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} och ${names.at(-1)}`;
}

/** The site name is appended only when the title stays short enough to be shown whole. */
export function promiseTitle(parties: readonly string[], title: string, verdict: Verdict): string {
  const base = `${parties.join(', ')}: ${title} – ${VERDICT_LABELS[verdict]}`;
  const branded = `${base} | ${SITE_NAME}`;
  return branded.length <= MAX_TITLE ? branded : base;
}

export function promiseDescription(p: {
  parties: readonly string[];
  term: string | undefined;
  description: string;
  verdict: Verdict;
  ai: boolean;
}): string {
  const status = `${VERDICT_LABELS[p.verdict]}${p.ai ? ' (AI-bedömning)' : ''}.`;
  const who = `${listNames(p.parties)} lovade${p.term ? ` ${p.term}` : ''}`;
  return truncate(`${status} ${who}: ${p.description}`);
}

const COUNT_WORDS: [Verdict, string][] = [
  ['fulfilled', 'uppfyllda'],
  ['partially_fulfilled', 'delvis uppfyllda'],
  ['in_progress', 'pågår'],
  ['broken', 'brutna'],
  ['expired', 'löpt ut'],
];

export function partyDescription(
  party: string,
  term: string,
  verdicts: readonly Verdict[],
): string {
  const name = partyName(party);
  if (verdicts.length === 0) return `Inga löften insamlade för ${name} under ${term}.`;
  const counts = COUNT_WORDS.flatMap(([v, word]) => {
    const n = verdicts.filter((x) => x === v).length;
    return n > 0 ? [`${word} ${n}`] : [];
  });
  const total = `${verdicts.length} löfte${verdicts.length === 1 ? '' : 'n'}`;
  const detail = counts.length > 0 ? ` Bland dem ${counts.join(', ')}.` : '';
  return truncate(`${name} ${term}: ${total}.${detail} Se bedömningar och källor.`);
}

export function organizationLd(site: string | URL): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_NAME,
    url: pageUrl('', site),
    logo: new URL('icon-512.png', site).href,
    sameAs: [REPO_URL],
    email: PUBLISHER.email,
    publisher: { '@type': 'Organization', name: PUBLISHER.name, url: PUBLISHER.url },
  };
}

/** `items` are [name, site-relative path] pairs below the start page, which is added first. */
export function breadcrumbLd(
  items: readonly (readonly [string, string])[],
  site: string | URL,
): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [['Start', ''] as const, ...items].map(([name, path], i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name,
      item: pageUrl(path, site),
    })),
  };
}

/** Verdicts that say something about the promise; the rest are not reviews of a claim. */
const REVIEWED: readonly Verdict[] = [
  'fulfilled',
  'partially_fulfilled',
  'in_progress',
  'unfulfilled',
  'abandoned',
  'broken',
];

export const AI_REVIEW_NOTICE =
  'Automatiserad bedömning gjord av en AI-modell, inte granskad av en människa.';

/**
 * ClaimReview for an assessed promise, or undefined when there is nothing to review. No numeric
 * rating: the verdicts are not points on a scale.
 */
export function claimReviewLd(
  p: {
    title: string;
    path: string;
    parties: readonly string[];
    verdict: { value: Verdict; assessedBy?: string | undefined; date: string };
    /** Lead of the written reasoning. */
    reasoning: string;
    source?: { title: string; date: string; url: string } | undefined;
  },
  site: string | URL,
): JsonLd | undefined {
  if (!REVIEWED.includes(p.verdict.value) || p.verdict.assessedBy !== 'ai') return undefined;
  return {
    '@context': 'https://schema.org',
    '@type': 'ClaimReview',
    url: pageUrl(p.path, site),
    datePublished: p.verdict.date,
    author: { '@type': 'Organization', name: SITE_NAME, url: pageUrl('', site) },
    claimReviewed: p.title,
    reviewBody: `${AI_REVIEW_NOTICE} ${p.reasoning}`.trim(),
    reviewRating: { '@type': 'Rating', alternateName: VERDICT_LABELS[p.verdict.value] },
    itemReviewed: {
      '@type': 'Claim',
      author: p.parties.map((id) => ({ '@type': 'Organization', name: partyName(id) })),
      ...(p.source && {
        datePublished: p.source.date,
        appearance: { '@type': 'CreativeWork', name: p.source.title, url: p.source.url },
      }),
    },
  };
}
