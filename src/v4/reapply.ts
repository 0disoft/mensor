import { affected } from '../v2/dependencies.ts';
import { applyPatch, checkPatch, type Patch } from './edit.ts';
import type { Plan } from './graph.ts';
import type { RecordState } from './store.ts';

export type ReapplyDecision =
  'independent' | 'history-gap' | 'already-used' | 'overlap' | 'structure' | 'rule' | 'unavailable';

function footprint(plan: Plan, patch: Patch) {
  const fields = new Set<string>();
  const rules = new Set<string>();
  const rows = new Set<string>();
  for (const op of patch.changes) {
    const { change } = op;
    if (change.op !== 'set' && change.op !== 'unset') return;
    for (const path of Object.keys(op.rows)) rows.add(path);
    for (const name of [change.name, ...Object.keys(op.reads)]) {
      fields.add(name);
      for (const [rule, deps] of Object.entries(plan.action.rules ?? {})) {
        if (deps.some((dep) => affected(dep, { op: 'unset', name }, plan.fields))) rules.add(rule);
      }
    }
  }
  return { fields, rows, rules };
}

function intersects(a: Set<string>, b: Set<string>) {
  for (const key of a) if (b.has(key)) return true;
  return false;
}

// Inspect every intervening commit, including changes later reverted to their original value.
export function decide(plan: Plan, state: RecordState, patch: Patch): ReapplyDecision {
  const { snapshot: head, history, floor } = state;
  if (
    state.writer !== 'v4' ||
    patch.epoch !== head.epoch ||
    patch.documentId !== head.documentId ||
    patch.baseCommit >= head.commit ||
    head.commit >= Number.MAX_SAFE_INTEGER
  )
    return 'unavailable';
  if (
    !Number.isSafeInteger(floor) ||
    floor < 0 ||
    patch.baseCommit < floor ||
    history.length !== head.commit - floor
  )
    return 'history-gap';
  if (
    state.expired.includes(patch.batchId) ||
    history.some((h) => h.receipt.patch.batchId === patch.batchId || h.original?.batchId === patch.batchId) ||
    patch.changes.some((op) => state.used.includes(op.opId))
  )
    return 'already-used';
  if (plan.action.binding || Object.values(plan.action.rules ?? {}).some((deps) => !deps.length)) return 'rule';
  const local = footprint(plan, patch);
  if (!local) return 'structure';
  for (let index = patch.baseCommit - floor; index < history.length; index++) {
    const receipt = history[index]?.receipt;
    const prior = receipt?.patch;
    if (
      !receipt ||
      receipt.format !== 'typehtml-receipt/4' ||
      receipt.commit !== floor + index + 1 ||
      !prior ||
      prior.baseCommit !== receipt.commit - 1 ||
      prior.documentId !== head.documentId ||
      prior.epoch !== head.epoch
    )
      return 'history-gap';
    try {
      checkPatch(plan, prior);
    } catch {
      return 'history-gap';
    }
    const remote = footprint(plan, prior);
    if (!remote) return 'structure';
    if (intersects(local.fields, remote.fields) || intersects(local.rows, remote.rows)) return 'overlap';
    if (intersects(local.rules, remote.rules)) return 'rule';
  }
  // Preserve every original read and generation guard. Never regenerate them from the new head.
  try {
    applyPatch(plan, head, { ...patch, baseCommit: head.commit });
  } catch {
    return 'unavailable';
  }
  return 'independent';
}
