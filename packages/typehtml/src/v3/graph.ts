import { actionSuffix, v3Protocol } from '../form/action-protocol.ts';
import * as wire from '../v2/graph.ts';
import { fieldPath } from '../form/fields.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import { directionalImpact } from '../v2/impact.ts';

export type Fields = Readonly<Record<string, Node>>;
export type Node = { readonly name: string } & (
  | Exclude<wire.Node, wire.Collection>
  | (Omit<wire.Collection, 'fields'> & { readonly fields: Fields })
);
export type Action = Omit<wire.Action, 'fields'> & {
  readonly fields?: Fields;
  readonly executionVersion: string;
  readonly validationVersion?: string;
};
export interface Definition {
  readonly format: 'typehtml-form/4';
  readonly id: string;
  readonly fields: Fields;
  readonly actions: Readonly<Record<string, Action>>;
  readonly retired: readonly string[];
}
type Project<F extends Fields, A> = A extends { fields: infer T extends Fields }
  ? T
  : A extends { input: readonly (infer K)[] }
    ? Pick<F, Extract<K, keyof F>>
    : F;
export type Selected<D extends Definition, K extends keyof D['actions']> = Project<D['fields'], D['actions'][K]>;
export type Input<F extends Fields> = {
  readonly [K in keyof F as F[K]['name']]: F[K] extends { fields: infer T extends Fields }
    ? readonly Input<T>[]
    : F[K] extends wire.Node
      ? wire.Input<{ item: F[K] }>['item']
      : never;
};
export type ActionInput<D extends Definition, K extends keyof D['actions']> = D['actions'][K] extends {
  binding: string;
}
  ? unknown
  : Input<Selected<D, K>>;
export interface Plan extends wire.Plan {
  readonly protocol: typeof v3Protocol.transport;
  readonly formId: string;
  readonly schema: Fields;
  readonly validationDigest: string;
  readonly validationVersion?: string;
  readonly executionVersion: string;
}
export interface Graph<D extends Definition = Definition> {
  readonly format: 'typehtml-compiled-form/2';
  readonly definition: D;
  readonly digest: string;
  readonly plans: Readonly<Record<string, Plan>>;
  readonly wire: wire.Graph;
  readonly owners: Readonly<Record<string, string>>;
}
function version(v: unknown, action: string, key: string) {
  if (typeof v !== 'string' || !v.trim()) throw new TypeError('action ' + action + ' requires a nonempty ' + key);
}
function identifier(id: string) {
  if (typeof id !== 'string' || fieldPath(id).length !== 1) throw new TypeError('invalid field identifier');
}
export async function defineForm<const D extends Definition>(source: D, previous?: Graph): Promise<Graph<D>> {
  const d = decodeStrictJson(canonicalJson(source), { integerOnly: true }) as unknown as D;
  wire.keys(d, ['format', 'id', 'fields', 'actions', 'retired']);
  if (d.format !== 'typehtml-form/4' || !Array.isArray(d.retired))
    throw new TypeError('expected typehtml-form/4 with retired IDs');
  const retired = new Set(d.retired);
  if (retired.size !== d.retired.length) throw new TypeError('duplicate retired ID');
  for (const id of retired) identifier(id);
  const owners: Record<string, string> = Object.create(null);
  function project(fields: Fields, parent: string): wire.Fields {
    wire.keys(fields);
    const names = new Set<string>();
    return Object.fromEntries(
      Object.entries(fields).map(([id, node]) => {
        identifier(id);
        wire.keys(node);
        if (typeof node.name !== 'string') throw new TypeError('expected an application name for ' + parent + '/' + id);
        identifier(node.name);
        if (retired.has(id)) throw new TypeError('retired field ID: ' + id);
        if (Object.hasOwn(owners, id))
          throw new TypeError('duplicate ID ' + id + ' in ' + parent + ' and ' + owners[id]);
        if (names.has(node.name)) throw new TypeError('duplicate application name ' + node.name + ' in ' + parent);
        owners[id] = parent;
        names.add(node.name);
        const { name, ...shape } = node;
        return [
          id,
          shape.type === 'collection' ? { ...shape, fields: project(shape.fields, parent + '/' + id) } : shape,
        ];
      }),
    );
  }
  const fields = project(d.fields, 'shared');
  const actions = Object.fromEntries(
    wire.keys(d.actions).map((id) => {
      wire.keys(d.actions[id]);
      const { executionVersion, validationVersion, fields: local, ...action } = d.actions[id]!;
      version(executionVersion, id, 'executionVersion');
      if (action.binding || action.rules || validationVersion !== undefined)
        version(validationVersion, id, 'validationVersion');
      return [id, local === undefined ? action : { ...action, fields: project(local, 'action:' + id) }];
    }),
  );
  if (previous) {
    if (previous.definition.id !== d.id) throw new TypeError('different form');
    for (const id of previous.definition.retired) if (!retired.has(id)) throw new TypeError('lost retired ID: ' + id);
    for (const [id, parent] of Object.entries(previous.owners))
      if (owners[id] !== parent && !retired.has(id)) throw new TypeError('changed owner or missing tombstone: ' + id);
  }
  const compiled = await wire.defineForm({ format: 'typehtml-form/3', id: d.id, fields, actions });
  const plans: Record<string, Plan> = Object.create(null);
  for (const plan of Object.values(compiled.plans)) {
    const a = d.actions[plan.id]!;
    const schema = Object.fromEntries(Object.keys(plan.fields).map((id) => [id, (a.fields ?? d.fields)[id]!]));
    const validationDigest = await wire.hash([
      'typehtml-validation/1',
      d.id,
      plan.id,
      plan.fields,
      a.rules ?? null,
      a.binding ?? null,
      a.ruleReuse ?? null,
      a.validationVersion ?? null,
    ]);
    const digest = await wire.hash([v3Protocol.transport, plan.digest, validationDigest, a.executionVersion]);
    const url = plan.action.path.replace(/\/$/, '') + actionSuffix(v3Protocol, plan.id, digest);
    plans[plan.id] = {
      ...plan,
      protocol: v3Protocol.transport,
      schema,
      formId: d.id,
      executionVersion: a.executionVersion,
      ...(a.validationVersion !== undefined && { validationVersion: a.validationVersion }),
      validationDigest,
      digest,
      url,
    };
  }
  const digest = await wire.hash(d);
  return wire.freeze({
    format: 'typehtml-compiled-form/2',
    definition: d,
    digest,
    plans,
    owners,
    wire: { ...compiled, digest, plans },
  });
}
export function fieldIndex(graph: Graph) {
  const fields = new Map<string, { name: string; owner: string; path: string[] }>();
  function visit(nodes: Fields, prefix: string[]) {
    for (const [id, node] of Object.entries(nodes)) {
      const path = [...prefix, 'fields', id];
      fields.set(id, { name: node.name, owner: graph.owners[id]!, path });
      if (node.type === 'collection') visit(node.fields, path);
    }
  }
  visit(graph.definition.fields, []);
  for (const [action, spec] of Object.entries(graph.definition.actions))
    if (spec.fields) visit(spec.fields, ['actions', action]);
  return fields;
}

export function compareForms(before: Graph, after: Graph) {
  const report = directionalImpact(before.wire, after.wire);
  const renamed = [];
  for (const [action, plan] of Object.entries(before.plans)) {
    const next = after.plans[action];
    if (!next) continue;
    function names(fields: Fields, prefix = '', out = new Map<string, string>()) {
      for (const [id, node] of Object.entries(fields)) {
        out.set(prefix + id, node.name);
        if (node.type === 'collection') names(node.fields, prefix + id + '[].', out);
      }
      return out;
    }
    const prior = names(plan.schema);
    for (const [path, node] of names(next.schema)) {
      const old = prior.get(path);
      if (old && old !== node) renamed.push({ action, path, from: old, to: node });
    }
  }
  const prior = fieldIndex(before);
  const next = fieldIndex(after);
  const removed = new Map<string, string>();
  for (const [id, field] of prior) if (!next.has(id)) removed.set(JSON.stringify([field.owner, field.name]), id);
  const replaced = [];
  for (const [id, { name, owner }] of next) {
    const previousId = removed.get(JSON.stringify([owner, name]));
    if (previousId && !prior.has(id)) replaced.push({ owner, name, previousId, id });
  }
  return { ...report, renamed, replaced };
}
