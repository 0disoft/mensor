import { protocolFor, v3Protocol } from '../form/action-protocol.ts';
import type { Plan as WirePlan } from '../v2/graph.ts';
import type { Plan } from './graph.ts';
import type { Change, Snapshot as Entries } from '../v2/patch.ts';
import { WireError } from '../runtime/wire.ts';
import { freeze } from '../v2/graph.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';

export { v3Media as MEDIA, v3Result as RESULT } from '../form/action-protocol.ts';
export function isV3(plan: WirePlan): plan is Plan {
  return protocolFor(plan) === v3Protocol;
}
function source(plan: Plan, revision: string) {
  if (!isV3(plan) || typeof revision !== 'string' || !revision) throw new TypeError('v3 plan and revision required');
  return { formId: plan.formId, actionId: plan.id, contractDigest: plan.digest, revision };
}
export type Snapshot = Readonly<
  ReturnType<typeof source> & {
    format: 'typehtml-snapshot/3';
    entries: Entries['entries'];
    validatedVersion?: string;
  }
>;
export function snapshot(plan: Plan, revision: string, entries: Entries['entries']): Snapshot {
  const owned = Object.freeze(Array.from(entries, ({ key, value }) => Object.freeze({ key, value })));
  return sessionSnapshot(plan, revision, owned);
}

// Internal projection of a session's frozen array and frozen entries.
export function sessionSnapshot(plan: Plan, revision: string, entries: Entries['entries']): Snapshot {
  return Object.freeze({ format: 'typehtml-snapshot/3', ...source(plan, revision), entries });
}
export function checkSnapshot(plan: Plan, s: Snapshot) {
  if (
    s?.format !== 'typehtml-snapshot/3' ||
    s.formId !== plan.formId ||
    s.actionId !== plan.id ||
    s.contractDigest !== plan.digest ||
    !Array.isArray(s.entries) ||
    !s.revision ||
    typeof s.revision !== 'string'
  )
    throw new TypeError('snapshot source mismatch');
}
export function patchEnvelope(plan: Plan, revision: string, changes: readonly Change[]) {
  return { format: 'typehtml-patch/3', ...source(plan, revision), changes } as const;
}
export type Patch = ReturnType<typeof patchEnvelope>;
export function checkPatch(plan: Plan, revision: string, patch: Patch) {
  if (
    patch?.format !== 'typehtml-patch/3' ||
    patch.formId !== plan.formId ||
    patch.actionId !== plan.id ||
    patch.contractDigest !== plan.digest ||
    patch.revision !== revision ||
    !Array.isArray(patch.changes) ||
    Object.keys(patch).some(
      (k) => !['format', 'formId', 'actionId', 'contractDigest', 'revision', 'changes'].includes(k),
    )
  )
    throw new WireError(400, 'INVALID_PATCH');
}
export function parseEnvelope(plan: Plan, revision: string, text: string) {
  try {
    const patch = decodeStrictJson(text, { integerOnly: true }) as unknown as Patch;
    checkPatch(plan, revision, patch);
    return freeze(patch.changes);
  } catch {
    throw new WireError(400, 'INVALID_PATCH');
  }
}
