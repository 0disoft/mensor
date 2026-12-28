import { canonicalResult } from '../../form/idempotency-codec.ts';
import {
  DEFAULT_IDEMPOTENCY_TTL_MS, existingClaim, readReplay, rejectClaim, snapshotIdempotencyIdentity,
} from '../../form/idempotency-core.ts';
import { Database } from 'bun:sqlite';
import { isAsyncFunction } from 'node:util/types';
import { FormHttpError, type FormContext } from '../../form/boundary.ts';
import { boundAction } from '../../form/contract-runtime.ts';
import { prepareContractActionIdentity, type ContractRouteRequestIdentityOptions } from '../../form/contract-idempotency.ts';
import type { ContractRouteActionOptions, PrepareRouteAction } from '../../form/contract-router.ts';
import type { DefinedSchemaForm } from '../../form/schema-form.ts';
import type { AnyStandardSchema, InferStandardInput, InferStandardOutput } from '../../form/standard-schema.ts';
import {
  assertIdempotencyClaim, assertIdempotencyIdentity, createIdempotencyKey, idempotencyDigest, encodeIdempotencyValue, IdempotencyError,
  type IdempotencyClaim, type IdempotencyClaimResult, type IdempotencyIdentity, type IdempotencyJson, type IdempotencyStore,
} from '../../form/idempotency.ts';
import { createPrivateDatabaseFile } from './database-file.ts';

interface Row { input_digest: string; token: string; expires_at: number; state: 'pending' | 'complete' | 'unknown'; outcome_json: string | null }

function isDeclaredAsync(callback: Function): boolean {
  // util/types does not recognize bound async functions, but their intrinsic tag is retained.
  return isAsyncFunction(callback) || Object.prototype.toString.call(callback) === '[object AsyncFunction]';
}

export type SqliteAtomicActionOptions<Input, Output, Principal extends object, Result extends IdempotencyJson, Projected = Output> =
  Omit<ContractRouteActionOptions<Input, Output, Principal, NoInfer<Result>, Projected>, 'authorize' | 'execute' | 'idempotency'> & {
    readonly authorize: (context: FormContext<Input, Principal>, db: Database) => boolean;
    readonly execute: (context: FormContext<Input, Principal>, db: Database) => Result;
    readonly idempotency: ContractRouteRequestIdentityOptions<Input, Principal> & Readonly<{
      store: SqliteIdempotencyStore;
      ttlMs?: number;
    }>;
  };

/** Register one canonical router action with same-database authorization, SQL and receipt storage. */
export function registerSqliteAtomicAction<Principal extends object, Input extends AnyStandardSchema, Output extends AnyStandardSchema, Result extends IdempotencyJson>(
  register: PrepareRouteAction<Principal>,
  form: DefinedSchemaForm<DefinedSchemaForm['fields'], Input, Output>,
  options: SqliteAtomicActionOptions<InferStandardOutput<Input>, InferStandardOutput<Output>, NoInfer<Principal>, Result, InferStandardInput<Output>>,
): ReturnType<PrepareRouteAction<Principal>> {
  const identity = boundAction(form);
  if (identity === undefined) throw new TypeError('atomic SQLite actions require a bound contract action');
  if (form.protocol?.requestKey !== 'required') throw new TypeError('atomic SQLite actions require a declared request key');
  const { idempotency, authorize, execute, ...response } = options;
  if (typeof authorize !== 'function' || typeof execute !== 'function' || isDeclaredAsync(authorize) || isDeclaredAsync(execute)) {
    throw new TypeError('atomic SQLite action callbacks must be synchronous functions');
  }
  const { store, ttlMs } = idempotency;
  if (!(store instanceof SqliteIdempotencyStore)) throw new TypeError('atomic SQLite actions require a SqliteIdempotencyStore');
  const identify = prepareContractActionIdentity(identity, idempotency, idempotencyDigest);
  return register(form, {
    ...response,
    // Authorization runs under the SQLite write lock, including for completed keys.
    authorize: () => true,
    execute(context) {
      const signal = context.request.signal;
      const transactionContext = Object.freeze({ ...context, signal });
      const requestIdentity = identify(transactionContext);
      try {
        return store.executeAtomic({ ...requestIdentity, signal, ttlMs,
          authorize: authorize.bind(options, transactionContext),
          execute: execute.bind(options, transactionContext),
        }).value;
      } catch (error) {
        if (error instanceof IdempotencyError && error.code === 'IDEMPOTENCY_FORBIDDEN') throw new FormHttpError(404, 'NOT_FOUND');
        throw error;
      }
    },
  });
}

/** Durable token-fenced storage. Keys are never silently recycled; expired rows remain uniqueness tombstones. */
export class SqliteIdempotencyStore implements IdempotencyStore {
  private readonly db: Database;
  constructor(filename: string) {
    createPrivateDatabaseFile(filename);
    const db = new Database(filename, { strict: true });
    let ready = false;
    try {
      db.exec('PRAGMA busy_timeout = 1000');
      if (filename !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = FULL');
      db.exec(`CREATE TABLE IF NOT EXISTS typehtml_idempotency (
        scope TEXT NOT NULL, request_key TEXT NOT NULL, input_digest TEXT NOT NULL,
        token TEXT NOT NULL, expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'complete', 'unknown')),
        outcome_json TEXT,
        PRIMARY KEY (scope, request_key),
        CHECK ((state = 'complete' AND outcome_json IS NOT NULL) OR (state != 'complete' AND outcome_json IS NULL))
      ) STRICT;`);
      ready = true;
    } finally { if (!ready) db.close(true); }
    this.db = db;
  }

  claim(claim: IdempotencyClaim, signal?: AbortSignal): IdempotencyClaimResult {
    signal?.throwIfAborted(); assertIdempotencyClaim(claim);
    return this.db.transaction(() => this.claimInsideTransaction(claim)).immediate();
  }

  private claimInsideTransaction(claim: IdempotencyClaim): IdempotencyClaimResult {
    const changed = this.db.query(`INSERT INTO typehtml_idempotency
      (scope, request_key, input_digest, token, expires_at, state, outcome_json)
      VALUES (?, ?, ?, ?, ?, 'pending', NULL) ON CONFLICT(scope, request_key) DO NOTHING`)
      .run(claim.scope, claim.key, claim.inputDigest, claim.token, claim.expiresAt).changes;
    if (changed === 1) return { status: 'claimed' };
    const row = this.db.query('SELECT input_digest, token, expires_at, state, outcome_json FROM typehtml_idempotency WHERE scope = ? AND request_key = ?')
      .get(claim.scope, claim.key) as Row | null;
    if (row === null) throw new IdempotencyError(503, 'IDEMPOTENCY_MISSING_RECORD');
    if (!/^[a-f0-9]{64}$/.test(row.input_digest) || !/^[A-Za-z0-9_-]{16,128}$/.test(row.token) ||
        !Number.isSafeInteger(row.expires_at) || row.expires_at < 1 || !['pending', 'complete', 'unknown'].includes(row.state) ||
        (row.state === 'complete' ? typeof row.outcome_json !== 'string' : row.outcome_json !== null)) {
      throw new IdempotencyError(503, 'IDEMPOTENCY_CORRUPT_RECORD');
    }
    return existingClaim(claim, row.input_digest, row.expires_at, row.state, row.outcome_json);
  }

  complete(identity: IdempotencyIdentity, token: string, json: string, signal?: AbortSignal): boolean {
    signal?.throwIfAborted(); assertIdempotencyIdentity(identity);
    const canonical = canonicalResult(json);
    return this.db.query(`UPDATE typehtml_idempotency SET state = 'complete', outcome_json = ?
      WHERE scope = ? AND request_key = ? AND input_digest = ? AND token = ? AND state = 'pending'`)
      .run(canonical, identity.scope, identity.key, identity.inputDigest, token).changes === 1;
  }

  markUnknown(identity: IdempotencyIdentity, token: string, signal?: AbortSignal): boolean {
    signal?.throwIfAborted(); assertIdempotencyIdentity(identity);
    return this.db.query(`UPDATE typehtml_idempotency SET state = 'unknown'
      WHERE scope = ? AND request_key = ? AND input_digest = ? AND token = ? AND state = 'pending'`)
      .run(identity.scope, identity.key, identity.inputDigest, token).changes === 1;
  }

  /**
   * Same-database atomic alternative: business writes and the cached outcome commit together.
   * authorize and execute MUST be synchronous, and execute MUST only affect this SQLite transaction.
   * External effects cannot be rolled back by SQLite; use an outbox for those effects.
   */
  executeAtomic<T extends IdempotencyJson>(options: IdempotencyIdentity & Readonly<{
    authorize: (db: Database) => boolean;
    execute: (db: Database) => T;
    signal?: AbortSignal;
    ttlMs?: number;
    now?: () => number;
    newToken?: () => string;
  }>): Readonly<{ value: T; replayed: boolean }> {
    const identity = snapshotIdempotencyIdentity(options);
    const { signal, authorize, execute } = options;
    const clock = options.now ?? Date.now;
    const newToken = options.newToken ?? createIdempotencyKey;
    const ttl = options.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    signal?.throwIfAborted();
    if (isDeclaredAsync(execute) || isDeclaredAsync(authorize)) throw new TypeError('executeAtomic callbacks must be synchronous');
    return this.db.transaction(() => {
      signal?.throwIfAborted();
      // The permission read shares the write transaction's current snapshot and lock, including replay.
      if (Reflect.apply(authorize, options, [this.db]) !== true) throw new IdempotencyError(403, 'IDEMPOTENCY_FORBIDDEN');
      signal?.throwIfAborted();
      const token = newToken();
      if (!Number.isSafeInteger(ttl) || ttl <= 0) throw new RangeError('invalid idempotency TTL');
      const now = clock();
      const claim = { ...identity, token, now, expiresAt: now + ttl };
      assertIdempotencyClaim(claim);
      const result = this.claimInsideTransaction(claim);
      if (result.status === 'replay') {
        signal?.throwIfAborted();
        const value = readReplay<T>(result);
        signal?.throwIfAborted();
        return Object.freeze({ value, replayed: true });
      }
      if (result.status !== 'claimed') rejectClaim(result);
      signal?.throwIfAborted();
      const value = Reflect.apply(execute, options, [this.db]) as T;
      const json = encodeIdempotencyValue(value);
      signal?.throwIfAborted();
      if (!this.complete(identity, token, json)) throw new IdempotencyError(503, 'IDEMPOTENCY_COMPLETION_UNCERTAIN');
      return Object.freeze({ value: JSON.parse(json) as T, replayed: false });
    }).immediate();
  }

  close(): void { this.db.close(); }
}

/** Stream redacted metadata from an existing database without running the writable constructor. */
export function* readReceiptMetadata(filename:string):Generator<import('../../v2/inspection.ts').ReceiptMetadata>{
 const db=new Database(filename,{readonly:true,strict:true});
 try{
 const query=db.query<{scope:string;state:Row['state'];expires_at:number;input_digest:string;outcome_json:string|null},[]>('SELECT scope,state,expires_at,input_digest,outcome_json FROM typehtml_idempotency');
 for(const row of query.iterate()){
 let identity:unknown;
 try{identity=JSON.parse(row.scope);}catch{continue;}
 if(!Array.isArray(identity)||!['typehtml-contract-action/1','typehtml-contract-action/2'].includes(identity[0]))continue;
 const base={formId:identity[1],action:identity[2],expiresAt:row.expires_at,state:row.state};
 if(row.outcome_json===null){yield base;continue;}
 let value;
 try{value=JSON.parse(row.outcome_json);}catch{yield {...base,conflict:true};continue;}
 if(value?.format!=='typehtml-receipt/2'&&value?.format!=='typehtml-receipt/3'){yield base;continue;}
 yield {...base,contract:value.contract,outputDigest:value.outputDigest,conflict:value.inputDigest!==row.input_digest||!Object.hasOwn(value,'result')};
 }
 }finally{db.close();}
}

import type { Context } from '../../v2/runtime.ts';
import type { Receipts } from '../../v2/receipt.ts';

/** Keyed v2 actions only. All transactional callbacks must use this database synchronously. */
export function sqliteReceipts<P extends object>(
  options: Omit<Receipts<P>, 'store' | 'atomic'> & {
    store: SqliteIdempotencyStore;
    authorize(ctx: Context<P>, db: Database): boolean;
    revision?(ctx: Context<P>, db: Database): string;
    execute(ctx: Context<P>, db: Database): IdempotencyJson;
    ttlMs?: number;
  },
): Receipts<P> {
  const { authorize, execute, revision, store, ttlMs, ...policy } = options;
  if (
    !(store instanceof SqliteIdempotencyStore) ||
    [authorize, execute, ...(revision ? [revision] : [])].some((fn) => typeof fn !== 'function' || isDeclaredAsync(fn))
  )
    throw new TypeError('expected synchronous SQLite actions');
  return {
    ...policy,
    store,
    atomic(ctx, identity, wrap) {
      try {
        return store.executeAtomic({
          ...identity,
          ttlMs,
          signal: ctx.request.signal,
          authorize: (db) => authorize(ctx, db),
          execute(db) {
            if (ctx.plan.action.patch && !revision) throw new TypeError('patch requires locked revision check');
            if (revision && revision(ctx, db) !== ctx.revision) throw new FormHttpError(409, 'REVISION_CONFLICT');
            return wrap(execute(ctx, db));
          },
        }).value;
      } catch (error) {
        if (error instanceof IdempotencyError && error.code === 'IDEMPOTENCY_FORBIDDEN')
          throw new FormHttpError(404, 'NOT_FOUND');
        throw error;
      }
    },
  };
}
