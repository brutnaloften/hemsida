/**
 * Page titles, meta descriptions and JSON-LD (schema.org) for search engines. Pure functions so
 * they can be unit-tested. Only facts that are on the site go into the structured data.
 */
import { partyName } from './promise-labels';
import { PUBLISHER } from './publisher';
import { REPO_URL } from './repo';
import { VERDICT_LABELS, verdictLabel, type VERDICTS } from '../schema/promise';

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

/** Party abbreviations, not names: search results cut long snippets at the end. */
function listParties(parties: readonly string[]): string {
  return parties.length < 2
    ? (parties[0] ?? '')
    : `${parties.slice(0, -1).join(', ')} och ${parties.at(-1)}`;
}

/**
 * Verdict first, except for unassessed promises. The site name is appended only when the title
 * stays short enough to be shown whole.
 */
export function promiseTitle(parties: readonly string[], title: string, verdict: Verdict): string {
  // A dash where the promise has its own colon, to avoid two in a row.
  const separator = title.includes(':') ? ' – ' : ': ';
  const prefix = verdict === 'unassessed' ? '' : `${VERDICT_LABELS[verdict]}${separator}`;
  const base = `${prefix}${title} (${parties.join(', ')})`;
  const branded = `${base} | ${SITE_NAME}`;
  return branded.length <= MAX_TITLE ? branded : base;
}

/**
 * Title of a promise's Analys page: "Analys: <title> – <party names> – Brutna Löften", the site name
 * only when it still fits. `parties` are display names.
 */
export function analysisTitle(parties: readonly string[], title: string): string {
  const separator = title.includes(':') ? ' – ' : ': ';
  const base = `Analys${separator}${title} – ${parties.join(', ')}`;
  const branded = `${base} – ${SITE_NAME}`;
  return branded.length <= MAX_TITLE ? branded : base;
}

/** Verdict first; the AI marker closes the text and survives when the promise is cut. */
export function promiseDescription(p: {
  parties: readonly string[];
  term: string | undefined;
  description: string;
  verdict: Verdict;
  /** The term has ended (see `verdictLabel`). */
  ended: boolean;
  ai: boolean;
}): string {
  const who = `${listParties(p.parties)} lovade${p.term ? ` ${p.term}` : ''}`;
  const marker = p.ai ? ' AI-bedömning.' : '';
  // One character is held back for the period added to a text that lacks one.
  const body = truncate(
    `${verdictLabel(p.verdict, p.ended)}. ${who}: ${p.description}`,
    MAX_DESCRIPTION - marker.length - 1,
  );
  return `${body}${/[.!?…]$/.test(body) ? '' : '.'}${marker}`;
}

/** Verb phrase per counted verdict as [singular, plural]; the verb comes first after "Av dem". */
const COUNT_PHRASES: [Verdict, [string, string], [string, string]][] = [
  ['fulfilled', ['är', 'uppfyllt'], ['är', 'uppfyllda']],
  ['partially_fulfilled', ['är', 'delvis uppfyllt'], ['är', 'delvis uppfyllda']],
  ['in_progress', ['pågår', ''], ['pågår', '']],
  ['broken', ['är', 'brutet'], ['är', 'brutna']],
  ['expired', ['har', 'löpt ut'], ['har', 'löpt ut']],
];

export function partyDescription(
  party: string,
  term: string,
  verdicts: readonly Verdict[],
): string {
  const name = partyName(party);
  if (verdicts.length === 0)
    return `Vi har inte samlat in några löften från ${name} för mandatperioden ${term} ännu.`;
  const clauses = COUNT_PHRASES.flatMap(([v, one, many]) => {
    const n = verdicts.filter((x) => x === v).length;
    return n > 0 ? [{ n, phrase: n === 1 ? one : many }] : [];
  }).map(({ n, phrase: [verb, rest] }, i) =>
    (i === 0 ? `${verb} ${n} ${rest}` : `${n} ${verb} ${rest}`).trim(),
  );
  const total = `${verdicts.length} ${verdicts.length === 1 ? 'löfte' : 'löften'}`;
  const list =
    clauses.length < 2
      ? clauses.join('')
      : `${clauses.slice(0, -1).join(', ')} och ${clauses.at(-1)}`;
  const detail = clauses.length > 0 ? ` Av dem ${list}.` : '';
  return truncate(
    `${name} har ${total} under mandatperioden ${term}.${detail} Se bedömningar och källor.`,
  );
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
    funder: { '@type': 'Organization', name: PUBLISHER.name, url: PUBLISHER.url },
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

/** Final verdicts on the promise; an open one (`in_progress`) or a non-verdict is not a review. */
const REVIEWED: readonly Verdict[] = [
  'fulfilled',
  'partially_fulfilled',
  'unfulfilled',
  'abandoned',
  'broken',
];

export const AI_REVIEW_NOTICE =
  'Automatiserad bedömning gjord av en AI-modell, inte granskad av en människa.';

/**
 * ClaimReview for a promise with a final verdict, otherwise undefined. No numeric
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
