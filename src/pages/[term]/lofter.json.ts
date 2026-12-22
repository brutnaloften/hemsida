import type { APIRoute } from 'astro';
import { getLofterData } from '@/lib/lofter-data';
import { termPaths } from '@/lib/term-paths';

export const getStaticPaths = termPaths;

export const GET: APIRoute = async ({ params }) =>
  new Response(JSON.stringify((await getLofterData(params.term!)).rows), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
