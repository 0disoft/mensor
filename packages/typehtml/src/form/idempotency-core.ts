import { decodeResult, encodeIdempotencyValue, type IdempotencyJson } from './idempotency-codec.ts';
import { IdempotencyError } from './idempotency-error.ts';
import { isValidRequestKey } from './request-key.ts';

export interface IdempotencyIdentity { readonly scope: string; readonly key: string; readonly inputDigest: string }
export interface IdempotencyClaim extends IdempotencyIdentity {
  readonly token: string;
  readonly now: number;
  readonly expiresAt: number;
}
export type IdempotencyClaimResult = Readonly<{ status: 'claimed' }> | Readonly<{ status: 'replay'; json: string; expiresAt: number }> |
  Readonly<{ status: 'busy' | 'conflict' | 'expired' | 'unknown' }>;
type MaybePromise<T> = T | Promise<T>;

export const DEFAULT_IDEMPOTENCY_TTL_MS = 86_400_000;

export function snapshotIdempotencyIdentity(options: IdempotencyIdentity): IdempotencyIdentity {
  const identity = Object.freeze({ scope: options.scope, key: options.key, inputDigest: options.inputDigest });
  assertIdempotencyIdentity(identity);
  return identity;
}

export function readReplay<T extends IdempotencyJson>(result: Extract<IdempotencyClaimResult, { status: 'replay' }>): T {
  try { return decodeResult<T>(result.json); }
  catch (cause) { throw new IdempotencyError(503, 'IDEMPOTENCY_CORRUPT_RESULT', { cause }); }
}

export function rejectClaim(result: Exclude<IdempotencyClaimResult, { status: 'claimed' | 'replay' }>): never {
  if (result.status === 'expired') throw new IdempotencyError(410, 'IDEMPOTENCY_EXPIRED');
  if (!['busy', 'conflict', 'unknown'].includes(result.status)) throw new IdempotencyError(503, 'IDEMPOTENCY_CORRUPT_RESULT');
  throw new IdempotencyError(409, `IDEMPOTENCY_${result.status.toUpperCase()}`);
}

/** Preserve conflict precedence and never recycle a stored key after expiry. */
export function existingClaim(claim: IdempotencyClaim, digest: string, expiresAt: number,
  state: 'pending' | 'complete' | 'unknown', json: string | null | undefined,
): IdempotencyClaimResult {
  if (digest !== claim.inputDigest) return { status: 'conflict' };
  if (claim.now >= expiresAt) return { status: 'expired' };
  if (state === 'complete') {
    if (typeof json !== 'string') throw new IdempotencyError(503, 'IDEMPOTENCY_CORRUPT_RECORD');
    return { status: 'replay', json, expiresAt };
  }
  return { status: state === 'unknown' ? 'unknown' : 'busy' };
}

/**
 * All methods must be atomic and durable for a production shared store. Completion is a token-fenced CAS.
 * Pending, uncertain and expired keys MUST NOT be reclaimed automatically, even after their TTL.
 * TTL limits replay, not the lifetime of the uniqueness tombstone. Operators own archival policy.
 */
export interface IdempotencyStore {
  claim(claim: IdempotencyClaim, signal?: AbortSignal): MaybePromise<IdempotencyClaimResult>;
  complete(identity: IdempotencyIdentity, token: string, json: string, signal?: AbortSignal): MaybePromise<boolean>;
  markUnknown(identity: IdempotencyIdentity, token: string, signal?: AbortSignal): MaybePromise<boolean>;
}

export { IdempotencyError } from './idempotency-error.ts';

export function assertIdempotencyIdentity(identity: IdempotencyIdentity): void {
  // UTF-8 stores replace lone surrogates, which would merge distinct JavaScript scopes.
  if (typeof identity.scope !== 'string' || identity.scope.length === 0 || identity.scope.length > 4096 || !identity.scope.isWellFormed()) throw new TypeError('invalid idempotency scope');
  if (typeof identity.key !== 'string' || !isValidRequestKey(identity.key)) throw new TypeError('invalid idempotency key');
  if (typeof identity.inputDigest !== 'string' || !/^[a-f0-9]{64}$/.test(identity.inputDigest)) throw new TypeError('invalid idempotency input digest');
}

export function assertIdempotencyClaim(claim: IdempotencyClaim): void {
  assertIdempotencyIdentity(claim);
  if (typeof claim.token !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(claim.token)) throw new TypeError('invalid idempotency fencing token');
  if (!Number.isSafeInteger(claim.now) || claim.now < 0 || !Number.isSafeInteger(claim.expiresAt) || claim.expiresAt <= claim.now) throw new RangeError('invalid idempotency expiry');
}

export interface ExecuteIdempotentOptions<T extends IdempotencyJson> extends IdempotencyIdentity {
  readonly store: IdempotencyStore;
  /** Rechecked for EVERY call, including replays; never cache an authorization decision. */
  readonly authorize: (signal?: AbortSignal) => MaybePromise<boolean>;
  readonly execute: (signal?: AbortSignal) => MaybePromise<T>;
  readonly signal?: AbortSignal;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly newToken?: () => string;
  /** Per-operation deadline, including host callbacks and remote stores. Defaults to 30 seconds. */
  readonly timeoutMs?: number;
}

/** Bound an adapter that ignores cancellation too; late settlements cannot win the already-failed call. */
async function boundedOperation<T>(operation: (signal: AbortSignal) => MaybePromise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal!.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new IdempotencyError(503, 'IDEMPOTENCY_TIMEOUT', {
    cause: new DOMException('idempotency operation exceeded its deadline', 'TimeoutError'),
  })), timeoutMs);
  let stop: (() => void) | undefined;
  try {
    const result = operation(controller.signal);
    // Preserve a synchronous successful effect even if it observed a disconnect just before returning.
    if (result === null || (typeof result !== 'object' && typeof result !== 'function') || !('then' in result)) return result;
    return await new Promise<T>((resolve, reject) => {
      stop = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', stop, { once: true });
      Promise.resolve(result).then(resolve, reject);
      if (controller.signal.aborted) stop();
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (stop !== undefined) controller.signal.removeEventListener('abort', stop);
  }
}

/**
 * At-most-one automatic attempt: an exception/cancellation after claim leaves a blocked key, never a retry.
 * A crash between a host side effect and completion remains uncertain; this is NOT an exactly-once transaction.
 * Use a store-specific transaction with the business write when the two records share a database.
 */
export async function executeIdempotentCore<T extends IdempotencyJson>(options: ExecuteIdempotentOptions<T>, defaultToken: () => string): Promise<Readonly<{ value: T; replayed: boolean }>> {
  const identity = snapshotIdempotencyIdentity(options);
  const { signal, store, authorize, execute } = options;
  const newToken = options.newToken ?? defaultToken;
  const clock = options.now ?? Date.now;
  signal?.throwIfAborted();
  const ttl = options.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(ttl) || ttl <= 0 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError('invalid idempotency TTL or timeout');
  if (await boundedOperation(authorize, timeoutMs, signal) !== true) throw new IdempotencyError(403, 'IDEMPOTENCY_FORBIDDEN');
  signal?.throwIfAborted();
  // Authorization may perform I/O; start the acceptance lifetime only after it finishes.
  const now = clock();
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + ttl)) throw new RangeError('invalid idempotency clock or TTL');
  const currentTime = () => {
    const measured = clock();
    if (!Number.isSafeInteger(measured) || measured < now) throw new RangeError('invalid idempotency clock');
    return measured;
  };
  const token = newToken();
  const claim = Object.freeze({ ...identity, token, now, expiresAt: now + ttl });
  assertIdempotencyClaim(claim);
  const result = await boundedOperation((operationSignal) => store.claim(claim, operationSignal), timeoutMs, signal);
  if (result === null || typeof result !== 'object' || !Object.hasOwn(result, 'status')) throw new IdempotencyError(503, 'IDEMPOTENCY_CORRUPT_RESULT');
  if (result.status === 'replay') {
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(result.expiresAt) || result.expiresAt < 1) throw new IdempotencyError(503, 'IDEMPOTENCY_CORRUPT_RESULT');
    if (currentTime() >= result.expiresAt) throw new IdempotencyError(410, 'IDEMPOTENCY_EXPIRED');
    const value = readReplay<T>(result);
    return Object.freeze({ value, replayed: true });
  }
  if (result.status !== 'claimed') {
    signal?.throwIfAborted();
    rejectClaim(result);
  }
  try {
    signal?.throwIfAborted();
    if (currentTime() >= claim.expiresAt) throw new IdempotencyError(410, 'IDEMPOTENCY_EXPIRED');
    const value = await boundedOperation(execute, timeoutMs, signal);
    const json = encodeIdempotencyValue(value);
    // Complete even if the caller disconnected after the effect, so a later authorized replay can recover.
    if (await boundedOperation((operationSignal) => store.complete(identity, token, json, operationSignal), timeoutMs) !== true) throw new IdempotencyError(503, 'IDEMPOTENCY_COMPLETION_UNCERTAIN');
    signal?.throwIfAborted();
    return Object.freeze({ value: JSON.parse(json) as T, replayed: false });
  } catch (error) {
    try { await boundedOperation((operationSignal) => store.markUnknown(identity, token, operationSignal), Math.min(timeoutMs, 1000)); }
    catch { /* Pending also blocks retries; preserve the original failure. */ }
    signal?.throwIfAborted();
    throw error;
  }
}
