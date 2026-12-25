/**
 * Turnstile server-side validation (https://developers.cloudflare.com/turnstile/get-started/server-side-validation/,
 * checked 2026-12-25): POST the token to siteverify with the secret, then check `success`, and
 * that `hostname` and `action` are the ones our own widget uses. Tokens are valid 300 seconds and
 * single-use, but Cloudflare's reuse detection is eventually consistent, so the store keeps its
 * own record of used tokens as well (`./store.ts`, `tt:` keys).
 */

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Turnstile's documented maximum token length. */
export const MAX_TURNSTILE_TOKEN_LENGTH = 2048;

export interface TurnstileExpectation {
  hostname: string;
  action: string;
}

export type TurnstileVerifier = (token: string, remoteIp: string | null) => Promise<boolean>;

export function createTurnstileVerifier(
  secret: string,
  expect: TurnstileExpectation,
  fetchImpl: typeof fetch = fetch,
): TurnstileVerifier {
  return async (token, remoteIp) => {
    if (token.length === 0 || token.length > MAX_TURNSTILE_TOKEN_LENGTH) return false;
    const form = new URLSearchParams({ secret, response: token });
    if (remoteIp) form.set('remoteip', remoteIp);
    let res: Response;
    try {
      res = await fetchImpl(SITEVERIFY_URL, { method: 'POST', body: form });
    } catch {
      return false;
    }
    if (!res.ok) return false;
    let json: { success?: unknown; hostname?: unknown; action?: unknown };
    try {
      json = await res.json();
    } catch {
      return false;
    }
    return (
      json.success === true && json.hostname === expect.hostname && json.action === expect.action
    );
  };
}
