import { canonicalJson } from '../contract/canonical-json.ts';
import { FormHttpError } from '../form/boundary.ts';
import { freeze } from '../v2/graph.ts';
import { applyPatch, checkSnapshot, type Snapshot } from './edit.ts';
import type { Plan } from './graph.ts';
import { validationFloor, type RuleCache } from './reuse.ts';
import {
  current,
  documentKey,
  replace,
  type AtomicStore,
  type RecordState,
  type HistorySegment,
  type Receipt,
} from './store.ts';

export type HistoryPolicy = Readonly<{
  every: number;
  reconnect: number;
  undo: number;
  protect(head: Readonly<Pick<Snapshot, 'documentId' | 'epoch' | 'commit' | 'contractDigest'>>): {
    pending: readonly number[];
    validation?: readonly number[];
    migrating: boolean;
  };
}>;

export function checkPolicy(store: AtomicStore, policy: HistoryPolicy) {
  if (!store.archive || !store.switchHistory) throw new TypeError('atomic history switch required');
  if (
    typeof policy.protect !== 'function' ||
    ![policy.every, policy.reconnect, policy.undo].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !policy.every
  )
    throw new TypeError('invalid compaction windows');
}

export function boundary(
  store: AtomicStore,
  state: RecordState,
  limit: number,
  policy: HistoryPolicy,
  cache?: RuleCache,
) {
  const { documentId, epoch, commit, contractDigest } = state.snapshot;
  const { pending, validation = [], migrating } = policy.protect({ documentId, epoch, commit, contractDigest });
  if (typeof migrating !== 'boolean' || !Array.isArray(pending) || !Array.isArray(validation))
    throw new TypeError('invalid history protection');
  let floor = commit + 1 - Math.max(limit, policy.reconnect, policy.undo);
  for (const cursor of [...pending, ...validation]) {
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > commit)
      throw new TypeError('invalid protected commit');
    floor = Math.min(floor, cursor);
  }
  if (cache) floor = Math.min(floor, validationFloor(cache, store, state.snapshot));
  return { floor: migrating ? state.floor : Math.max(state.floor, floor), migrating };
}

function corrupt(): never {
  throw new FormHttpError(409, 'HISTORY_MISMATCH');
}
function replay(plan: Plan, base: Snapshot, receipts: readonly Receipt[]) {
  checkSnapshot(plan, base);
  let head = base;
  for (const r of receipts) {
    if (r.format !== 'typehtml-receipt/4' || r.commit !== head.commit + 1) corrupt();
    head = freeze({ ...applyPatch(plan, head, r.patch), commit: r.commit });
    checkSnapshot(plan, head);
  }
  return head;
}
function equal(a: Snapshot, b: Snapshot) {
  if (canonicalJson(a) !== canonicalJson(b)) corrupt();
}

function verify(plan: Plan, state: RecordState, segment: HistorySegment) {
  if (
    state.history.length !== state.snapshot.commit - state.floor ||
    segment.base.commit + segment.prefix.length !== state.floor
  )
    corrupt();
  const expired = new Set(state.expired),
    used = new Set(state.used);
  const batches = new Set<string>(),
    ops = new Set<string>();
  if (expired.size !== state.expired.length || used.size !== state.used.length) corrupt();
  const tail = state.history.map((h) => h.receipt);
  for (const r of [...segment.prefix, ...tail]) {
    if (batches.has(r.patch.batchId) || expired.has(r.patch.batchId) !== r.commit <= state.floor) corrupt();
    batches.add(r.patch.batchId);
    for (const { opId } of r.patch.changes) {
      if (!used.has(opId) || ops.has(opId)) corrupt();
      ops.add(opId);
    }
  }
  const checkpoint = replay(plan, segment.base, segment.prefix);
  equal(replay(plan, checkpoint, tail), state.snapshot);
  return checkpoint;
}

async function exchange(
  store: AtomicStore,
  plan: Plan,
  version: string,
  state: RecordState,
  segment: RecordState['segment'],
  backup: HistorySegment | null,
) {
  const next = freeze({ ...state, version: crypto.randomUUID(), ...(segment && { segment }) });
  if (
    !store.switchHistory ||
    !(await store.switchHistory(documentKey(plan, state.snapshot.documentId), version, next, backup))
  )
    throw new FormHttpError(409, 'EDIT_CONFLICT');
  return next;
}

export async function publishHistory(
  store: AtomicStore,
  plan: Plan,
  prior: RecordState,
  state: RecordState,
  every?: number,
) {
  const segment = state.segment;
  if (!every && prior.segment?.previous) return exchange(store, plan, prior.version, state, undefined, null);
  if (!every || !segment || segment.migrating || segment.prefix.length < every)
    return replace(store, plan, prior, state);
  const base = verify(plan, state, segment);
  const candidate = { base, prefix: [], previous: prior.version };
  verify(plan, state, candidate);
  return exchange(
    store,
    plan,
    prior.version,
    state,
    candidate,
    freeze({ base: segment.base, prefix: segment.prefix }),
  );
}

// Undo only the physical switch. Never rewind the document or reopen an expired receipt.
export async function restoreHistory(store: AtomicStore, plan: Plan, id: string, reviewedVersion: string) {
  const state = await current(store, plan, id);
  const segment = state.segment;
  if (
    state.version !== reviewedVersion ||
    state.writer !== 'v4' ||
    !segment?.previous ||
    segment.migrating ||
    !store.archive
  )
    throw new FormHttpError(409, 'HISTORY_UNAVAILABLE');
  const prior = await store.archive(documentKey(plan, id), segment.previous);
  if (!prior) corrupt();
  equal(replay(plan, prior.base, prior.prefix), segment.base);
  const restored = { base: prior.base, prefix: [...prior.prefix, ...segment.prefix] };
  verify(plan, state, restored);
  return exchange(store, plan, state.version, state, restored, null);
}
