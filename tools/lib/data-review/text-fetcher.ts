import { resolve } from 'node:path';
import { isUndecidedBet } from '../decided-by.ts';
import { createTextFetcher, type FetchTextOptions } from '../riksdag-text.ts';

/**
 * The document-text fetcher `tools/review-data-pr.ts` reviews with: the repo's `riksdag-text`
 * cache, refetching a bet cached while still undecided until its decision is recorded
 * (hemsida-ber9). Without that, a bet first cached as `planerat` (e.g. from an older cache
 * archive) would be flagged `planned_not_decided` forever. `overrides` is for tests.
 */
export function createReviewTextFetcher(
  root: string,
  overrides: Pick<FetchTextOptions, 'fetch' | 'sleep'> = {},
): (dokId: string) => Promise<string | null> {
  return createTextFetcher({
    cacheDir: resolve(root, 'tools/out/riksdag-text'),
    refetchIf: (_dokId, cachedXml) => isUndecidedBet(cachedXml),
    ...overrides,
  });
}
