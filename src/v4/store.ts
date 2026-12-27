import { freeze } from '../v2/graph.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { FormHttpError } from '../form/boundary.ts';
import { copy, token, type Plan } from './graph.ts';
import { checkSnapshot, type Snapshot, type Patch } from './edit.ts';

export type Receipt = Readonly<{ format: 'typehtml-receipt/4'; patch: Patch; commit: number }>;
export type RecordState = Readonly<{
  staged?: boolean;
  legacy?: import('../v3/protocol.ts').Snapshot;
  version: string;
  writer: 'v4' | 'paused' | 'v3';
  snapshot: Snapshot;
  floor: number;
  history: readonly {
    owner: string;
    inverses?: readonly import('./undo.ts').Inverse[];
    compensates?: import('./undo.ts').UndoReference;
    receipt: Receipt;
    original?: Readonly<Pick<Patch, 'batchId' | 'baseCommit'>>;
  }[];
  expired: readonly string[];
  used: readonly string[];
}>;
type Awaitable<T> = T | Promise<T>;
/** compareExchange must be linearizable and durable for durable hosts. Never retry a failed comparison. */
export interface AtomicStore {
  readonly capability: 'typehtml-atomic/1';
  load(key: string): Awaitable<RecordState | undefined>;
  compareExchange(key: string, version: string | null, next: RecordState): Awaitable<boolean>;
}
export function assertStore(store: AtomicStore) {
  if (
    store?.capability !== 'typehtml-atomic/1' ||
    typeof store.load !== 'function' ||
    typeof store.compareExchange !== 'function'
  )
    throw new TypeError('atomic document store required');
}
export function memoryStore(): AtomicStore {
  const states = new Map<string, RecordState>();
  return {
    capability: 'typehtml-atomic/1',
    load: (key) => states.get(key),
    compareExchange(key, version, next) {
      if ((states.get(key)?.version ?? null) !== version) return false;
      states.set(key, next);
      return true;
    },
  };
}

// A single SQL mutation publishes state, operation history and receipt together.
// Accepts both node:sqlite DatabaseSync and bun:sqlite Database without importing either.
interface Statement {
  finalize?(): void;
  get(...args: string[]): unknown;
  run(...args: string[]): { changes: number | bigint };
}
export function sqliteStore(db: { prepare(sql: string): Statement; exec(sql: string): unknown }): AtomicStore {
  db.exec(
    'CREATE TABLE IF NOT EXISTS typehtml_documents_v4 (id TEXT PRIMARY KEY, version TEXT NOT NULL, data TEXT NOT NULL)',
  );
  function query<T>(sql: string, run: (stmt: Statement) => T) {
    const stmt = db.prepare(sql);
    try {
      return run(stmt);
    } finally {
      stmt.finalize?.();
    }
  }
  return {
    capability: 'typehtml-atomic/1',
    load(key) {
      const row = query('SELECT data FROM typehtml_documents_v4 WHERE id=?', (s) => s.get(key));
      if (row == null) return;
      if (typeof row !== 'object' || !('data' in row) || typeof row.data !== 'string')
        throw new TypeError('invalid document record');
      return freeze(JSON.parse(row.data) as RecordState);
    },
    compareExchange(key, version, next) {
      const data = canonicalJson(next);
      const result =
        version === null
          ? query(
              'INSERT INTO typehtml_documents_v4(id,version,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING',
              (s) => s.run(key, next.version, data),
            )
          : query('UPDATE typehtml_documents_v4 SET version=?,data=? WHERE id=? AND version=?', (s) =>
              s.run(next.version, data, key, version),
            );
      return Number(result.changes) === 1;
    },
  };
}

export function documentKey(plan: Plan, id: string) {
  token(plan.documentScope);
  token(id);
  return canonicalJson([plan.formId, plan.documentScope, id]);
}
export async function initialize(store: AtomicStore, plan: Plan, initial: Snapshot) {
  return seed(store, plan, initial);
}
export async function seed(store: AtomicStore, plan: Plan, initial: Snapshot, legacy?: RecordState['legacy']) {
  assertStore(store);
  const data = copy(initial);
  checkSnapshot(plan, data);
  if (data.commit !== 0) throw new TypeError('initial commit must be zero');
  const key = documentKey(plan, data.documentId);
  if (
    !(await store.compareExchange(
      key,
      null,
      freeze({
        version: crypto.randomUUID(),
        writer: legacy ? 'v3' : 'v4',
        ...(legacy && { legacy: copy(legacy), staged: true }),
        snapshot: data,
        floor: 0,
        history: [],
        expired: [],
        used: [],
      }),
    ))
  )
    throw new FormHttpError(409, 'ALREADY_INITIALIZED');
}
export async function current(store: AtomicStore, plan: Plan, id: string) {
  const state = await store.load(documentKey(plan, id));
  if (!state) throw new FormHttpError(404, 'NOT_FOUND');
  const s = state.snapshot;
  if (
    s.documentId !== id ||
    s.contractDigest !== plan.digest ||
    s.actionId !== plan.id ||
    s.formId !== plan.formId ||
    s.documentScope !== plan.documentScope
  )
    throw new FormHttpError(409, 'REOPEN_DOCUMENT');
  return state;
}
export async function replace(
  store: AtomicStore,
  plan: Plan,
  state: RecordState,
  next: Omit<RecordState, 'version'>,
) {
  const value = freeze({ ...next, version: crypto.randomUUID() });
  if (!(await store.compareExchange(documentKey(plan, state.snapshot.documentId), state.version, value)))
    throw new FormHttpError(409, 'EDIT_CONFLICT');
  return value;
}
export async function pauseWrites(store: AtomicStore, plan: Plan, id: string) {
  const state = await current(store, plan, id);
  if (state.writer !== 'v4') throw new FormHttpError(409, 'NOT_ACTIVE');
  return replace(store, plan, state, { ...state, writer: 'paused' });
}
export async function resumeWrites(store: AtomicStore, plan: Plan, id: string) {
  const state = await current(store, plan, id);
  if (state.writer !== 'paused') throw new FormHttpError(409, 'NOT_PAUSED');
  return replace(store, plan, state, { ...state, writer: 'v4' });
}
export function retained(state: RecordState, commit: number) {
  const removed = state.history.filter((h) => h.receipt.commit <= commit);
  return {
    ...state,
    floor: commit,
    expired: [...state.expired, ...removed.map((h) => h.receipt.patch.batchId)],
    history: state.history.filter((h) => h.receipt.commit > commit),
  };
}
export async function expireThrough(store: AtomicStore, plan: Plan, id: string, commit: number) {
  const state = await current(store, plan, id);
  if (
    state.writer !== 'v4' ||
    !Number.isSafeInteger(commit) ||
    commit < state.floor ||
    commit > state.snapshot.commit
  )
    throw new TypeError('invalid retention floor');
  return replace(store, plan, state, retained(state, commit));
}
