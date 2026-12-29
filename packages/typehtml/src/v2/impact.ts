import { isV3 } from '../v3/protocol.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import type { FieldSchema } from '../contract/types.ts';
import type { Graph, Fields, Node } from './graph.ts';

type Risk = 'compatible' | 'conditional' | 'breaking' | 'unknown';
export interface Consumer {
  readonly id: string;
  readonly kind: 'template' | 'scenario' | 'output' | 'receipt' | 'evidence';
  readonly action: string;
  readonly nodes?: readonly string[];
}
export function nodes(fields: Fields, prefix = '', out = new Map<string, Node>()) {
  for (const [name, node] of Object.entries(fields)) {
    out.set(prefix + name, node);
    if (node.type === 'collection') nodes(node.fields, prefix + name + '[].', out);
  }
  return out;
}
function shape(node: Node) {
  if (node.type !== 'collection') return node;
  const { fields, ...options } = node;
  return options;
}
function mandatory(node: Node) {
  if (node.type === 'collection') return (node.minItems ?? 0) > 0;
  return node.required || (node.type === 'array' && !!node.minItems) || (node.type === 'file' && !!node.minFiles);
}
const equal = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
export function impact(before: Graph, after: Graph, consumers: readonly Consumer[] = []) {
  const changes: { action: string; node: string; reason: string; risk: Risk; affected: string[] }[] = [];
  const routes: string[] = [];
  for (const id of new Set([...Object.keys(before.plans), ...Object.keys(after.plans)])) {
    const old = before.plans[id],
      next = after.plans[id];
    function report(node: string, reason: string, risk: Risk) {
      const affected = consumers
        .filter(
          (c) =>
            c.action === id &&
            (node.startsWith('@') ||
              !c.nodes ||
              c.nodes.some((n) => n === node || n.startsWith(node + '[]') || node.startsWith(n + '[]'))),
        )
        .map((c) => c.id);
      changes.push({ action: id, node, reason, risk, affected });
    }
    if (old?.url !== next?.url) routes.push(id);
    if (!old || !next) {
      report('@action', old ? 'removed' : 'added', old ? 'breaking' : 'compatible');
      continue;
    }
    if (isV3(old) && isV3(next)) {
      if (old.executionVersion !== next.executionVersion) report('@executionVersion', 'execution', 'breaking');
      if (old.validationVersion !== next.validationVersion) report('@validationVersion', 'validation', 'unknown');
    }
    if (old.action.label !== next.action.label) report('@label', 'presentation', 'compatible');
    if (old.action.formNoValidate !== next.action.formNoValidate)
      report('@formNoValidate', 'browser-validation', 'conditional');
    if (before.definition.id !== after.definition.id) report('@form', 'identity', 'breaking');
    const a = nodes(old.fields),
      b = nodes(next.fields);
    for (const name of new Set([...a.keys(), ...b.keys()])) {
      const left = a.get(name),
        right = b.get(name);
      if (!left || !right)
        report(name, left ? 'removed' : 'added', !right || mandatory(right) ? 'breaking' : 'compatible');
      else if (left.type !== right.type) report(name, 'codec', 'breaking');
      else if (left.type === 'collection' && right.type === 'collection' && left.key !== right.key)
        report(name, 'row-key', 'breaking');
      else if (!equal(shape(left), shape(right)))
        report(name, 'constraints', !mandatory(left) && mandatory(right) ? 'breaking' : 'conditional');
    }
    for (const key of ['path', 'patch', 'requestKey', 'from', 'binding', 'rules', 'ruleReuse', 'output'] as const)
      if (!equal(old.action[key], next.action[key]))
        report(
          '@' + key,
          'policy',
          key === 'ruleReuse' || key === 'binding' || key === 'rules' || key === 'output' ? 'unknown' : 'breaking',
        );
    if (!equal(old.limits, next.limits)) report('@limits', 'bounds', 'conditional');
    if (!equal(old.multipart, next.multipart))
      report('@multipart', 'transport', old.multipart && next.multipart ? 'conditional' : 'breaking');
    if (old.digest !== next.digest && !changes.some((c) => c.action === id))
      report('@digest', 'unclassified', 'unknown');
  }
  return {
    format: 'typehtml-form-diff/8',
    before: before.digest,
    after: after.digest,
    changes,
    routes,
    affectedRoutes: consumers.filter((c) => routes.includes(c.action)).map((c) => c.id),
  };
}

function literalValues(field: FieldSchema) {
  if (field.const === undefined) return field.enum;
  if (field.enum && !field.enum.some((value) => value === field.const)) return [];
  return [field.const];
}

/** Compatibility of an individual node, independent of route availability. */
function direction(source: Node | undefined, target: Node | undefined): Risk {
  if (!source) return target && mandatory(target) ? 'breaking' : 'compatible';
  if (!target) return 'conditional';
  if (source.type !== target.type) return 'breaking';
  if (!mandatory(source) && mandatory(target)) return 'breaking';
  if (source.type === 'collection' && target.type === 'collection' && source.key !== target.key) return 'breaking';
  if (equal(shape(source), shape(target))) return 'compatible';
  if (
    (source.type === 'integer' && target.type === 'integer') ||
    (source.type === 'string' && target.type === 'string')
  ) {
    if (source.type === 'string' && target.type === 'string' && source.pattern !== target.pattern) return 'unknown';
    const left = literalValues(source);
    const right = literalValues(target);
    if (right && (!left || !left.every((v) => right.some((w) => w === v)))) return 'conditional';
    if (source.type === 'integer' && target.type === 'integer') {
      if (
        (target.minimum ?? -Infinity) > (source.minimum ?? -Infinity) ||
        (target.maximum ?? Infinity) < (source.maximum ?? Infinity)
      )
        return 'conditional';
    } else if (source.type === 'string' && target.type === 'string') {
      if (
        (target.minLength ?? 0) > (source.minLength ?? 0) ||
        (target.maxLength ?? Infinity) < (source.maxLength ?? Infinity)
      )
        return 'conditional';
    }
    return 'compatible';
  }
  return 'conditional';
}
export function directionalImpact(before: Graph, after: Graph, consumers: readonly Consumer[] = []) {
  const report = impact(before, after, consumers);
  const index = new Map<Fields, ReturnType<typeof nodes>>();
  const at = (graph: Graph, id: string, name: string) => {
    const fields = graph.plans[id]?.fields;
    if (!fields) return;
    if (!index.has(fields)) index.set(fields, nodes(fields));
    return index.get(fields)!.get(name);
  };
  return {
    ...report,
    directions: report.changes.map(({ action, node, risk }) => {
      const left = at(before, action, node),
        right = at(after, action, node);
      const policy = node.startsWith('@');
      return {
        action,
        node,
        forward:
          node === '@action'
            ? !before.plans[action]
              ? 'compatible'
              : 'breaking'
            : policy
              ? risk
              : direction(left, right),
        rollback:
          node === '@action'
            ? !after.plans[action]
              ? 'compatible'
              : 'breaking'
            : policy
              ? risk
              : direction(right, left),
      };
    }),
  };
}
