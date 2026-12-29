import { createHmac, randomBytes as platformRandomBytes, timingSafeEqual } from 'node:crypto';
import { CsrfError } from '../runtime/csrf-error.ts';
import { escapeHtml } from '../render/html-escape.ts';
import { clock, positiveInteger } from './security-time.ts';

export interface SignedCsrfOptions {
  /** At least 32 secret bytes, supplied by the host's secret manager. */
  readonly secret: string | Uint8Array;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly randomBytes?: (size: number) => Uint8Array;
}

/** Signed, session-bound tokens. The host still owns authentication, cookies and key rotation. */
export function createSignedCsrf(options: SignedCsrfOptions): Readonly<{
  issue(sessionId: string): string;
  verify(token: string, sessionId: string): boolean;
  assert(token: string, sessionId: string): void;
}> {
  const secret = Buffer.from(typeof options.secret === 'string' ? new TextEncoder().encode(options.secret) : options.secret);
  if (secret.length < 32) throw new RangeError('CSRF secret must contain at least 32 bytes');
  const ttl = positiveInteger(options.ttlMs ?? 3_600_000, 'CSRF ttl');
  const now = options.now ?? Date.now;
  const random = options.randomBytes ?? platformRandomBytes;
  const session = (id: string) => typeof id === 'string' && id.length > 0 && id.length <= 4096;
  const signature = (id: string, issued: number, expires: number, nonce: string) => createHmac('sha256', secret)
    .update(JSON.stringify(['typehtml-csrf/1', id, issued, expires, nonce])).digest();
  const verify = (token: string, sessionId: string): boolean => {
    if (typeof token !== 'string' || token.length > 256 || !session(sessionId)) return false;
    const parts = /^v1\.(0|[1-9][0-9]*)\.([1-9][0-9]*)\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (parts === null) return false;
    const issued = Number(parts[1]);
    const expires = Number(parts[2]);
    if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) || expires <= issued || expires - issued > ttl) return false;
    const measured = clock(now);
    if (measured < issued || measured >= expires) return false;
    const received = Buffer.from(parts[4]!, 'base64url');
    if (received.length !== 32 || received.toString('base64url') !== parts[4]) return false;
    return timingSafeEqual(received, signature(sessionId, issued, expires, parts[3]!));
  };
  return Object.freeze({
    issue(sessionId: string): string {
      if (!session(sessionId)) throw new TypeError('a stable authenticated session ID is required');
      const issued = clock(now);
      const expires = issued + ttl;
      if (!Number.isSafeInteger(expires)) throw new RangeError('CSRF expiry overflow');
      const bytes = random(32);
      if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw new TypeError('CSRF random source must return 32 bytes');
      const nonce = Buffer.from(bytes).toString('base64url');
      return `v1.${issued}.${expires}.${nonce}.${signature(sessionId, issued, expires, nonce).toString('base64url')}`;
    },
    verify,
    assert(token: string, sessionId: string): void { if (!verify(token, sessionId)) throw new CsrfError(); },
  });
}

export function csrfField(token: string): string {
  return `<input type="hidden" name="_bc_csrf" value="${escapeHtml(token)}">`;
}

export { RateLimitError, RateLimitUnavailableError, consumeRateLimit, InMemoryRateLimiter, assertRateLimit,
  type RequestRateLimiter, type RequestRateLimitDecision } from './rate-limit.ts';
