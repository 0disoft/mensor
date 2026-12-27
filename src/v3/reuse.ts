import { canonicalJson } from '../contract/canonical-json.ts';
import { sha256Utf8 } from '../runtime/fetch-crypto.ts';
import { decode, type Issue } from '../v2/decode.ts';
import type { Rule, RuleDispatch } from '../v2/rules.ts';
import type { Fields } from '../v2/graph.ts';
import type { Graph, Plan } from './graph.ts';
import type { Context } from './runtime.ts';
import type { reconcileVersions } from './drafts.ts';

type Merge = ReturnType<typeof reconcileVersions>;
type Policy = Readonly<{ version: string; mode?: 'shadow' | 'reuse' }>;
export interface ValidationReuse<P> {
  cache: RuleCache;
  deterministic: Readonly<Record<string, Policy>>;
  context(ctx: Context<P>): { scope: string; source: 'direct' | Merge } | null;
}

type Check = () => ReturnType<Rule>;
type Visit = (index: number, check: Check, id: string) => Promise<readonly Issue[]> | undefined;

// This is a server-local capability. No imported records or client validation stamps.
class Cache {
  private readonly entries = new Map<string, boolean>();
  private readonly blocked = new Set<string>();
  private hits = 0;
  private comparisons = 0;
  private generation = 0;
  constructor(private readonly limit: number) {}
  get epoch() {
    return this.generation;
  }
  stats() {
    return { size: this.entries.size, hits: this.hits, comparisons: this.comparisons, disabled: [...this.blocked] };
  }
  clear() {
    this.generation++;
    this.entries.clear();
  }
  private mismatch(rule: string) {
    this.blocked.add(rule);
    this.clear();
  }
  async check(epoch: number, rule: string, mode: Policy['mode'], key: string, run: Check, signal: AbortSignal) {
    signal.throwIfAborted();
    if (epoch !== this.generation || this.blocked.has(rule)) return run();
    const prior = this.entries.get(key);
    if (prior === true && mode === 'reuse') {
      this.hits++;
      this.entries.delete(key);
      this.entries.set(key, true);
      return [];
    }
    let issues: readonly Issue[];
    try {
      issues = await run();
    } catch (error) {
      if (epoch === this.generation && !signal.aborted && (prior !== undefined || this.entries.has(key)))
        this.mismatch(rule);
      throw error;
    }
    signal.throwIfAborted();
    if (epoch !== this.generation) return issues;
    if (issues.length) {
      if (prior !== undefined || this.entries.has(key)) {
        this.mismatch(rule);
      }
    } else {
      if (prior !== undefined) this.comparisons++;
      this.entries.delete(key);
      this.entries.set(key, prior !== undefined);
      if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
    }
    return issues;
  }
}
export type RuleCache = Pick<Cache, 'stats' | 'clear'>;
const stores = new WeakMap<RuleCache, Cache>();
export function createRuleCache(limit = 4096): RuleCache {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('invalid rule cache capacity');
  const cache = new Cache(limit);
  const handle = Object.freeze({ stats: () => cache.stats(), clear: () => cache.clear() });
  stores.set(handle, cache);
  return handle;
}

export type RowCheck = (row: Readonly<Record<string, unknown>>, signal: AbortSignal) => ReturnType<Rule>;
type RowPlan = Pick<Plan, 'schema' | 'action' | 'multipart'>;
type RowSpec = {
  plan: RowPlan;
  field: string;
  evaluate(input: unknown, signal: AbortSignal, visit?: Visit): Promise<Issue[]>;
};
const rowChecks = new WeakMap<Rule, RowSpec>();
export function rowSpec(rule: Rule) {
  return rowChecks.get(rule);
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A row check receives only one row. It returns ID addresses relative to that row.
export function rowRule(plan: RowPlan, field: string, check: RowCheck): Rule {
  const node = plan.schema[field];
  if (node?.type !== 'collection' || plan.action.binding || plan.multipart)
    throw new TypeError('expected an untransformed text collection');
  const key = node.fields[node.key]!.name;
  const evaluate: RowSpec['evaluate'] = async (input, signal, visit) => {
    const rows = record(input) && input[node.name];
    if (!Array.isArray(rows)) throw new TypeError('missing rule collection');
    const out: Issue[] = [];
    for (const [index, row] of rows.entries()) {
      signal.throwIfAborted();
      if (!record(row) || typeof row[key] !== 'string') throw new TypeError('missing rule row key');
      const id = row[key];
      const run = () => check(row, signal);
      const pending = visit ? visit(index, run, id) : run();
      if (pending === undefined) {
        if (visit) continue;
        throw new TypeError('expected row issues');
      }
      const found = await pending;
      for (const issue of found) out.push({ code: issue.code, address: [{ field }, { row: id }, ...issue.address] });
    }
    return out;
  };
  const rule: Rule = (input, signal) => evaluate(input, signal);
  rowChecks.set(rule, { plan, field, evaluate });
  return rule;
}

// Only the declared ID paths contribute. At every collection level include the ordered identities.
function dependency(fields: Fields, path: string) {
  const parts = path.split('.');
  const shape: unknown[] = [];
  for (const part of parts) {
    const id = part.replace(/(\[\]|#order)$/, '');
    const node = fields[id]!;
    if (node.type === 'collection' && part !== id) {
      const { fields: children, ...bounds } = node;
      shape.push([id, bounds, children[node.key]]);
      fields = children;
    } else shape.push([id, node]);
  }
  return shape;
}
function project(fields: Fields, data: Record<string, unknown>, path: string): unknown {
  const [part, ...tail] = path.split('.');
  const id = part!.replace(/(\[\]|#order)$/, '');
  const node = fields[id]!;
  const value = data[id];
  if (node.type !== 'collection' || part === id) return value;
  if (!Array.isArray(value)) throw new TypeError('missing collection');
  const child = tail.join('.');
  return value.map((row) => (child ? [row[node.key], project(node.fields, row, child)] : row[node.key]));
}

export function prepareReuse<P>(graph: Graph, policy: ValidationReuse<P>) {
  const cache = stores.get(policy.cache);
  if (!cache) throw new TypeError('expected a server rule cache');
  const plans = new Map<Plan, Map<string, { prefix: string; mode: Policy['mode']; deps: readonly string[] }>>();
  for (const plan of Object.values(graph.plans)) {
    if (plan.action.binding || plan.multipart) continue;
    const rules = new Map<string, { prefix: string; mode: Policy['mode']; deps: readonly string[] }>();
    for (const [name, deps] of Object.entries(plan.action.rules ?? {})) {
      if (!deps.length || !Object.hasOwn(policy.deterministic, name)) continue;
      const spec = policy.deterministic[name]!;
      if (typeof spec.version !== 'string' || !spec.version.trim())
        throw new TypeError('missing deterministic rule version');
      const prefix = canonicalJson([
        'typehtml-rule-success/1',
        plan.formId,
        plan.id,
        plan.executionVersion,
        graph.definition.actions[plan.id]!.validationVersion,
        name,
        spec.version,
        deps.map((path) => [path, graph.owners[path.split(/[.#\[]/)[0]!]!, dependency(plan.fields, path)]),
      ]);
      rules.set(name, { prefix, mode: spec.mode, deps });
    }
    if (rules.size) plans.set(plan, rules);
  }
  return (ctx: Context<P>, value: Record<string, unknown>): RuleDispatch | undefined => {
    const rules = plans.get(ctx.plan);
    if (!rules) return;
    const epoch = cache.epoch;
    const context = policy.context(ctx);
    if (!context || typeof context.scope !== 'string' || !context.scope.trim()) return;
    const { source, scope } = context;
    if (
      source !== 'direct' &&
      (source?.kind !== 'resolved' ||
        source.decisions.length ||
        source.omittedIds.length ||
        source.draft.definitionDigest !== graph.digest ||
        source.preview.contractDigest !== ctx.plan.digest ||
        source.preview.revision !== ctx.revision)
    )
      return;
    if (source !== 'direct') {
      const merged = decode(ctx.plan, source.preview.entries);
      if (merged.issues.length || canonicalJson(merged.value) !== canonicalJson(value)) return;
    }
    const { signal } = ctx.request;
    return async (name, rule) => {
      const entry = rules.get(name);
      if (!entry) return rule(ctx.input, signal);
      const { prefix, deps, mode } = entry;
      const spec = rowChecks.get(rule);
      if (spec) {
        if (spec.plan !== ctx.plan || deps.length !== 1 || deps[0] !== spec.field) return rule(ctx.input, signal);
        const rows = value[spec.field];
        const node = ctx.plan.fields[spec.field];
        if (!Array.isArray(rows) || node?.type !== 'collection') throw new TypeError('unexpected rule collection');
        const batch = await sha256Utf8(JSON.stringify([prefix, scope, 'rows', rows.map((r) => r[node.key])]));
        return spec.evaluate(ctx.input, signal, async (index, run) => {
          const key = JSON.stringify([batch, index, rows[index]]);
          return cache.check(epoch, name, mode, key.length > 2048 ? await sha256Utf8(key) : key, run, signal);
        });
      }
      const key = await sha256Utf8(
        JSON.stringify([prefix, scope, 'rule', deps.map((dep) => project(ctx.plan.fields, value, dep))]),
      );
      return cache.check(epoch, name, mode, key, () => rule(ctx.input, signal), signal);
    };
  };
}
