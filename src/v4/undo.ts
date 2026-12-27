import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeRowKey } from '../form/row-address.ts';
import { affected } from '../v2/dependencies.ts';
import { applyPatch as editEntries, type Change as Operation } from '../v2/patch.ts';
import {
  patchEnvelope,
  rowAddress,
  rowPaths,
  indexValues,
  checkPatch,
  type Change,
  type Patch,
  type Snapshot,
} from './edit.ts';
import type { Plan } from './graph.ts';
import type { RecordState } from './store.ts';

export type UndoReference = Readonly<{ commit: number; opId: string }>;
export type Inverse = Readonly<{ opId: string; changes: readonly Operation[] }>;

function keyOf(plan: Plan, name: string) {
  let fields = plan.fields;
  for (const part of name.split('.')) {
    const node = fields[part.split('{')[0]!];
    if (node?.type !== 'collection') throw new TypeError('unknown collection');
    if (!part.includes('{')) return node.key;
    fields = node.fields;
  }
  throw new TypeError('missing collection');
}
function rowKey(path: string) {
  const key = decodeRowKey(path.slice(path.lastIndexOf('{') + 1, -1));
  if (!key) throw new TypeError('invalid row path');
  return key;
}
function inverse(
  plan: Plan,
  entries: Snapshot['entries'],
  change: Operation,
  indexed?: Map<string, readonly string[]>,
): Operation[] {
  const { name } = change;
  if (!('row' in change)) {
    const values = indexed?.get(name) ?? entries.filter((e) => e.key === name).map((e) => e.value);
    indexed?.set(name, change.op === 'unset' ? [] : change.values);
    if (change.op === 'unset' ? !values.length : canonicalJson(values) === canonicalJson(change.values)) return [];
    return values.length ? [{ op: 'set', name, values }] : [{ op: 'unset', name }];
  }
  const { row } = change;
  if (change.op === 'insert') return [{ op: 'remove', name, row }];
  const target = rowAddress(name, row);
  const paths = [...rowPaths(entries)];
  const siblings = paths.filter((p) => p.slice(0, p.lastIndexOf('{')) === name);
  const next = siblings[siblings.indexOf(target) + 1];
  const anchor = next ? { before: rowKey(next) } : {};
  if (change.op === 'move') return change.before === anchor.before ? [] : [{ op: 'move', name, row, ...anchor }];
  // Parents precede children. Every restored row receives a new insertion ID.
  const restored: Operation[] = paths
    .filter((p) => p === target || p.startsWith(target + '.'))
    .map((path) => {
      const collection = path.slice(0, path.lastIndexOf('{'));
      const key = keyOf(plan, collection);
      const values = new Map<string, string[]>();
      for (const entry of entries) {
        if (!entry.key.startsWith(path + '.')) continue;
        const field = entry.key.slice(path.length + 1);
        if (field === key || field.includes('.')) continue;
        const list = values.get(field) ?? [];
        list.push(entry.value);
        values.set(field, list);
      }
      return {
        op: 'insert',
        name: collection,
        row: rowKey(path),
        values: Object.fromEntries(values),
        ...(path === target ? anchor : {}),
      };
    });
  // Nested inserts append to the entry list. Put the complete subtree back together.
  if (restored.length > 1) restored.push({ op: 'move', name, row, ...anchor });
  return restored;
}

export function captureInverses(plan: Plan, base: Snapshot, patch: Patch, fields: readonly string[]) {
  const inverses: Inverse[] = [];
  let entries = base.entries;
  // Value-only edits cannot change another field's prior values. Structural changes still need ordered replay.
  const indexed = patch.changes.length > 1 && patch.changes.every(({ change }) => !('row' in change))
    ? indexValues(entries, fields)
    : undefined;
  for (const [i, op] of patch.changes.entries()) {
    if (indexed ? indexed.has(op.change.name) : fields.includes(op.change.name)) {
      const changes = inverse(plan, entries, op.change, indexed);
      if (changes.length && changes.length <= 256) inverses.push({ opId: op.opId, changes });
    }
    if (!indexed && i + 1 < patch.changes.length)
      entries = editEntries(plan, { revision: 'base', entries }, 'base', [op.change]);
  }
  return inverses;
}

function dependent(plan: Plan, source: Change, later: Change) {
  const a = source.change,
    b = later.change;
  if (later.dependsOn.includes(source.opId) || a.name === b.name || Object.hasOwn(later.reads, a.name))
    return true;
  if ('row' in a && Object.hasOwn(later.rows, rowAddress(a.name, a.row))) return true;
  if ('row' in b && Object.hasOwn(source.rows, rowAddress(b.name, b.row))) return true;
  if (plan.action.binding) return true;
  return Object.values(plan.action.rules ?? {}).some(
    (deps) =>
      !deps.length ||
      (deps.some((d) => affected(d, a, plan.fields)) &&
        deps.some(
          (d) =>
            affected(d, b, plan.fields) ||
            Object.keys(later.reads).some((name) => affected(d, { op: 'unset', name }, plan.fields)),
        )),
  );
}

function newId() {
  const encoded = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  return 'u' + encoded.slice(0, -2).replaceAll('+', '-').replaceAll('/', '_');
}
export function compensation(
  plan: Plan,
  state: RecordState,
  ref: UndoReference,
  fields: readonly string[],
  submitted?: Patch,
) {
  const { history, floor, snapshot: head } = state;
  if (
    state.writer !== 'v4' ||
    ref.commit <= floor ||
    ref.commit > head.commit ||
    history.length !== head.commit - floor
  )
    return;
  const index = ref.commit - floor - 1;
  const record = history[index];
  const undo = record?.inverses?.find((item) => item.opId === ref.opId);
  const source = record?.receipt.patch.changes.find((op) => op.opId === ref.opId);
  if (!record || !source || !undo || !fields.includes(source.change.name) || record.compensates) return;
  for (let i = index; i < history.length; i++) {
    const entry = history[i];
    if (!entry || entry.receipt.commit !== floor + i + 1 || entry.compensates?.opId === ref.opId) return;
    const patch = entry.receipt.patch;
    checkPatch(plan, patch);
    if (patch.epoch !== head.epoch || patch.documentId !== head.documentId || patch.baseCommit !== floor + i)
      return;
    const start = i === index ? patch.changes.indexOf(source) + 1 : 0;
    if (patch.changes.slice(start).some((op) => dependent(plan, source, op))) return;
  }
  const ids = undo.changes.map((_, i) => submitted?.changes[i]?.opId ?? newId());
  return patchEnvelope(
    plan,
    head,
    submitted?.batchId ?? newId(),
    undo.changes.map((change, i) => ({
      opId: ids[i]!,
      change,
      reads: [],
      dependsOn: i ? [ids[i - 1]!] : [],
    })),
  );
}
