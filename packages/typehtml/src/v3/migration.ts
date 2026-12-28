import type { Graph as OldGraph, Fields as OldFields } from '../v2/graph.ts';
import { decode } from '../v2/decode.ts';
import type { Snapshot as OldSnapshot } from '../v2/patch.ts';
import { defineForm, type Fields, type Definition, type Action, type Graph } from './graph.ts';
import { snapshot, checkSnapshot, type Snapshot } from './protocol.ts';

// A one-time allocation for a frozen baseline. Keep this declaration in version control.
export async function migrateV2(old: OldGraph, executionVersion: string, validationVersion: string) {
  if (old.format !== 'typehtml-compiled-form/1' || Object.values(old.plans).some((plan) => 'protocol' in plan))
    throw new TypeError('expected a graph compiled by @0disoft/typehtml/v2');
  const names = new Map<string, string>();
  let counter = 0;
  function allocate(fields: OldFields, scope: string): Fields {
    return Object.fromEntries(
      Object.entries(fields).map(([name, node]) => {
        const key = scope + name;
        const id = 'f' + old.digest.slice(0, 12) + '_' + ++counter;
        names.set(key, id);
        if (node.type !== 'collection') return [id, { ...node, name }];
        const fields = allocate(node.fields, key + '[].');
        return [id, { ...node, name, fields, key: names.get(key + '[].' + node.key)! }];
      }),
    );
  }
  const fields = allocate(old.definition.fields, 'shared/');
  const actions: Record<string, Action> = Object.create(null);
  for (const [id, a] of Object.entries(old.definition.actions)) {
    const scope = a.fields ? 'action:' + id + '/' : 'shared/';
    const { fields: own, input, rules, ruleReuse, ...rest } = a;
    const local = own ? allocate(own, scope) : undefined;
    function convert(path: string) {
      let prefix = scope;
      return path
        .split('.')
        .map((segment) => {
          const name = segment.replace(/(\[\]|#order)$/, '');
          const ref = names.get(prefix + name);
          if (!ref) throw new TypeError('unknown source path ' + path);
          prefix += segment + '.';
          return ref + segment.slice(name.length);
        })
        .join('.');
    }
    actions[id] = {
      ...rest,
      executionVersion,
      ...((a.rules || a.binding) && { validationVersion }),
      ...(local && { fields: local }),
      ...(input && { input: input.map(convert) }),
      ...(rules && { rules: Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.map(convert)])) }),
      ...(ruleReuse && { ruleReuse: { ...ruleReuse, preserved: ruleReuse.preserved.map(convert) } }),
    };
  }
  const definition: Definition = { format: 'typehtml-form/4', id: old.definition.id, retired: [], fields, actions };
  const graph = await defineForm(definition);
  return {
    format: 'typehtml-migration/3',
    sourceDigest: old.digest,
    sourcePlans: Object.fromEntries(Object.values(old.plans).map((plan) => [plan.id, plan.digest])),
    definition: graph.definition,
    ids: Object.fromEntries(names),
  } as const;
}
export async function snapshotConverter(old: OldGraph, current: Graph, action: string) {
  const source = old.plans[action],
    target = current.plans[action];
  if (!source || !target || old.definition.id !== current.definition.id || source.multipart || target.multipart)
    throw new TypeError('matching text plans required');
  const spec = current.definition.actions[action]!;
  const migration = await migrateV2(old, spec.executionVersion, spec.validationVersion ?? 'baseline');
  const baseline = await defineForm(migration.definition);
  const original = baseline.plans[action]!;
  if (original.digest !== target.digest) throw new TypeError('source mapping is not reversible');
  function translate(entries: OldSnapshot['entries'], reverse: boolean) {
    return entries.map(({ key, value }) => {
      let fields = original.schema;
      const mapped = key
        .split('.')
        .map((part) => {
          const [head] = part.split('{');
          const pair = Object.entries(fields).find(([id, node]) => (reverse ? id : node.name) === head);
          if (!pair) throw new TypeError('unknown source field');
          const [id, node] = pair;
          if (node.type === 'collection') fields = node.fields;
          return (reverse ? node.name : id) + part.slice(head!.length);
        })
        .join('.');
      return { key: mapped, value };
    });
  }
  return {
    importSnapshot(data: OldSnapshot, sourceDigest: string) {
      if (sourceDigest !== source.digest)
        throw new TypeError('unknown snapshot origin: expected the archived v2 plan digest for ' + action);
      decode(source, data.entries);
      const entries = translate(data.entries, false);
      decode(target, entries);
      return snapshot(target, data.revision, entries);
    },
    exportSnapshot(data: Snapshot): OldSnapshot {
      checkSnapshot(target, data);
      decode(target, data.entries);
      const entries = translate(data.entries, true);
      decode(source, entries);
      return { revision: data.revision, entries };
    },
  };
}
