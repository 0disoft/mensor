import { applyPatch, replaceScalar, type Change, type Snapshot } from './patch.ts';
import { inspectPatch, reconcileDetailed, type ConflictDetail, type PatchTokens } from './snapshots.ts';
import type { Plan } from './graph.ts';
import type { Side } from './merge.ts';

function copy(s: Snapshot): Snapshot {
  if (!s.revision) throw new TypeError('revision required');
  return Object.freeze({
    revision: s.revision,
    entries: Object.freeze(Array.from(s.entries, ({ key, value }) => Object.freeze({ key, value }))),
  });
}
export function createEditSession(plan: Plan, initial: Snapshot, options: { historyLimit?: number } = {}) {
  if (!plan.action.patch || plan.multipart) throw new TypeError('text patch plan required');
  const limit = options.historyLimit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('invalid history limit');
  let base = copy(initial),
    draft = base,
    pending: Snapshot | undefined;
  const past: Snapshot[] = [],
    future: Snapshot[] = [];
  let conflicts: readonly ConflictDetail[] = [];
  let conflict: { ancestor: Snapshot; local: Snapshot; remote: Snapshot; choices: Record<string, Side> } | undefined;
  const listeners = new Set<() => void>();
  function isDirty() {
    if (conflict) return true;
    if (draft === base) return false;
    if (draft.entries.length !== base.entries.length) return true;
    for (let i = 0; i < draft.entries.length; i++) {
      const entry = draft.entries[i]!;
      const original = base.entries[i]!;
      if (entry === original) continue;
      // Reconciliation emits schema order. Only row and repeated-value order carry meaning.
      if (entry.key !== original.key) return inspectPatch(plan, base, draft).kind !== 'unchanged';
      if (entry.value !== original.value) return true;
    }
    return false;
  }
  function snapshot() {
    const dirty = isDirty();
    return Object.freeze({
      draft,
      dirty,
      conflicts,
      canUndo: !!past.length && !conflict,
      canRedo: !!future.length && !conflict,
      status: conflict
        ? ('conflicted' as const)
        : pending
          ? ('submitting' as const)
          : dirty
            ? ('dirty' as const)
            : ('clean' as const),
    });
  }
  let state = snapshot();
  function publish() {
    state = snapshot();
    for (const listener of listeners) listener();
  }
  function editable() {
    if (conflict) throw new Error('resolve conflicts first');
  }
  function change(...changes: Change[]) {
    editable();
    const replacement = changes.length === 1 ? replaceScalar(plan, draft, changes[0]!) : undefined;
    const entries = replacement ?? Object.freeze(
      applyPatch(plan, draft, draft.revision, changes).map(e => Object.freeze(e)),
    );
    const next = Object.freeze({ revision: draft.revision, entries });
    past.push(draft);
    if (past.length > limit) past.shift();
    future.length = 0;
    draft = next;
    publish();
  }
  function step(from: Snapshot[], to: Snapshot[]) {
    editable();
    const next = from.pop();
    if (!next) return false;
    to.push(draft);
    draft = next;
    publish();
    return true;
  }
  function prepare(tokens?: PatchTokens) {
    editable();
    if (pending) throw new Error('already submitting');
    const result = inspectPatch(plan, base, draft, tokens);
    if (result.kind === 'patch') {
      pending = draft;
      publish();
    }
    return result;
  }
  function update(ancestor: Snapshot, local: Snapshot, remote: Snapshot, choices: Record<string, Side>) {
    const result = reconcileDetailed(plan, ancestor, local, remote, choices);
    if (result.kind !== 'resolved' && result.kind !== 'conflict') throw new Error(result.kind);
    draft = copy(result.preview);
    pending = undefined;
    past.length = future.length = 0;
    if (result.kind === 'conflict') {
      conflict = { ancestor, local, remote, choices };
      conflicts = Object.freeze(result.details);
    } else {
      base = remote;
      conflict = undefined;
      conflicts = [];
    }
    publish();
  }
  return {
    get dirty() {
      return state.dirty;
    },
    get conflicts() {
      return conflicts;
    },
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    change,
    set: (name: string, value: string | readonly string[]) =>
      change({ op: 'set', name, values: typeof value === 'string' ? [value] : value }),
    unset: (name: string) => change({ op: 'unset', name }),
    insert: (name: string, row: string, values: Record<string, readonly string[]>, before?: string) =>
      change({ op: 'insert', name, row, values, before }),
    remove: (name: string, row: string) => change({ op: 'remove', name, row }),
    move: (name: string, row: string, before?: string) => change({ op: 'move', name, row, before }),
    undo: () => step(past, future),
    redo: () => step(future, past),
    prepare,
    reject() {
      if (pending) {
        pending = undefined;
        publish();
      }
    },
    commit(saved: Snapshot) {
      if (!pending) throw new Error('no pending submission');
      update(pending, draft, copy(saved), {});
    },
    rebase(latest: Snapshot) {
      editable();
      update(base, draft, copy(latest), {});
    },
    resolve(key: string, side: Side) {
      if (!conflict || !conflicts.some((c) => c.key === key)) throw new Error('unknown conflict');
      update(conflict.ancestor, conflict.local, conflict.remote, { ...conflict.choices, [key]: side });
    },
  };
}
export type EditSession = ReturnType<typeof createEditSession>;
export type EditState = ReturnType<EditSession['getSnapshot']>;
