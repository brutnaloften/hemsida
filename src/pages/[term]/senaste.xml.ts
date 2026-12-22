import type { APIRoute } from 'astro';
import { renderTermFeed } from '@/lib/feed-pages';
import { termPaths } from '@/lib/term-paths';

export const getStaticPaths = termPaths;

export const GET: APIRoute = async ({ params, site }) =>
  new Response(await renderTermFeed(site!, params.term!), {
    headers: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
  });
