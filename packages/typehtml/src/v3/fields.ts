import type { Definition, Fields, Graph, Plan, Selected } from './graph.ts';
import { decode as decodeWire, issueAddress, type Address } from '../v2/decode.ts';
import { bindFields as bindWire, type FieldBindings as WireBindings } from '../v2/native.ts';
import type { Fields as WireFields } from '../v2/graph.ts';
import { controlName } from '../v2/address.ts';

export function applicationInput(
  fields: Fields,
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = Object.create(null);
  for (const [id, node] of Object.entries(fields)) {
    if (!Object.hasOwn(value, id)) continue;
    const v = value[id];
    out[node.name] =
      node.type === 'collection' && Array.isArray(v)
        ? Object.freeze(v.map((row) => applicationInput(node.fields, row)))
        : v;
  }
  return Object.freeze(out);
}
export function decode(
  plan: Plan,
  entries: Parameters<typeof decodeWire>[1],
  files?: Parameters<typeof decodeWire>[2],
) {
  const { value, issues } = decodeWire(plan, entries, files);
  return { value: applicationInput(plan.schema, value), issues };
}
export function validationAddress(
  plan: Pick<Plan, 'schema' | 'fields'>,
  wireValue: Record<string, unknown>,
  path: Parameters<typeof issueAddress>[2],
) {
  const parts = path?.map((p) => (typeof p === 'object' ? p.key : p)) ?? [];
  let fields = plan.schema;
  for (let i = 0; i < parts.length; i += 2) {
    const pair = Object.entries(fields).find(([, node]) => node.name === parts[i]);
    if (!pair) return [];
    parts[i] = pair[0];
    if (pair[1].type !== 'collection') break;
    fields = pair[1].fields;
  }
  return issueAddress(plan.fields, wireValue, parts);
}
type Leaf = WireBindings<{ id: { type: 'string' } }>['id'];
export type FieldBindings<F extends Fields> = {
  readonly [K in keyof F as F[K]['name']]: F[K] extends { fields: infer T extends Fields }
    ? { row(id: string): FieldBindings<T>; identity(id: string): { type: 'hidden'; name: string; value: string } }
    : Leaf;
};
function bind<F extends Fields>(schema: F, bindings: WireBindings<WireFields>): FieldBindings<F> {
  const result: Record<string, unknown> = Object.create(null);
  for (const [id, node] of Object.entries(schema)) {
    const b = bindings[id]!;
    if (node.type === 'collection') {
      if (!('row' in b) || !('identity' in b) || typeof b.row !== 'function')
        throw new TypeError('expected collection binding');
      const row = b.row;
      result[node.name] = { identity: b.identity, row: (id: string) => bind(node.fields, row(id)) };
    } else result[node.name] = b;
  }
  return result as FieldBindings<F>;
}
export function bindFields<D extends Definition, K extends keyof D['actions'] & string>(graph: Graph<D>, action: K) {
  const bindings = bindWire(graph.wire, action);
  return bind(graph.plans[action]!.schema, bindings) as FieldBindings<Selected<D, K>>;
}
export function fieldName(address: Address) {
  return controlName(address);
}
