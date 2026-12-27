import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import { v4Protocol, actionSuffix } from '../form/action-protocol.ts';
import * as client from '../v2/client.ts';
import { enhanceForm as enhance, type Enhancement } from '../v2/enhance.ts';
import { freeze, keys } from '../v2/graph.ts';
import type { ReapplyDecision } from './reapply.ts';
export type { ReapplyDecision } from './reapply.ts';
import { copy, source, type Graph, type Plan } from './graph.ts';
import { SubmissionTransportError } from '../form/submission-failure.ts';
import { checkSnapshot, type Snapshot, type createEditSession, checkPatch, type Patch } from './edit.ts';
import type { UndoReference } from './undo.ts';
import type { Receipt } from './store.ts';

export {
  type Document,
  type Snapshot,
  type Intent,
  type Change,
  type Patch,
  type Draft,
  sourceOf,
  rowAddress,
  rowPaths,
  checkSnapshot,
  snapshot,
  patchEnvelope,
  checkPatch,
  applyPatch,
  checkDraft,
  captureDraft,
  createEditSession,
} from './edit.ts';
export { captureEditQueue, type QueueDraft, type QueuePolicy } from './queue.ts';
import { queueClient } from './queue-client.ts';
export const openEditQueue = queueClient({ lookupEdit, submitEdit, reapplyEdit });
export * from './conflicts.ts';
export { controlName, type Result } from '../v2/client.ts';
export { feedback, createSubmissionController } from '../v2/enhance.ts';
export { bindIssues, issueMessages } from '../v2/bindings.ts';
export const MEDIA = v4Protocol.media;
export const RESULT = v4Protocol.result;
export type Target = client.Target & { readonly protocol: typeof v4Protocol.transport };
export function browserTarget(graph: Graph, id: string): Target {
  source(graph);
  const plan = graph.plans[id];
  if (!plan) throw new TypeError('unknown v4 action');
  return {
    formId: plan.formId,
    actionId: id,
    protocol: plan.protocol,
    digest: plan.digest,
    url: plan.url,
    multipart: !!plan.multipart,
  };
}
function checked(t: Target) {
  if (t.protocol !== v4Protocol.transport || !t.url.endsWith(actionSuffix(v4Protocol, t.actionId, t.digest)))
    throw new TypeError('expected v4 target');
  return t;
}
type Options = Parameters<typeof client.submit>[2];
export function readResult(response: Response, target: Target, origin: string) {
  return client.readResult(response, checked(target), origin);
}
export function submit(target: Target, body: FormData | URLSearchParams, options?: Options) {
  return client.submit(checked(target), body, options);
}
export async function submitDetailed(target: Target, body: FormData | URLSearchParams, options?: Options) {
  try {
    checked(target);
  } catch {
    return { kind: options?.signal?.aborted ? 'cancelled' : 'protocol-error' } as const;
  }
  return client.submitDetailed(target, body, options);
}
export function enhanceForm(
  form: HTMLFormElement,
  options: Omit<Enhancement, 'actions'> & { actions: readonly Target[] },
) {
  return enhance(form, { ...options, actions: options.actions.map(checked) });
}
export function editBody(plan: Plan, patch: Patch, csrf: string, mode: 'lookup' | 'commit') {
  checkPatch(plan, patch);
  if (mode !== 'lookup' && mode !== 'commit') throw new TypeError('expected lookup or commit');
  return new URLSearchParams({
    _bc_csrf: csrf,
    _bc_patch: canonicalJson(patch),
    _bc_request: patch.batchId,
    ...(mode === 'lookup' && { _bc_lookup: '1' }),
  });
}
export type Outcome =
  | { status: 'confirmed'; receipt: Receipt; floor: number }
  | { status: 'conflict' | 'unknown' | 'expired'; floor: number; resync: boolean }
  | Extract<client.Result, { status: 'invalid' }>;
export type RecoveryOutcome = Outcome & { readonly current?: Readonly<{ commit: number; snapshot?: Snapshot }> };
export async function submitEdit(
  plan: Plan,
  patch: Patch,
  csrf: string,
  mode: 'lookup' | 'commit',
  options: Options = {},
): Promise<Outcome> {
  return exchange(plan, patch, csrf, mode, options, false);
}
export async function lookupEdit(
  plan: Plan,
  patch: Patch,
  csrf: string,
  options: Options = {},
): Promise<RecoveryOutcome> {
  return exchange(plan, patch, csrf, 'lookup', options, true);
}
export type UndoPreview = Readonly<{ status: 'preview'; commit: number; opId: string; patch: Patch }>;
export async function previewUndo(
  plan: Plan,
  receipt: Receipt,
  opId: string,
  csrf: string,
  options: Options = {},
): Promise<UndoPreview | Exclude<Outcome, { status: 'confirmed' }>> {
  if (
    receipt.format !== 'typehtml-receipt/4' ||
    receipt.commit !== receipt.patch.baseCommit + 1 ||
    !receipt.patch.changes.some((op) => op.opId === opId)
  )
    throw new TypeError('invalid undo source');
  const ref = { commit: receipt.commit, opId };
  const result = await exchange(plan, receipt.patch, csrf, 'lookup', options, false, undefined, ref);
  if (result.status !== 'confirmed') return result;
  if (!result.proposal) throw new TypeError('missing undo preview');
  return freeze({ status: 'preview', ...ref, patch: result.proposal });
}
export async function commitUndo(
  plan: Plan,
  preview: UndoPreview,
  csrf: string,
  options: Options = {},
): Promise<Outcome> {
  if (preview.status !== 'preview') throw new TypeError('undo preview required');
  return exchange(plan, preview.patch, csrf, 'commit', options, false, undefined, {
    commit: preview.commit,
    opId: preview.opId,
  });
}
async function exchange(
  plan: Plan,
  patch: Patch,
  csrf: string,
  mode: 'lookup' | 'commit',
  options: NonNullable<Options>,
  recover: boolean,
  original?: Patch,
  undo?: UndoReference,
): Promise<RecoveryOutcome & { proposal?: Patch }> {
  const origin = options.origin ?? globalThis.location.origin;
  const target = checked({
    formId: plan.formId,
    actionId: plan.id,
    digest: plan.digest,
    url: plan.url,
    multipart: false,
    protocol: plan.protocol,
  });
  const url = new URL(plan.url, origin);
  if (url.origin !== origin || url.pathname !== plan.url) throw new TypeError('invalid edit URL');
  const body = editBody(plan, patch, csrf, mode);
  if (undo) body.set('_bc_undo', undo.commit + ':' + undo.opId);
  if (original) body.set('_bc_reapply', original.baseCommit + ':' + original.batchId);
  const request = new Request(url, {
    method: 'POST',
    body,
    signal: options.signal,
    headers: { Accept: MEDIA, ...(recover && { 'TypeHTML-Recovery': 'current' }) },
    redirect: 'error',
  });
  request.signal.throwIfAborted();
  const response = await (options.send ?? fetch)(request);
  if (request.signal.aborted) {
    void response.body?.cancel(request.signal.reason).catch(() => {});
    request.signal.throwIfAborted();
  }
  if (response.status === 422) {
    const result = await client.readResult(response, target, origin, request.signal);
    request.signal.throwIfAborted();
    if (result.status === 'invalid') return result;
  }
  if (response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== MEDIA) {
    void response.body?.cancel().catch(() => {});
    throw new TypeError('unexpected edit response ' + response.status);
  }
  const value = decodeStrictJson(await client.bounded(response, request.signal), { integerOnly: true });
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.format !== RESULT ||
    value.formId !== patch.formId ||
    value.actionId !== patch.actionId ||
    value.contractDigest !== patch.contractDigest ||
    value.documentId !== patch.documentId ||
    value.epoch !== patch.epoch ||
    value.batchId !== patch.batchId ||
    typeof value.floor !== 'number' ||
    !Number.isSafeInteger(value.floor) ||
    value.floor < 0 ||
    value.resync !== (value.status === 'expired')
  )
    throw new TypeError('edit response mismatch');
  keys(value, [
    'format',
    'formId',
    'actionId',
    'contractDigest',
    'documentId',
    'epoch',
    'batchId',
    'status',
    'floor',
    'resync',
    'receipt',
    ...(undo && mode === 'lookup' && value.status === 'confirmed' ? ['proposal'] : []),
    ...(recover && value.status === 'confirmed' ? ['current'] : []),
  ]);
  const { status, floor, receipt } = value;
  if (
    status === 'confirmed' &&
    response.status === 200 &&
    receipt &&
    typeof receipt === 'object' &&
    !Array.isArray(receipt) &&
    receipt.format === 'typehtml-receipt/4' &&
    receipt.commit === patch.baseCommit + 1 &&
    receipt.commit > floor &&
    canonicalJson(receipt.patch) === canonicalJson(patch)
  ) {
    const confirmed: Outcome = {
      status,
      floor,
      receipt: freeze({ format: 'typehtml-receipt/4', commit: receipt.commit, patch }),
    };
    if (undo && mode === 'lookup') {
      const proposal = value.proposal as unknown as Patch;
      checkPatch(plan, proposal);
      if (
        proposal.documentId !== patch.documentId ||
        proposal.epoch !== patch.epoch ||
        proposal.baseCommit < undo.commit ||
        proposal.batchId === patch.batchId
      )
        throw new TypeError('undo preview mismatch');
      return { ...confirmed, proposal: freeze(proposal) };
    }
    const head = value.current;
    if (head === undefined) return confirmed;
    keys(head, ['commit', 'snapshot']);
    if (
      !head ||
      typeof head !== 'object' ||
      Array.isArray(head) ||
      typeof head.commit !== 'number' ||
      !Number.isSafeInteger(head.commit) ||
      head.commit < receipt.commit
    )
      throw new TypeError('invalid current commit');
    const snapshot = head.snapshot as unknown as Snapshot | undefined;
    if (snapshot !== undefined) {
      checkSnapshot(plan, snapshot);
      if (
        snapshot.documentId !== patch.documentId ||
        snapshot.epoch !== patch.epoch ||
        snapshot.commit !== head.commit
      )
        throw new TypeError('current snapshot mismatch');
    }
    return { ...confirmed, current: freeze({ commit: head.commit, ...(snapshot && { snapshot }) }) };
  }
  if (
    receipt === undefined &&
    ((status === 'expired' && response.status === 410) ||
      (status === 'unknown' && mode === 'lookup' && response.status === 200) ||
      (status === 'conflict' && response.status === 409))
  )
    return { status, floor, resync: status === 'expired' };
  throw new TypeError('unverified edit result');
}

export type ReapplyOptions = NonNullable<Options> &
  ({ mode?: 'observe' } | { mode: 'auto'; onPrepared: (patch: Patch) => void | Promise<void> });
export type ReapplyResult = Readonly<{
  decision: ReapplyDecision;
  outcome: Outcome;
  replacement?: Patch;
}>;

/** Look up first. A stale commit and a complete server-side proof are both required to write. */
export async function reapplyEdit(
  plan: Plan,
  original: Patch,
  csrf: string,
  options: ReapplyOptions = {},
): Promise<ReapplyResult> {
  const patch = copy(original);
  const { origin = globalThis.location.origin, signal, send = fetch } = options;
  let proof: string | null = null;
  const outcome = await submitEdit(plan, patch, csrf, 'lookup', {
    origin,
    signal,
    send: async (request) => {
      request.headers.set('TypeHTML-Reapply', 'inspect');
      const response = await send(request);
      proof = response.headers.get('TypeHTML-Reapply');
      return response;
    },
  });
  signal?.throwIfAborted();
  if (outcome.status !== 'unknown' || !proof || patch.baseCommit < outcome.floor)
    return { decision: outcome.status === 'confirmed' ? 'already-used' : 'unavailable', outcome };
  const match = /^(observe|auto):([1-9][0-9]*)$/.exec(proof);
  if (!match) {
    switch (proof) {
      case 'history-gap':
      case 'already-used':
      case 'overlap':
      case 'structure':
      case 'rule':
        return { decision: proof, outcome };
      default:
        return { decision: 'unavailable', outcome };
    }
  }
  const baseCommit = Number(match[2]);
  if (!Number.isSafeInteger(baseCommit) || baseCommit <= patch.baseCommit || baseCommit >= Number.MAX_SAFE_INTEGER)
    throw new TypeError('invalid reapplication head');
  if (options.mode !== 'auto' || match[1] !== 'auto') return { decision: 'independent', outcome };
  const replacement = copy({ ...patch, baseCommit, batchId: crypto.randomUUID() });
  await options.onPrepared(replacement);
  signal?.throwIfAborted();
  const saved = await exchange(plan, replacement, csrf, 'commit', { origin, signal, send }, false, patch);
  return { decision: 'independent', replacement, outcome: saved };
}

const attempted = new WeakSet<Patch>();
export async function savePending(
  session: ReturnType<typeof createEditSession>,
  csrf: string,
  options: NonNullable<Options> & { recovery?: 'manual' | 'observe' | 'auto' } = {},
): Promise<RecoveryOutcome> {
  const { pending, plan } = session;
  if (!pending) throw new Error('prepare an edit first');
  const { recovery = 'manual', send = fetch, signal, origin = globalThis.location.origin } = options;
  if (!['manual', 'observe', 'auto'].includes(recovery)) throw new TypeError('invalid recovery mode');
  let lost = false;
  let result: RecoveryOutcome;
  try {
    result = await submitEdit(plan, pending, csrf, 'commit', {
      origin,
      signal,
      send: async (request) => {
        if (attempted.has(pending)) throw new Error('already sent, use lookupEdit');
        attempted.add(pending);
        try {
          return await send(request);
        } catch (error) {
          lost = true;
          throw error;
        }
      },
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (recovery === 'manual' || (!lost && !(error instanceof SubmissionTransportError))) throw error;
    result = await lookupEdit(plan, pending, csrf, { origin, signal, send });
    if (recovery === 'observe') return result;
  }
  signal?.throwIfAborted();
  if (result.status === 'confirmed' && session.pending === pending) session.commit(result.receipt);
  return result;
}
