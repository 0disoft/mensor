import { canonicalJson } from '../contract/canonical-json.ts';
import { FormHttpError } from '../form/boundary.ts';
import { freeze, hash } from '../v2/graph.ts';
import { compileRules } from '../v2/rules.ts';
import { validateRequest } from '../v2/validation.ts';
import { captureDraft, describe } from './draft-source.ts';
import { fieldIndex, type Graph } from './graph.ts';
import { previewRename, type FieldRename } from './rename.ts';
import { snapshot } from './protocol.ts';
import { createRouter, routerFor, type Hooks } from './runtime.ts';

export async function reviewForward(source: Graph, current: Graph, action: string) {
  if (
    source.format !== 'typehtml-compiled-form/2' ||
    current.format !== source.format ||
    source.definition.id !== current.definition.id
  )
    throw new TypeError('expected two v3 versions of the same form');
  const old = source.plans[action],
    next = current.plans[action];
  if (!old || !next || old.url === next.url) throw new TypeError('expected distinct v3 routes for one action');
  if (old.multipart || next.multipart) throw new TypeError('file forwarding is unsupported');
  if (
    old.executionVersion !== next.executionVersion ||
    canonicalJson(old.action.output) !== canonicalJson(next.action.output)
  )
    throw new TypeError('execution or output changed');
  if (
    !!old.action.patch !== !!next.action.patch ||
    !!old.action.requestKey !== !!next.action.requestKey ||
    canonicalJson(old.action.from ?? null) !== canonicalJson(next.action.from ?? null) ||
    canonicalJson(old.limits) !== canonicalJson(next.limits)
  )
    throw new TypeError('submission policy changed');
  const before = describe(source, old),
    after = describe(current, next);
  const from = fieldIndex(source),
    to = fieldIndex(current);
  const changes: FieldRename[] = [];
  for (const [id, field] of before) {
    const target = after.get(id);
    if (!target || field.owner !== target.owner || field.codec !== target.codec || field.key !== target.key)
      throw new TypeError('irreversible ID or row key: ' + id);
    const prior = from.get(id)!.name,
      name = to.get(id)!.name;
    if (prior !== name) changes.push({ id, from: prior, to: name });
  }
  const added = [...after.keys()].filter((id) => !before.has(id));
  for (const id of added) {
    const node = next.fields[id];
    // A new control cannot be targeted by an old tab. Only absent optional scalars are safe.
    if (
      !node ||
      (node.type !== 'integer' && node.type !== 'string') ||
      node.required ||
      next.action.binding ||
      next.action.rules ||
      next.action.patch ||
      source.definition.retired.includes(id)
    )
      throw new TypeError('no original error address: ' + id);
  }
  const history = changes.length ? (await previewRename(source, changes)).history : null;
  const data = {
    format: 'typehtml-forward/1',
    formId: source.definition.id,
    action,
    source: source.digest,
    current: current.digest,
    url: old.url,
    target: next.url,
    ids: [...before.keys()],
    added,
    history,
  } as const;
  return freeze({ ...data, digest: await hash(data) });
}

export type ForwardApproval = Awaited<ReturnType<typeof reviewForward>>;
export interface ForwardRoute<P extends object> extends Pick<Hooks<P>, 'rules' | 'validators' | 'invalid'> {
  source: Graph;
  approval: ForwardApproval;
  enabled?: () => boolean;
  fallback?: (request: Request) => Promise<Response>;
}

export async function createTransitionRouter<P extends object>(
  current: Graph,
  hooks: Hooks<P>,
  routes: readonly ForwardRoute<P>[],
) {
  const direct = createRouter(current, hooks);
  const seen = new Set(Object.values(current.plans).map((plan) => plan.url));
  const handlers = new Map<string, typeof direct>();
  for (const { source, approval, rules, validators, invalid, enabled, fallback } of routes) {
    const verified = await reviewForward(source, current, approval.action);
    if (canonicalJson(verified) !== canonicalJson(approval)) throw new TypeError('unapproved transition');
    if (seen.has(verified.url)) throw new TypeError('ambiguous source URL');
    seen.add(verified.url);
    const plan = source.plans[verified.action]!;
    const validator = plan.action.binding ? validators?.[plan.action.binding] : undefined;
    if (plan.action.binding && !validator) throw new TypeError('missing source validator');
    const evaluate = compileRules(plan, rules);
    const forward = routerFor(current, hooks, {
      plan,
      validate: async (entries, request) =>
        (await validateRequest(plan, entries, undefined, request, validator, evaluate)).issues,
      invalid: invalid && ((issues) => invalid(issues, plan)),
      checkSnapshot(data) {
        try {
          captureDraft(source, snapshot(plan, data.revision, data.entries));
        } catch {
          throw new FormHttpError(409, 'REVISION_CONFLICT');
        }
      },
    });
    handlers.set(verified.url, async (request) => {
      if (enabled && enabled() !== true) return fallback ? fallback(request) : new Response(null, { status: 404 });
      const response = await forward(request);
      const headers = new Headers(response.headers);
      headers.set('TypeHTML-Forward', verified.digest);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    });
  }
  return (request: Request) => (handlers.get(new URL(request.url).pathname) ?? direct)(request);
}
