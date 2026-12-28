import { resolveField } from '../v2/decode.ts';
import { freeze } from '../v2/graph.ts';
import type { Graph, Plan } from './graph.ts';
import { snapshot, type Snapshot } from './protocol.ts';
import { captureDraft, describe, validateDraftSnapshot, type Draft } from './draft-source.ts';
import { applyRename, type RenameHistory } from './rename.ts';
import { createEditSession, inspectPatch, reconcileDetailed } from './edit.ts';

export { captureDraft, describe, type Draft } from './draft-source.ts';
export type DraftSource = Readonly<{ graph: Graph; draft: Draft }>;
export type DraftChoices = Readonly<Record<string, 'local' | 'remote'>>;

function read({ graph, draft }: DraftSource) {
  if (draft.format !== 'typehtml-draft/1' || graph.digest !== draft.definitionDigest)
    throw new TypeError('unknown draft definition');
  return captureDraft(graph, draft.snapshot);
}

export async function renameDraft(source: DraftSource, history: RenameHistory, reverse = false): Promise<DraftSource> {
  const original = read(source);
  const graph = await applyRename(source.graph, history, reverse);
  return { graph, draft: captureDraft(graph, original.snapshot) };
}

// Compare repeated values by address. Only a collection's own row order is meaningful.
function values(plan: Plan, data: Snapshot) {
  const fields = new Map<string, Map<string, string[]>>();
  const seen = new Set<string>();
  for (const { key, value } of data.entries) {
    const { address } = resolveField(plan.fields, key)!;
    let prefix = '';
    for (let i = 0; i < address.length; i += 2) {
      const part = address[i]!;
      if (!('field' in part)) throw new TypeError('invalid field');
      const id = part.field;
      const buckets = fields.get(id) ?? new Map<string, string[]>();
      fields.set(id, buckets);
      const row = address[i + 1];
      if (row && 'row' in row) {
        const order = buckets.get(prefix) ?? [];
        buckets.set(prefix, order);
        prefix += JSON.stringify([id, row.row]);
        if (!seen.has(prefix)) {
          order.push(row.row);
          seen.add(prefix);
        }
      } else {
        const list = buckets.get(key) ?? [];
        list.push(value);
        buckets.set(key, list);
      }
    }
  }
  return fields;
}

type SchemaConflict = {
  key: string;
  id: string;
  kind: 'removed-edit' | 'missing-local' | 'parent' | 'codec' | 'row-key' | 'retired';
  choices: readonly ['remote'];
};

export function reconcileVersions(
  base: DraftSource,
  local: DraftSource,
  remote: DraftSource,
  choices: DraftChoices = {},
) {
  const originals = { base: read(base), local: read(local), remote: read(remote) };
  const a = originals.base.snapshot,
    b = originals.local.snapshot,
    c = originals.remote.snapshot;
  for (const s of [a, b])
    if (s.formId !== c.formId || s.actionId !== c.actionId) throw new TypeError('different form or action');
  if (a.revision !== b.revision) throw new TypeError('stale local revision');
  const first = base.graph.plans[c.actionId]!,
    second = local.graph.plans[c.actionId]!,
    target = remote.graph.plans[c.actionId]!;
  const x = describe(base.graph, first),
    y = describe(local.graph, second),
    z = describe(remote.graph, target);
  const earlier = values(first, a),
    edited = values(second, b);
  const retired = new Set(base.graph.definition.retired);
  const localRetired = new Set(local.graph.definition.retired);
  const omitted = new Set<string>();
  const schema: SchemaConflict[] = [];
  const decisions: SchemaConflict[] = [];
  for (const id of new Set([...x.keys(), ...y.keys()])) {
    const old = x.get(id),
      draft = y.get(id),
      current = z.get(id);
    const shapes = [old, draft, current].filter((item) => item !== undefined);
    let kind: SchemaConflict['kind'] | undefined;
    if (retired.has(id) || (current && localRetired.has(id))) kind = 'retired';
    else if (shapes.some((s) => s.owner !== shapes[0]!.owner)) kind = 'parent';
    else if (shapes.some((s) => s.codec !== shapes[0]!.codec)) kind = 'codec';
    else if (shapes.some((s) => s.key !== shapes[0]!.key)) kind = 'row-key';
    else if (!current) {
      omitted.add(id);
      const left = earlier.get(id),
        right = edited.get(id);
      if (
        draft &&
        (left?.size !== right?.size ||
          (left && [...left].some(([k, v]) => JSON.stringify(v) !== JSON.stringify(right?.get(k)))))
      )
        kind = 'removed-edit';
    } else if (!draft && earlier.has(id)) kind = 'missing-local';
    if (kind) {
      omitted.add(id);
      const key = 'schema:' + id;
      const detail: SchemaConflict = { id, key, kind, choices: ['remote'] };
      if (Object.hasOwn(choices, key) && choices[key] === 'remote') decisions.push(detail);
      else schema.push(detail);
    }
  }
  const report = { originals, omittedIds: [...omitted], decisions };
  if (schema.length) return freeze({ ...report, kind: 'conflict', details: schema } as const);
  function convert(data: Snapshot) {
    const entries = data.entries.filter(({ key }) => !key.split('.').some((part) => omitted.has(part.split('{')[0]!)));
    return snapshot(target, data.revision, entries);
  }
  const converted = { base: convert(a), local: convert(b), remote: c };
  const result = reconcileDetailed(target, converted.base, converted.local, c, choices, { combineDisjointMoves: true });
  const context = { ...report, converted };
  if (result.kind === 'conflict')
    return freeze({ ...context, kind: 'conflict', details: result.details, preview: result.preview } as const);
  if (result.kind !== 'resolved') return freeze({ ...context, kind: 'invalid', reason: result.kind } as const);
  const { preview, patch } = result;
  try {
    const issues = validateDraftSnapshot(target, preview);
    if (issues.length || !patch.ok)
      return freeze({
        ...context,
        kind: 'invalid',
        reason: issues.length ? 'validation' : patch.kind,
        issues,
        preview,
      } as const);
  } catch {
    return freeze({ ...context, kind: 'invalid', reason: 'target-bounds', preview } as const);
  }
  return freeze({ ...context, kind: 'resolved', preview, patch, draft: captureDraft(remote.graph, preview) } as const);
}

export function resumeDraft(graph: Graph, result: Extract<ReturnType<typeof reconcileVersions>, { kind: 'resolved' }>) {
  const remote = result.originals.remote;
  const saved = read({ graph, draft: remote });
  const plan = graph.plans[saved.snapshot.actionId]!;
  const session = createEditSession(plan, saved.snapshot);
  const patch = inspectPatch(plan, saved.snapshot, read({ graph, draft: result.draft }).snapshot);
  if (!patch.ok) throw new TypeError('invalid resumed patch');
  if (patch.kind === 'patch') session.change(...patch.changes);
  return session;
}
