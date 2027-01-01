import type { APIRoute } from 'astro';
import { getMotionData } from '@/lib/motion-data';
import { termPaths } from '@/lib/term-paths';

export const getStaticPaths = termPaths;

export const GET: APIRoute = async ({ params }) =>
  new Response(JSON.stringify((await getMotionData(params.term!)).rows), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
