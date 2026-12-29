import { canonicalJson } from '../contract/canonical-json.ts';
import { freeze, keys } from '../v2/graph.ts';
import { defineForm, fieldIndex, type Graph, type Fields } from './graph.ts';

export type FieldRename = Readonly<{ id: string; from: string; to: string }>;
export interface RenameHistory {
  readonly format: 'typehtml-rename/1';
  readonly formId: string;
  readonly before: string;
  readonly after: string;
  readonly changes: readonly FieldRename[];
}

async function rename(graph: Graph, changes: readonly FieldRename[]) {
  if (!Array.isArray(changes) || !changes.length) throw new TypeError('expected a non-empty rename list');
  const index = fieldIndex(graph);
  const mapping = new Map<string, string>();
  const reviewed: FieldRename[] = [];
  for (const item of changes) {
    keys(item, ['id', 'from', 'to']);
    const { id, from, to } = item;
    const existing = index.get(id);
    if (!existing) throw new TypeError('unknown field ID: ' + id);
    if (existing.name !== from) throw new TypeError('stale rename for ' + id + ': expected from ' + existing.name);
    if (typeof to !== 'string' || !to) throw new TypeError('missing new name for ' + id);
    if (to === from) throw new TypeError('unchanged name for ' + id);
    if (mapping.has(id)) throw new TypeError('duplicate rename for ' + id);
    mapping.set(id, to);
    reviewed.push({ id, from, to });
  }
  function project(fields: Fields): Fields {
    return Object.fromEntries(
      Object.entries(fields).map(([id, node]) => {
        const name = mapping.get(id) ?? node.name;
        return [id, node.type === 'collection' ? { ...node, name, fields: project(node.fields) } : { ...node, name }];
      }),
    );
  }
  const d = graph.definition;
  const actions = Object.fromEntries(
    Object.entries(d.actions).map(([id, action]) => [
      id,
      action.fields ? { ...action, fields: project(action.fields) } : action,
    ]),
  );
  // Compile only the final sibling sets. Swaps and cycles have no intermediate aliases.
  const next = await defineForm({ ...d, fields: project(d.fields), actions }, graph);
  if (canonicalJson(graph.wire.definition) !== canonicalJson(next.wire.definition))
    throw new TypeError('wire shape, row key or dependencies changed');
  for (const [id, plan] of Object.entries(graph.plans)) {
    const target = next.plans[id];
    if (
      !target ||
      target.url !== plan.url ||
      target.digest !== plan.digest ||
      target.validationDigest !== plan.validationDigest
    )
      throw new TypeError('plan changed: ' + id);
  }
  const history: RenameHistory = freeze({
    format: 'typehtml-rename/1',
    formId: d.id,
    before: graph.digest,
    after: next.digest,
    changes: reviewed,
  });
  return { next, history };
}

export async function previewRename(graph: Graph, changes: readonly FieldRename[]) {
  const { history } = await rename(graph, changes);
  return freeze({
    history,
    dynamicReferences: 'unverified',
    htmlChanges: 0,
    urlChanges: 0,
    verifiedActions: Object.keys(graph.plans),
  } as const);
}

export async function applyRename(graph: Graph, history: RenameHistory, reverse = false): Promise<Graph> {
  keys(history, ['format', 'formId', 'before', 'after', 'changes']);
  if (
    history.format !== 'typehtml-rename/1' ||
    history.formId !== graph.definition.id ||
    graph.digest !== (reverse ? history.after : history.before)
  )
    throw new TypeError('stale rename history');
  if (!Array.isArray(history.changes)) throw new TypeError('expected a rename history with a changes array');
  for (const item of history.changes) keys(item, ['id', 'from', 'to']);
  const target = reverse ? history.before : history.after;
  const changes = reverse ? history.changes.map(({ id, from, to }) => ({ id, from: to, to: from })) : history.changes;
  const { next } = await rename(graph, changes);
  if (next.digest !== target) throw new TypeError('rename history mismatch');
  return next;
}
