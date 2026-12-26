import type { Plan } from './graph.ts';
import { snapshot, sessionSnapshot, checkSnapshot, checkPatch, patchEnvelope, type Snapshot, type Patch } from './protocol.ts';
import * as delta from '../v2/snapshots.ts';
import { applyPatch as apply } from '../v2/patch.ts';
import { createEditSession as open } from '../v2/session.ts';

export function applyPatch(plan: Plan, base: Snapshot, patch: Patch) {
  checkSnapshot(plan, base);
  checkPatch(plan, base.revision, patch);
  return snapshot(plan, base.revision, apply(plan, base, patch.revision, patch.changes));
}
function prepared(plan: Plan, result: ReturnType<typeof delta.inspectPatch>) {
  return result.kind === 'patch' ? { ...result, patch: patchEnvelope(plan, result.revision, result.changes) } : result;
}
export function inspectPatch(plan: Plan, base: Snapshot, draft: Snapshot, tokens?: delta.PatchTokens) {
  checkSnapshot(plan, base);
  checkSnapshot(plan, draft);
  return prepared(plan, delta.inspectPatch(plan, base, draft, tokens));
}
export function reconcileDetailed(
  plan: Plan,
  base: Snapshot,
  local: Snapshot,
  remote: Snapshot,
  choices?: Parameters<typeof delta.reconcileDetailed>[4],
  options?: Parameters<typeof delta.reconcileDetailed>[5],
) {
  for (const s of [base, local, remote]) checkSnapshot(plan, s);
  const r = delta.reconcileInspected(plan, base, local, remote, choices, options);
  if (r.kind !== 'resolved' && r.kind !== 'conflict') return r;
  const preview = snapshot(plan, r.preview.revision, r.preview.entries);
  if (r.kind === 'conflict') return { ...r, preview };
  return { ...r, preview, patch: prepared(plan, r.patch) };
}
export function createEditSession(plan: Plan, initial: Snapshot, options?: { historyLimit?: number }) {
  checkSnapshot(plan, initial);
  const session = open(plan, initial, options);
  function project(state: ReturnType<typeof session.getSnapshot>) {
    return Object.freeze({ ...state, draft: sessionSnapshot(plan, state.draft.revision, state.draft.entries) });
  }
  let prior = session.getSnapshot(),
    cached = project(prior);
  return {
    ...session,
    get dirty() {
      return session.dirty;
    },
    get conflicts() {
      return session.conflicts;
    },
    getSnapshot() {
      const next = session.getSnapshot();
      if (next !== prior) {
        prior = next;
        cached = project(next);
      }
      return cached;
    },
    commit(saved: Snapshot) {
      checkSnapshot(plan, saved);
      session.commit(saved);
    },
    rebase(latest: Snapshot) {
      checkSnapshot(plan, latest);
      session.rebase(latest);
    },
    prepare(tokens?: delta.PatchTokens) {
      return prepared(plan, session.prepare(tokens));
    },
  };
}
export type EditSession = ReturnType<typeof createEditSession>;
export type EditState = ReturnType<EditSession['getSnapshot']>;
