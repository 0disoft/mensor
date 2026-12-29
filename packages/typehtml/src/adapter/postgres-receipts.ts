import type { AsyncReceipts } from '../v2/receipt.ts';
import type { Context } from '../v2/runtime.ts';
import { FormHttpError } from '../form/boundary.ts';
import { decodeResult, encodeIdempotencyValue, type IdempotencyJson } from '../form/idempotency-codec.ts';
import { DEFAULT_IDEMPOTENCY_TTL_MS, existingClaim, readReplay, rejectClaim } from '../form/idempotency-core.ts';

export const postgresReceiptSchema = `CREATE TABLE IF NOT EXISTS typehtml_receipts_v2 (
scope text NOT NULL, request_key text NOT NULL, digest text NOT NULL,
expires_at bigint NOT NULL, receipt text NOT NULL, PRIMARY KEY(scope,request_key))`;

export interface PgTransaction {
  query(sql: string, params: string[]): Promise<{ rows: Record<string, unknown>[] }>;
}
type Awaitable<T> = T | Promise<T>;
/** transaction must commit after resolution, roll back on rejection, and use READ COMMITTED. */
export function postgresReceipts<P extends object, Tx extends PgTransaction = PgTransaction>(
  options: Omit<AsyncReceipts<P>, 'atomicAsync'> & {
    transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
    authorize(ctx: Context<P>, tx: Tx): Awaitable<boolean>;
    revision?(ctx: Context<P>, tx: Tx): Awaitable<string>;
    execute(ctx: Context<P>, tx: Tx): Awaitable<IdempotencyJson>;
    ttlMs?: number;
  },
): AsyncReceipts<P> {
  const { transaction, authorize, revision, execute, ttlMs = DEFAULT_IDEMPOTENCY_TTL_MS, ...policy } = options;
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new RangeError('invalid receipt TTL');
  return {
    ...policy,
    atomicAsync: async (ctx, identity, wrap) =>
      transaction(async (tx) => {
        const { scope, key, inputDigest } = identity;
        const signal = ctx.request.signal;
        signal.throwIfAborted();
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([scope, key])]);
        signal.throwIfAborted();
        const allowed = await authorize(ctx, tx);
        signal.throwIfAborted();
        if (allowed !== true) throw new FormHttpError(404, 'NOT_FOUND');
        const [record] = (
          await tx.query(
            'SELECT digest, expires_at, receipt FROM typehtml_receipts_v2 WHERE scope=$1 AND request_key=$2 FOR UPDATE',
            [scope, key],
          )
        ).rows;
        const now = Date.now(),
          expiresAt = now + ttlMs;
        if (!Number.isSafeInteger(expiresAt)) throw new RangeError('invalid expiration');
        signal.throwIfAborted();
        if (record) {
          const expires = Number(record.expires_at);
          if (!Number.isSafeInteger(expires) || typeof record.digest !== 'string' || typeof record.receipt !== 'string')
            throw new TypeError('invalid receipt row');
          const result = existingClaim(
            { ...identity, now, expiresAt, token: '' },
            record.digest,
            expires,
            'complete',
            record.receipt,
          );
          if (result.status === 'replay') return readReplay<ReturnType<typeof wrap>>(result);
          if (result.status === 'claimed') throw new Error('unexpected receipt state');
          return rejectClaim(result);
        }
        if (ctx.plan.action.patch && !revision) throw new TypeError('locked revision required');
        if (revision && (await revision(ctx, tx)) !== ctx.revision) throw new FormHttpError(409, 'REVISION_CONFLICT');
        signal.throwIfAborted();
        const result = await execute(ctx, tx);
        signal.throwIfAborted();
        const json = encodeIdempotencyValue(wrap(result));
        await tx.query(
          'INSERT INTO typehtml_receipts_v2(scope,request_key,digest,expires_at,receipt) VALUES ($1,$2,$3,$4,$5)',
          [scope, key, inputDigest, String(expiresAt), json],
        );
        signal.throwIfAborted();
        return decodeResult<ReturnType<typeof wrap>>(json);
      }),
  };
}
