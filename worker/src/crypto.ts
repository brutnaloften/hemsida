/**
 * Small WebCrypto helpers. Only `crypto.subtle` and `crypto.getRandomValues`, which exist both in
 * the Workers runtime and in Node 22, so the tests run the same code the Worker runs.
 */

const UTF8 = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', UTF8.encode(value)));
}

export async function hmacSha256Hex(key: string, value: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    'raw',
    UTF8.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', k, UTF8.encode(value)));
}

/** Length of a reply token: 32 random bytes, base64url without padding. */
export const REPLY_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** A new reply-link capability token (256 bits from the platform CSPRNG). */
export function newReplyToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/**
 * The only form of a reply token the Worker ever stores or passes around: a SHA-256 of it. A
 * leaked store therefore does not leak working links. Domain-separated so the hash cannot be
 * confused with any other hash the store keeps.
 */
export function replyTokenKey(token: string): Promise<string> {
  return sha256Hex(`reply-token:v1:${token}`);
}

/**
 * The visitor's IP, keyed with a secret and the UTC day, so the stored value says nothing about
 * the IP and yesterday's values cannot be linked to today's (docs/design/submission-flow.md,
 * section 4.5). The raw IP never leaves this function.
 */
export function ipHash(secret: string, day: string, ip: string): Promise<string> {
  return hmacSha256Hex(secret, `ip:v1:${day}:${ip}`);
}

/**
 * What the per-IP quotas count: an IPv4 address as is, an IPv6 address by its /64 prefix, since
 * one IPv6 client (a home connection, a VPS) commonly controls a whole /64 and could otherwise
 * rotate through it to dodge the per-IP limits. Anything unparseable is used as is.
 */
export function quotaSubject(ip: string): string {
  if (!ip.includes(':')) return ip;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return mapped[1]!;
  const zoneless = ip.split('%')[0]!.toLowerCase();
  const [head, tail] = zoneless.split('::') as [string, string | undefined];
  if (zoneless.split('::').length > 2) return ip;
  const h = head === '' ? [] : head.split(':');
  const t = tail === undefined || tail === '' ? [] : tail.split(':');
  // An embedded IPv4 tail (::ffff:1.2.3.4) is in the last 64 bits; it does not affect the prefix.
  const groups =
    tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  if (groups.length < 4 || groups.slice(0, 4).some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip;
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
