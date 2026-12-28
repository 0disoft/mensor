import { canonicalResult } from './idempotency-codec.ts';
import {
  assertIdempotencyClaim, assertIdempotencyIdentity, existingClaim, IdempotencyError,
  type IdempotencyClaim, type IdempotencyClaimResult, type IdempotencyIdentity, type IdempotencyStore,
} from './idempotency-core.ts';

interface MemoryRecord { readonly digest: string; readonly token: string; readonly expiresAt: number; status: 'pending' | 'complete' | 'unknown'; json?: string }

/** Test/development store, bounded and process-local; do not use for durable effects or across replicas. */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, MemoryRecord>();
  private readonly maxRecords: number;
  constructor(options: Readonly<{ maxRecords?: number }> = {}) {
    this.maxRecords = options.maxRecords ?? 10_000;
    if (!Number.isSafeInteger(this.maxRecords) || this.maxRecords <= 0) throw new RangeError('invalid idempotency capacity');
  }
  private key(identity: IdempotencyIdentity): string { return JSON.stringify([identity.scope, identity.key]); }
  claim(claim: IdempotencyClaim, signal?: AbortSignal): IdempotencyClaimResult {
    signal?.throwIfAborted(); assertIdempotencyClaim(claim);
    const key = this.key(claim);
    const current = this.records.get(key);
    if (current !== undefined) {
      return existingClaim(claim, current.digest, current.expiresAt, current.status, current.json);
    }
    if (this.records.size >= this.maxRecords) throw new IdempotencyError(503, 'IDEMPOTENCY_CAPACITY');
    this.records.set(key, { digest: claim.inputDigest, token: claim.token, expiresAt: claim.expiresAt, status: 'pending' });
    return { status: 'claimed' };
  }
  complete(identity: IdempotencyIdentity, token: string, json: string, signal?: AbortSignal): boolean {
    signal?.throwIfAborted(); assertIdempotencyIdentity(identity);
    const canonical = canonicalResult(json);
    const current = this.records.get(this.key(identity));
    if (current === undefined || current.status !== 'pending' || current.token !== token || current.digest !== identity.inputDigest) return false;
    current.json = canonical; current.status = 'complete'; return true;
  }
  markUnknown(identity: IdempotencyIdentity, token: string, signal?: AbortSignal): boolean {
    signal?.throwIfAborted(); assertIdempotencyIdentity(identity);
    const current = this.records.get(this.key(identity));
    if (current === undefined || current.status !== 'pending' || current.token !== token || current.digest !== identity.inputDigest) return false;
    current.status = 'unknown'; return true;
  }
}
