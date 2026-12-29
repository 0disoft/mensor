import { freeze } from '../v2/graph.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { FormHttpError } from '../form/boundary.ts';
import { copy, token, type Plan } from './graph.ts';
import { checkSnapshot, type Snapshot, type Patch } from './edit.ts';

export type Receipt = Readonly<{ format: 'typehtml-receipt/4'; patch: Patch; commit: number }>;
export type HistorySegment = Readonly<{ base: Snapshot; prefix: readonly Receipt[] }>;
export type RecordState = Readonly<{
  deployment?: import('./transition.ts').Deployment;
  segment?: HistorySegment & { previous?: string; migrating?: boolean };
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
  // Optional: compare and switch the active record and its single isolated backup atomically.
  archive?(key: string, version: string): Awaitable<HistorySegment | undefined>;
  switchHistory?(
    key: string,
    version: string,
    next: RecordState,
    backup: HistorySegment | null,
  ): Awaitable<boolean>;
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
  const backups = new Map<string, { version: string; segment: HistorySegment }>();
  return {
    capability: 'typehtml-atomic/1',
    load: (key) => states.get(key),
    archive(key, version) {
      const item = backups.get(key);
      return item?.version === version ? item.segment : undefined;
    },
    switchHistory(key, version, next, backup) {
      if (states.get(key)?.version !== version) return false;
      if (backup) backups.set(key, { version, segment: backup });
      else backups.delete(key);
      states.set(key, next);
      return true;
    },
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
  function setupArchive() {
    db.exec(
      'CREATE TABLE IF NOT EXISTS typehtml_history_v4 (id TEXT PRIMARY KEY, version TEXT NOT NULL, data TEXT NOT NULL)',
    );
  }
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
    archive(key, version) {
      setupArchive();
      const row = query('SELECT data FROM typehtml_history_v4 WHERE id=? AND version=?', (s) =>
        s.get(key, version),
      );
      if (row == null) return;
      if (typeof row !== 'object' || !('data' in row) || typeof row.data !== 'string')
        throw new TypeError('invalid history backup');
      return freeze(JSON.parse(row.data) as HistorySegment);
    },
    switchHistory(key, version, next, backup) {
      setupArchive();
      const data = canonicalJson(next);
      const old = backup && canonicalJson(backup);
      db.exec('SAVEPOINT typehtml_history_switch');
      try {
        if (old !== null)
          query('INSERT OR REPLACE INTO typehtml_history_v4(id,version,data) VALUES(?,?,?)', (s) =>
            s.run(key, version, old),
          );
        else query('DELETE FROM typehtml_history_v4 WHERE id=?', (s) => s.run(key));
        const changed = query('UPDATE typehtml_documents_v4 SET version=?,data=? WHERE id=? AND version=?', (s) =>
          s.run(next.version, data, key, version),
        );
        if (Number(changed.changes) !== 1) {
          db.exec('ROLLBACK TO typehtml_history_switch');
          db.exec('RELEASE typehtml_history_switch');
          return false;
        }
        db.exec('RELEASE typehtml_history_switch');
        return true;
      } catch (error) {
        try {
          db.exec('ROLLBACK TO typehtml_history_switch');
          db.exec('RELEASE typehtml_history_switch');
        } catch (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            `SQLite history switch and rollback failed: ${String(error)}`,
            { cause: error },
          );
        }
        throw error;
      }
    },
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
  const segment = state.segment;
  const deployment = state.deployment;
  const expired = state.expired.concat(removed.map((h) => h.receipt.patch.batchId));
  for (const { original } of removed) {
    if (original && !expired.includes(original.batchId)) expired.push(original.batchId);
  }
  const links = deployment?.links.filter((link) => {
    if (link.baseCommit >= commit) return true;
    for (const id of [link.before, link.after]) if (!expired.includes(id)) expired.push(id);
    return false;
  });
  return {
    ...state,
    ...(segment && {
      segment: {
        ...segment,
        prefix: [
          ...segment.prefix,
          ...removed.filter((h) => h.receipt.commit > segment.base.commit).map((h) => h.receipt),
        ],
      },
    }),
    floor: commit,
    expired,
    ...(deployment && links && { deployment: { ...deployment, links } }),
    history: state.history.filter((h) => h.receipt.commit > commit),
  };
}
export async function expireThrough(store: AtomicStore, plan: Plan, id: string, commit: number) {
  const state = await current(store, plan, id);
  if (
    state.writer !== 'v4' ||
    (state.segment && commit > state.floor) ||
    !Number.isSafeInteger(commit) ||
    commit < state.floor ||
    commit > state.snapshot.commit
  )
    throw new TypeError('invalid retention floor');
  return replace(store, plan, state, retained(state, commit));
}
