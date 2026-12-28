import { createHash, randomBytes } from 'node:crypto';
import { escapeHtml } from '../render/html-escape.ts';
import { isValidRequestKey } from './request-key.ts';
import { digestIdempotencyValue, type IdempotencyJson } from './idempotency-codec.ts';
import { executeIdempotentCore, type ExecuteIdempotentOptions } from './idempotency-core.ts';

export { encodeIdempotencyValue, type IdempotencyJson } from './idempotency-codec.ts';
export {
  assertIdempotencyClaim, assertIdempotencyIdentity, IdempotencyError,
  type ExecuteIdempotentOptions, type IdempotencyClaim, type IdempotencyClaimResult, type IdempotencyIdentity, type IdempotencyStore,
} from './idempotency-core.ts';
export { InMemoryIdempotencyStore } from './idempotency-memory.ts';

export function idempotencyDigest(input: unknown): string {
  return digestIdempotencyValue(input, text => createHash('sha256').update(text).digest('hex'));
}

export function createIdempotencyKey(): string { return randomBytes(32).toString('base64url'); }

export function idempotencyField(key = createIdempotencyKey()): string {
  if (!isValidRequestKey(key)) throw new TypeError('invalid idempotency key');
  return `<input type="hidden" name="_bc_request" value="${escapeHtml(key)}">`;
}

/** One automatic attempt per key. Replay always rechecks authorization. */
export function executeIdempotent<T extends IdempotencyJson>(options: ExecuteIdempotentOptions<T>): Promise<Readonly<{ value: T; replayed: boolean }>> {
  return executeIdempotentCore(options, createIdempotencyKey);
}
