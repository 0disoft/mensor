import { actionSuffix, v3Protocol } from '../form/action-protocol.ts';
import * as client from '../v2/client.ts';
import * as enhance from '../v2/enhance.ts';
import type { Graph } from './graph.ts';
import { isV3 } from './protocol.ts';
export { MEDIA, snapshot, patchEnvelope, type Snapshot, type Patch } from './protocol.ts';
export { controlName, type Result } from '../v2/client.ts';
export { feedback, createSubmissionController } from '../v2/enhance.ts';
export { bindIssues, issueMessages } from '../v2/bindings.ts';
export * from './edit.ts';
export type Target = client.Target & { readonly protocol: typeof v3Protocol.transport };
export function browserTarget(graph: Graph, actionId: string): Target {
  const p = graph.plans[actionId];
  if (!p || !isV3(p)) throw new TypeError('unknown v3 action');
  return { ...client.browserTarget(graph.wire, actionId), protocol: p.protocol };
}
function checked(t: Target) {
  if (t.protocol !== v3Protocol.transport || !t.url.endsWith(actionSuffix(v3Protocol, t.actionId, t.digest)))
    throw new TypeError('expected v3 target');
  return t;
}
export async function readResult(response: Response, target: Target, origin: string) {
  return client.readResult(response, checked(target), origin);
}
type Options = Parameters<typeof client.submit>[2];
export async function submit(target: Target, body: FormData | URLSearchParams, options?: Options) {
  return client.submit(checked(target), body, options);
}
export async function submitDetailed(target: Target, body: FormData | URLSearchParams, options?: Options) {
  try {
    checked(target);
  } catch {
    return options?.signal?.aborted ? ({ kind: 'cancelled' } as const) : ({ kind: 'protocol-error' } as const);
  }
  return client.submitDetailed(target, body, options);
}
export type Enhancement = Omit<enhance.Enhancement, 'actions'> & { actions: readonly Target[] };
export function enhanceForm(form: HTMLFormElement, options: Enhancement) {
  return enhance.enhanceForm(form, { ...options, actions: options.actions.map(checked) });
}
export {
  captureDraft,
  renameDraft,
  reconcileVersions,
  resumeDraft,
  type Draft,
  type DraftChoices,
  type DraftSource,
} from './drafts.ts';
