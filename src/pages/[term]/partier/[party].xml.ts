import type { APIRoute } from 'astro';
import { renderTermFeed } from '@/lib/feed-pages';
import { termPartyPaths } from '@/lib/term-paths';

export const getStaticPaths = termPartyPaths;

export const GET: APIRoute = async ({ params, props, site }) =>
  new Response(await renderTermFeed(site!, params.term!, props.party), {
    headers: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
  });
