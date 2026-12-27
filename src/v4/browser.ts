import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import { v4Protocol, actionSuffix } from '../form/action-protocol.ts';
import * as client from '../v2/client.ts';
import { enhanceForm as enhance, type Enhancement } from '../v2/enhance.ts';
import { freeze, keys } from '../v2/graph.ts';
import { source, type Graph, type Plan } from './graph.ts';
import { checkPatch, type Patch } from './edit.ts';
import type { Receipt } from './store.ts';

export * from './edit.ts';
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
export async function submitEdit(
  plan: Plan,
  patch: Patch,
  csrf: string,
  mode: 'lookup' | 'commit',
  options: Options = {},
): Promise<Outcome> {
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
  const request = new Request(url, {
    method: 'POST',
    body: editBody(plan, patch, csrf, mode),
    signal: options.signal,
    headers: { Accept: MEDIA },
    redirect: 'error',
  });
  request.signal.throwIfAborted();
  const response = await (options.send ?? fetch)(request);
  request.signal.throwIfAborted();
  if (response.status === 422) {
    const result = await client.readResult(response, target, origin);
    if (result.status === 'invalid') return result;
  }
  if (response.headers.get('content-type')?.split(';')[0] !== MEDIA) {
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
    return { status, floor, receipt: freeze({ format: 'typehtml-receipt/4', commit: receipt.commit, patch }) };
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
