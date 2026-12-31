import type { APIRoute } from 'astro';
import { getDecisionData } from '@/lib/decision-data';
import { termPaths } from '@/lib/term-paths';

export const getStaticPaths = termPaths;

export const GET: APIRoute = async ({ params }) =>
  new Response(JSON.stringify((await getDecisionData(params.term!)).rows), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
