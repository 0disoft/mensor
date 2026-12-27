import { extensions } from './extensions.ts';
import { resolveField } from '../v2/decode.ts';
import { keys, freeze } from '../v2/graph.ts';
import { type Change as Operation, applyPatch as changeEntries, replaceScalar } from '../v2/patch.ts';
import { encodeRowKey } from '../form/row-address.ts';
import { entrySizeFailure, type FormEntry } from '../runtime/wire.ts';
import { FormHttpError } from '../form/boundary.ts';
import { DEFAULT_MAX_BYTES } from '../contract/strict-json-data.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { copy, decode, token, type Plan } from './graph.ts';

export type Document = Readonly<{ documentId: string; epoch: string }>;
type Source = Document &
  Readonly<{ formId: string; actionId: string; contractDigest: string; documentScope: string }>;
export type Snapshot = Source &
  Readonly<{
    format: 'typehtml-snapshot/4';
    commit: number;
    entries: readonly FormEntry[];
    rows: Readonly<Record<string, string>>;
  }>;
export type Intent = Readonly<{
  opId: string;
  change: Operation;
  dependsOn: readonly string[];
  reads: readonly string[];
}>;
export type Change = Omit<Intent, 'reads'> &
  Readonly<{
    reads: Readonly<Record<string, readonly string[]>>;
    rows: Snapshot['rows'];
  }>;
export type Patch = Source &
  Readonly<{
    format: 'typehtml-patch/4';
    batchId: string;
    baseCommit: number;
    changes: readonly Change[];
  }>;
export type Draft = Readonly<{
  format: 'typehtml-draft/2';
  base: Snapshot;
  patch: Patch;
  extensions: Record<string, unknown>;
}>;

export function sourceOf(plan: Plan, doc: Document): Source {
  token(doc.documentId);
  token(doc.epoch);
  token(plan.documentScope);
  return {
    formId: plan.formId,
    actionId: plan.id,
    contractDigest: plan.digest,
    documentScope: plan.documentScope,
    documentId: doc.documentId,
    epoch: doc.epoch,
  };
}
function conflict(): never {
  throw new FormHttpError(409, 'EDIT_CONFLICT');
}
function prefixes(name: string) {
  return Array.from(name.matchAll(/\{[^{}]+\}/g), (m) => name.slice(0, m.index + m[0].length));
}
export function rowAddress(collection: string, key: string) {
  return collection + '{' + encodeRowKey(key) + '}';
}
export function rowPaths(entries: readonly FormEntry[]) {
  return new Set(entries.flatMap((e) => prefixes(e.key)));
}
function checkEntries(plan: Plan, entries: readonly FormEntry[]) {
  if (!Array.isArray(entries) || entries.length > plan.limits.maxEntries)
    throw new TypeError('invalid snapshot size');
  const enc = new TextEncoder();
  for (const entry of entries) {
    keys(entry, ['key', 'value']);
    const { key, value } = entry;
    if (
      typeof key !== 'string' ||
      typeof value !== 'string' ||
      value.includes('\0') ||
      entrySizeFailure(enc.encode(key).length, enc.encode(value).length, plan.limits)
    )
      throw new TypeError('invalid entry');
  }
}
export function checkSnapshot(plan: Plan, s: Snapshot) {
  keys(s, [
    'format',
    'formId',
    'actionId',
    'contractDigest',
    'documentScope',
    'documentId',
    'epoch',
    'commit',
    'entries',
    'rows',
  ]);
  if (
    s.format !== 'typehtml-snapshot/4' ||
    !Number.isSafeInteger(s.commit) ||
    s.commit < 0 ||
    Object.entries(sourceOf(plan, s)).some(([k, v]) => Reflect.get(s, k) !== v)
  )
    throw new TypeError('snapshot source mismatch');
  checkEntries(plan, s.entries);
  const paths = rowPaths(s.entries);
  if (paths.size !== keys(s.rows).length || new Set(Object.values(s.rows)).size !== paths.size)
    throw new TypeError('invalid row map');
  for (const path of paths) token(s.rows[path]);
  if (decode(plan, s.entries).issues.length) throw new TypeError('invalid document');
}
export function snapshot(plan: Plan, doc: Document, entries: readonly FormEntry[]): Snapshot {
  const rows = Object.fromEntries(Array.from(rowPaths(entries), (path) => [path, crypto.randomUUID()]));
  const result: Snapshot = copy({
    format: 'typehtml-snapshot/4',
    ...sourceOf(plan, doc),
    commit: 0,
    entries,
    rows,
  });
  checkSnapshot(plan, result);
  return result;
}

export function indexValues(entries: Snapshot['entries'], names: Iterable<string>): Map<string, readonly string[]> {
  const groups = new Map<string, string[]>();
  for (const name of names) groups.set(name, []);
  for (const entry of entries) groups.get(entry.key)?.push(entry.value);
  return groups;
}

function guards(plan: Plan, state: Snapshot, op: Operation, names: readonly string[]) {
  if (names.length > plan.limits.maxEntries) throw new TypeError('too many read preconditions');
  const paths = new Set([...prefixes(op.name), ...names.flatMap(prefixes)]);
  if ('row' in op) {
    if (op.op !== 'insert') paths.add(rowAddress(op.name, op.row));
    if ('before' in op && op.before !== undefined) paths.add(rowAddress(op.name, op.before));
  }
  const rows = Object.fromEntries(Array.from(paths, (path) => [path, state.rows[path] ?? conflict()]));
  for (const name of names)
    if (!resolveField(plan.fields, name)) throw new TypeError('unknown read target');
  const reads = names.length ? Object.fromEntries(indexValues(state.entries, names)) : {};
  return { rows, reads };
}

function advance(plan: Plan, state: Snapshot, op: Operation, opId: string): Snapshot {
  const draft = { revision: 'base', entries: state.entries };
  // The existing key and row generations were already checked. replaceScalar
  // validates the new value and preserves the unique entry's position.
  const replaced = replaceScalar(plan, draft, op);
  if (replaced) return { ...state, entries: replaced };
  const entries = changeEntries(plan, draft, 'base', [op]);
  checkEntries(plan, entries);
  const rows = { ...state.rows };
  if (op.op === 'remove') {
    const prefix = rowAddress(op.name, op.row);
    for (const path of Object.keys(rows)) if (path === prefix || path.startsWith(prefix + '.')) delete rows[path];
  } else if (op.op === 'insert') {
    rows[rowAddress(op.name, op.row)] = 'i:' + opId;
  }
  return { ...state, entries, rows };
}
function batchAdvance(base: Snapshot, changes: readonly Pick<Intent, 'change'>[]): typeof advance {
  if (changes.length < 2 || !changes.every(({ change }) => change.op === 'set')) return advance;
  const positions = new Map<string, number>();
  for (const [index, entry] of base.entries.entries())
    positions.set(entry.key, positions.has(entry.key) ? -1 : index);
  let entries: FormEntry[] | undefined;
  return (plan, state, op, opId) => {
    const index = positions.get(op.name);
    if (index !== undefined && index >= 0) {
      // Only a unique existing entry can be replaced without shifting any positions.
      const replacement = replaceScalar(plan, { revision: 'base', entries: [state.entries[index]!] }, op);
      if (replacement) {
        entries ??= state.entries.slice();
        entries[index] = replacement[0]!;
        return { ...state, entries };
      }
    }
    // An insertion or repeated field can invalidate every remaining position.
    positions.clear();
    return advance(plan, state, op, opId);
  };
}

export function patchEnvelope(plan: Plan, base: Snapshot, batchId: string, intents: readonly Intent[]): Patch {
  checkSnapshot(plan, base);
  token(batchId);
  if (!intents.length || intents.length > 256) throw new TypeError('invalid change count');
  let state = base;
  const step = batchAdvance(base, intents);
  const changes = intents.map(({ opId, change, dependsOn, reads }) => {
    token(opId);
    const guard = guards(plan, state, change, reads);
    state = step(plan, state, change, opId);
    return { opId, change, dependsOn, ...guard };
  });
  const patch: Patch = copy({
    format: 'typehtml-patch/4',
    ...sourceOf(plan, base),
    baseCommit: base.commit,
    batchId,
    changes,
  });
  checkPatch(plan, patch);
  return patch;
}
export function checkPatch(plan: Plan, patch: Patch) {
  keys(patch, [
    'format',
    'formId',
    'actionId',
    'contractDigest',
    'documentScope',
    'documentId',
    'epoch',
    'baseCommit',
    'batchId',
    'changes',
  ]);
  token(patch.batchId);
  if (
    patch.format !== 'typehtml-patch/4' ||
    !Number.isSafeInteger(patch.baseCommit) ||
    patch.baseCommit < 0 ||
    Object.entries(sourceOf(plan, patch)).some(([k, v]) => Reflect.get(patch, k) !== v) ||
    !Array.isArray(patch.changes) ||
    !patch.changes.length ||
    patch.changes.length > 256
  )
    throw new TypeError('invalid patch');
  const seen = new Set<string>();
  for (const op of patch.changes) {
    keys(op, ['opId', 'change', 'dependsOn', 'reads', 'rows']);
    token(op.opId);
    if (
      op.opId.length > 120 ||
      seen.has(op.opId) ||
      !Array.isArray(op.dependsOn) ||
      op.dependsOn.some((id: unknown) => typeof id !== 'string' || !seen.has(id)) ||
      new Set(op.dependsOn).size !== op.dependsOn.length
    )
      throw new TypeError('invalid operation order');
    seen.add(op.opId);
    keys(op.rows);
    keys(op.reads);
    keys(op.change);
  }
}
export function applyPatch(plan: Plan, base: Snapshot, patch: Patch): Snapshot {
  return applyChanges(plan, base, patch, false);
}

// Only the router can supply a previously published frozen base and a strictly
// decoded patch. Public callers always validate and copy their inputs.
export function applyChanges(plan: Plan, base: Snapshot, patch: Patch, published: boolean): Snapshot {
  if (!published) checkSnapshot(plan, base);
  checkPatch(plan, patch);
  if (base.documentId !== patch.documentId || base.epoch !== patch.epoch || base.commit !== patch.baseCommit)
    conflict();
  let state = base;
  const step = batchAdvance(base, patch.changes);
  for (const op of patch.changes) {
    const guard = guards(plan, state, op.change, Object.keys(op.reads));
    if (canonicalJson(guard) !== canonicalJson({ rows: op.rows, reads: op.reads })) conflict();
    state = step(plan, state, op.change, op.opId);
  }
  // Unchanged row-map identity means every operation replaced a unique scalar.
  // Existing entries are frozen and replacement strings came from strict JSON.
  if (
    published &&
    state.rows === base.rows &&
    new TextEncoder().encode(JSON.stringify(state)).length <= DEFAULT_MAX_BYTES
  )
    return freeze(state);
  return copy(state);
}
export function checkDraft(draft: Draft) {
  keys(draft, ['format', 'base', 'patch', 'extensions']);
  if (draft.format !== 'typehtml-draft/2') throw new TypeError('expected typehtml-draft/2');
  extensions(draft.extensions);
}
export function captureDraft(plan: Plan, base: Snapshot, patch: Patch): Draft {
  applyPatch(plan, base, patch);
  return copy({ format: 'typehtml-draft/2', base, patch, extensions: {} });
}
export function createEditSession(plan: Plan, initial: Snapshot) {
  checkSnapshot(plan, initial);
  let base = copy(initial);
  let pending: Patch | undefined;
  let staged: readonly Intent[] = Object.freeze([]);
  return {
    get plan() {
      return plan;
    },
    get staged() {
      return staged;
    },
    stage(intents: readonly Intent[]) {
      if (pending && intents.some((i) => pending?.changes.some((op) => op.opId === i.opId)))
        throw new TypeError('pending operation id reused');
      staged = copy(intents);
    },
    prepareNext(batchId: string) {
      if (pending) throw new Error('pending commit requires confirmation');
      pending = patchEnvelope(plan, base, batchId, staged);
      staged = Object.freeze([]);
      return pending;
    },
    getSnapshot: () => base,
    prepare(batchId: string, intents: readonly Intent[]) {
      if (pending) throw new Error('pending commit requires confirmation');
      if (staged.length) throw new Error('use prepareNext or clear staged edits first');
      pending = patchEnvelope(plan, base, batchId, intents);
      return pending;
    },
    commit(receipt: import('./store.ts').Receipt) {
      if (
        !pending ||
        receipt.format !== 'typehtml-receipt/4' ||
        canonicalJson(receipt.patch) !== canonicalJson(pending) ||
        receipt.commit !== base.commit + 1
      )
        conflict();
      const next = freeze({ ...applyPatch(plan, base, pending), commit: receipt.commit });
      checkSnapshot(plan, next);
      base = next;
      pending = undefined;
    },
    get pending() {
      return pending;
    },
  };
}
