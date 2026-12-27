import * as legacy from '../v3/graph.ts';
import { bindFields as bindings, applicationInput } from '../v3/fields.ts';
import { decode as read } from '../v2/decode.ts';
import { freeze, keys, hash } from '../v2/graph.ts';
import { actionSuffix, v4Protocol } from '../form/action-protocol.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';

export type { Fields, Node, Input } from '../v3/graph.ts';
export type Action = legacy.Action &
  (
    | { patch: true; documentScope: string; requestKey: true; output: 'opaque' }
    | { patch?: false; documentScope?: never }
  );
export interface Definition extends Omit<legacy.Definition, 'format' | 'actions'> {
  readonly format: 'typehtml-form/5';
  readonly actions: Readonly<Record<string, Action>>;
}
export type Projection<D extends Definition> = Omit<D, 'format'> & { format: 'typehtml-form/4' };
export type ActionInput<D extends Definition, K extends keyof D['actions']> = legacy.ActionInput<Projection<D>, K>;
export interface Plan extends Omit<legacy.Plan, 'protocol'> {
  readonly protocol: typeof v4Protocol.transport;
  readonly documentScope?: string;
}
export interface Graph<D extends Definition = Definition> {
  readonly format: 'typehtml-compiled-form/3';
  readonly definition: D;
  readonly digest: string;
  readonly plans: Readonly<Record<string, Plan>>;
  readonly owners: legacy.Graph['owners'];
}
const sources = new WeakMap<Graph, legacy.Graph>();
export function source(graph: Graph) {
  const value = sources.get(graph);
  if (!value) throw new TypeError('expected a compiled v4 graph');
  return value;
}
export function token(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value))
    throw new TypeError('invalid v4 identifier');
}
export function copy<T>(value: T): T {
  return freeze(decodeStrictJson(canonicalJson(value), { integerOnly: true }) as T);
}
export async function defineForm<const D extends Definition>(definition: D, previous?: Graph): Promise<Graph<D>> {
  if (previous) source(previous);
  const d = copy(definition);
  keys(d, ['format', 'id', 'fields', 'retired', 'actions']);
  if (d.format !== 'typehtml-form/5') throw new TypeError('expected typehtml-form/5; use /v3 for typehtml-form/4');
  const scopes = new Set<string>();
  const actions = Object.fromEntries(
    keys(d.actions).map((id) => {
      const { documentScope, ...a } = d.actions[id]!;
      if (a.patch) {
        token(documentScope);
        if (scopes.has(documentScope) || a.requestKey !== true || a.output !== 'opaque')
          throw new TypeError('edit actions need unique documentScope, requestKey and opaque output');
        scopes.add(documentScope);
      } else if (documentScope !== undefined) throw new TypeError('documentScope requires patch');
      return [id, a];
    }),
  );
  const old = await legacy.defineForm({ ...d, format: 'typehtml-form/4', actions }, previous && source(previous));
  const plans: Record<string, Plan> = Object.create(null);
  for (const plan of Object.values(old.plans)) {
    const documentScope = d.actions[plan.id]!.documentScope;
    const digest = await hash([v4Protocol.transport, plan.digest, documentScope ?? null]);
    const url = plan.action.path.replace(/\/$/, '') + actionSuffix(v4Protocol, plan.id, digest);
    plans[plan.id] = {
      ...plan,
      digest,
      url,
      protocol: v4Protocol.transport,
      ...(documentScope && { documentScope }),
    };
  }
  const graph: Graph<D> = freeze({
    format: 'typehtml-compiled-form/3',
    definition: d,
    digest: await hash(d),
    plans,
    owners: old.owners,
  });
  sources.set(graph, old);
  return graph;
}
export function bindFields<D extends Definition, K extends keyof D['actions'] & string>(
  graph: Graph<D>,
  action: K,
) {
  return bindings(source(graph) as legacy.Graph<Projection<D>>, action);
}
export function decode(plan: Plan, entries: Parameters<typeof read>[1], files?: Parameters<typeof read>[2]) {
  const { value, issues } = read(plan, entries, files);
  return { value: applicationInput(plan.schema, value), issues };
}
export function compareForms(before: Graph, after: Graph) {
  const report = legacy.compareForms(source(before), source(after));
  const actions = [...new Set([...Object.keys(before.plans), ...Object.keys(after.plans)])];
  const routes = actions.filter((id) => before.plans[id]?.url !== after.plans[id]?.url);
  const changedScopes = Object.keys(before.plans).filter(
    (id) => before.plans[id]?.documentScope !== after.plans[id]?.documentScope,
  );
  for (const action of changedScopes) {
    if (!after.plans[action]) continue; // Already reported as a removed action.
    const node = '@documentScope';
    report.changes.push({ action, node, reason: 'policy', risk: 'breaking', affected: [] });
    report.directions.push({ action, node, forward: 'breaking', rollback: 'breaking' });
  }
  return { ...report, before: before.digest, after: after.digest, routes, changedScopes };
}
