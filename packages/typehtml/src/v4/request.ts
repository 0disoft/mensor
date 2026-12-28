import { FormHttpError, type BoundaryCsrf } from '../form/boundary.ts';
import { assertFetchCsrfToken } from '../runtime/fetch-crypto.ts';
import { readUrlEncodedEntries, WireError } from '../runtime/wire.ts';
import { explicitMediaQuality } from '../runtime/negotiation.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import { v4Protocol } from '../form/action-protocol.ts';
import { freeze } from '../v2/graph.ts';
import { checkPatch, type Patch } from './edit.ts';
import type { Plan } from './graph.ts';
import type { UndoReference } from './undo.ts';

export function invalidPatch(): never {
  throw new WireError(400, 'INVALID_PATCH');
}

export function rejectsProtocol(request: Request) {
  const accept = request.headers.get('accept');
  return (
    !!accept &&
    /application\/vnd\.typehtml\.submission-/i.test(accept) &&
    explicitMediaQuality(accept, v4Protocol.media) <= 0 &&
    !/text\/html/i.test(accept)
  );
}

export async function readEditRequest<P extends object>(
  plan: Plan,
  request: Request,
  principal: Readonly<P>,
  hooks: BoundaryCsrf<P>,
  allowReapply: boolean,
) {
  const names = [
    '_bc_csrf',
    '_bc_patch',
    '_bc_request',
    '_bc_lookup',
    '_bc_undo',
    ...(allowReapply ? ['_bc_reapply'] : []),
  ];
  const fields = await readUrlEncodedEntries(request, plan.limits, {}, { names });
  if (fields.some((f) => !names.includes(f.key))) invalidPatch();
  const value = (name: string) => fields.find((f) => f.key === name)?.value;
  const token = value('_bc_csrf');
  const expected = await hooks.csrfToken({ request, principal });
  if (!expected || !token) throw new FormHttpError(403, 'CSRF');
  if (hooks.verifyCsrf) {
    if ((await hooks.verifyCsrf({ request, principal, token })) !== true)
      throw new FormHttpError(403, 'CSRF');
  } else await assertFetchCsrfToken(token, expected);
  const lookup = value('_bc_lookup');
  if (lookup !== undefined && lookup !== '1') invalidPatch();
  const reference = value('_bc_reapply');
  const undo = value('_bc_undo');
  let ref: UndoReference | undefined;
  if (undo !== undefined) {
    const match = /^([1-9][0-9]*):([A-Za-z0-9_][A-Za-z0-9_.:-]{0,119})$/.exec(undo);
    if (reference !== undefined || !match || !Number.isSafeInteger(Number(match[1]))) return invalidPatch();
    ref = freeze({ commit: Number(match[1]), opId: match[2]! });
  }
  let original: { batchId: string; baseCommit: number } | undefined;
  let patch: Patch;
  try {
    patch = freeze(decodeStrictJson(value('_bc_patch') ?? '', { integerOnly: true }) as unknown as Patch);
    checkPatch(plan, patch);
    if (patch.batchId !== value('_bc_request')) invalidPatch();
    if (reference !== undefined) {
      const match = /^(0|[1-9][0-9]*):([A-Za-z0-9_][A-Za-z0-9_.:-]{0,127})$/.exec(reference);
      if (lookup || !match || match[2] === patch.batchId) return invalidPatch();
      original = { batchId: match[2]!, baseCommit: Number(match[1]) };
      checkPatch(plan, { ...patch, ...original });
    }
  } catch {
    return invalidPatch();
  }
  return { patch, lookup, original, ref, token };
}
