import { checkPatch } from './edit.ts';
import type { Plan } from './graph.ts';
import type { RecordState } from './store.ts';

export function hasHistoryRange({ floor, snapshot, history }: RecordState, from: number) {
  return (
    Number.isSafeInteger(floor) &&
    floor >= 0 &&
    from >= floor &&
    from <= snapshot.commit &&
    history.length === snapshot.commit - floor
  );
}

export function readHistoryPatch(plan: Plan, state: RecordState, index: number) {
  const receipt = state.history[index]?.receipt;
  const patch = receipt?.patch;
  const baseCommit = state.floor + index;
  if (
    !receipt ||
    receipt.format !== 'typehtml-receipt/4' ||
    receipt.commit !== baseCommit + 1 ||
    !patch ||
    patch.baseCommit !== baseCommit ||
    patch.documentId !== state.snapshot.documentId ||
    patch.epoch !== state.snapshot.epoch
  )
    return;
  try {
    checkPatch(plan, patch);
  } catch {
    return;
  }
  return patch;
}
