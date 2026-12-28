import { decision, mergeOrder } from './merge.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import { WireError, type FormEntry } from '../runtime/wire.ts';
import { FormHttpError } from '../form/boundary.ts';
import { resolveField } from './decode.ts';
import { keys, freeze, type Plan } from './graph.ts';
import { encodeRowKey, decodeRowKey } from '../form/row-address.ts';

import { EntryList, prefixes } from './entry-list.ts';
export interface Snapshot {
  readonly validatedDigest?: string;
  readonly revision: string;
  readonly entries: readonly FormEntry[];
}
export type Change =
  | { op: 'set'; name: string; values: readonly string[] }
  | { op: 'unset'; name: string }
  | { op: 'insert'; name: string; row: string; values: Readonly<Record<string, readonly string[]>>; before?: string }
  | { op: 'move'; name: string; row: string; before?: string }
  | { op: 'remove'; name: string; row: string };

function conflict(): never {
  throw new FormHttpError(409, 'REVISION_CONFLICT');
}
function invalid(): never {
  throw new WireError(400, 'INVALID_PATCH');
}
function collection(plan: Plan, name: string) {
  let fields = plan.fields;
  const parts = name.split('.');
  const last = parts.pop()!;
  for (const item of parts) {
    const match = /^(\w+)\{([^{}]+)\}$/.exec(item);
    if (!match || !decodeRowKey(match[2]!)) return;
    const child = fields[match[1]!];
    if (child?.type !== 'collection') return;
    fields = child.fields;
  }
  const node = fields[last];
  return node?.type === 'collection' ? node : undefined;
}
function checkedEntry(plan: Plan, key: string, value: string) {
  if (
    typeof value !== 'string' ||
    value.includes('\0') ||
    new TextEncoder().encode(value).length > plan.limits.maxValueBytes
  ) invalid();
  return { key, value };
}

function patchValues(plan: Plan, key: string, list: readonly string[]) {
  const field = resolveField(plan.fields, key);
  if (!field || !Array.isArray(list) || !list.length || (list.length > 1 && field.node.type !== 'array')) invalid();
  return list.map(value => checkedEntry(plan, key, value));
}

// Only session-owned entries are frozen. A unique replacement cannot change row order.
export function replaceScalar(plan: Plan, draft: Snapshot, change: Change) {
  if (change?.op !== 'set') return;
  const { name, values } = change;
  if (typeof name !== 'string' || !Array.isArray(values) || values.length !== 1) return;
  keys(change, ['op', 'name', 'values']);
  const field = resolveField(plan.fields, name);
  if (!field || field.node.type === 'array' || field.node.type === 'file') return;
  const entries = draft.entries;
  let index = -1;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i]!.key !== name) continue;
    if (index !== -1) return;
    index = i;
  }
  if (index === -1) return;
  if (entries.length > plan.limits.maxEntries) invalid();
  const entry = checkedEntry(plan, name, values[0]);
  const next = entries.slice();
  next[index] = Object.freeze(entry);
  return Object.freeze(next);
}

export function applyPatch(plan: Plan, base: Snapshot, revision: string, changes: readonly Change[]) {
  if (!revision || base.revision !== revision) conflict();
  if (!Array.isArray(changes) || !changes.length || changes.length > 256) invalid();
  const entries = new EntryList(base.entries);
  for (const change of changes) {
    const { op, name } = change;
    if (typeof name !== 'string') invalid();
    if (op === 'set' || op === 'unset') {
      keys(change, op === 'set' ? ['op', 'name', 'values'] : ['op', 'name']);
      if (!resolveField(plan.fields, name)) invalid();
      entries.replace(name, op === 'set' ? patchValues(plan, name, change.values) : []);
    } else {
      if (op !== 'insert' && op !== 'move' && op !== 'remove') invalid();
      keys(change, [
        'op',
        'name',
        'row',
        ...(op === 'insert' ? ['values'] : []),
        ...(op !== 'remove' ? ['before'] : []),
      ]);
      const group = collection(plan, name);
      if (!group) invalid();
      const prefix = name + '{' + encodeRowKey(change.row) + '}.';
      let selected: FormEntry[];
      if (op === 'insert') {
        if (entries.has(prefix)) conflict();
        selected = [{ key: prefix + group.key, value: change.row }];
        for (const k of keys(change.values)) {
          if (k === group.key || !Object.hasOwn(group.fields, k)) invalid();
          selected.push(...patchValues(plan, prefix + k, change.values[k]!));
        }
      } else {
        selected = entries.remove(prefix);
        if (!selected.length) conflict();
      }
      if (op !== 'remove') {
        const before = change.before === undefined ? undefined : name + '{' + encodeRowKey(change.before) + '}.';
        const anchor = before === undefined ? undefined : entries.head(before);
        if (before !== undefined && !anchor) conflict();
        entries.insert(selected, anchor);
      }
    }
    if (entries.length > plan.limits.maxEntries) invalid();
  }
  return entries.array();
}
export function parsePatch(text: string): readonly Change[] {
  try {
    return freeze(decodeStrictJson(text, { integerOnly: true }) as unknown as Change[]);
  } catch {
    return invalid();
  }
}
export function mergeEdits(submitted: Snapshot, current: Snapshot, server: Snapshot) {
  if (submitted.revision !== current.revision) conflict();
  const map = (s: Snapshot) => {
    const values = new Map<string, string[]>();
    for (const { key, value } of s.entries) {
      if (!values.has(key)) values.set(key, []);
      values.get(key)!.push(value);
    }
    return values;
  };
  const [a, b, c] = [map(submitted), map(current), map(server)] as const;
  const conflicts: string[] = [];
  const entries: FormEntry[] = [];
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  // Resolve a delete/edit collision as a whole row, keeping the local side for review.
  const rows = (values: Map<string, string[]>) => {
    const set = new Set<string>();
    for (const key of values.keys()) for (const p of prefixes(key)) set.add(p);
    return set;
  };
  const originalRows = rows(a),
    localRows = rows(b),
    serverRows = rows(c);
  const preserved = new Set<string>();
  const inserted = new Set<string>();
  for (const name of new Set([...a.keys(), ...b.keys(), ...c.keys()])) {
    for (const prefix of prefixes(name)) {
      if (!originalRows.has(prefix)) {
        // Independently created rows have no shared field baseline.
        if (localRows.has(prefix) && serverRows.has(prefix) && !same(b.get(name), c.get(name))) inserted.add(prefix);
        break;
      }
      if (localRows.has(prefix) === serverRows.has(prefix)) continue;
      const survivor = localRows.has(prefix) ? b : c;
      if (!same(a.get(name), survivor.get(name))) preserved.add(prefix);
    }
  }
  const byCollection = (rows: Set<string>) => {
    const groups = new Map<string, string[]>();
    for (const row of rows) {
      const name = row.slice(0, row.lastIndexOf('{'));
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name)!.push(row);
    }
    return groups;
  };
  const original = byCollection(originalRows);
  const local = byCollection(localRows);
  const remote = byCollection(serverRows);
  // A reorder inside a deleted parent changes no individual field values.
  for (const [name, order] of original) {
    for (const prefix of prefixes(name)) {
      if (localRows.has(prefix) === serverRows.has(prefix)) continue;
      const survivor = localRows.has(prefix) ? local : remote;
      if (!same(order, survivor.get(name))) preserved.add(prefix);
    }
  }
  for (const prefix of inserted) conflicts.push(prefix.slice(0, -1));
  for (const prefix of preserved) conflicts.push(prefix.slice(0, -1));
  const order = same([...a.keys()], [...b.keys()]) ? [...c.keys(), ...b.keys()] : [...b.keys(), ...c.keys()];
  for (const key of new Set(order)) {
    if (inserted.size && prefixes(key).some((prefix) => inserted.has(prefix))) {
      for (const value of b.get(key) ?? []) entries.push({ key, value });
      continue;
    }
    const edited =
      !same(a.get(key), b.get(key)) || (preserved.size > 0 && prefixes(key).some((prefix) => preserved.has(prefix)));
    if (
      edited &&
      (decision(a.get(key), b.get(key), c.get(key)) === 'conflict' ||
        (same(a.get(key), b.get(key)) && !same(a.get(key), c.get(key))))
    )
      conflicts.push(key);
    for (const value of (edited ? b : c).get(key) ?? []) entries.push({ key, value });
  }
  // Compare the order of shared rows separately from insertions and deletions.
  // A value-only edit can keep a server-deleted row that needs its local anchor.
  if (preserved.size || !same([...a.keys()], [...b.keys()])) {
    const changed = new Map<string, string[]>();
    for (const [name, rows] of remote) {
      const edited = local.get(name) ?? [];
      changed.set(
        name,
        mergeOrder(
          original.get(name) ?? [],
          edited,
          rows,
          () => {
            conflicts.push(name + '#order');
            return 'local';
          },
          true,
        ),
      );
    }
    const slots = new Map<string, number[]>();
    entries.forEach(({ key }, index) => {
      for (const row of prefixes(key)) {
        const name = row.slice(0, row.lastIndexOf('{'));
        if (!changed.has(name)) continue;
        if (!slots.has(name)) slots.set(name, []);
        slots.get(name)!.push(index);
      }
    });
    // A child's slots remain valid until its parent is reordered.
    for (const [name, positions] of [...slots].reverse()) {
      const members = new Map<string, FormEntry[]>();
      for (const index of positions) {
        const entry = entries[index]!;
        const row = entry.key.slice(0, entry.key.indexOf('}.', name.length) + 2);
        if (!members.has(row)) members.set(row, []);
        members.get(row)!.push(entry);
      }
      const target = changed.get(name)!.filter((row) => members.has(row));
      if (members.size !== target.length || same([...members.keys()], target)) continue;
      let i = 0;
      for (const row of target) {
        for (const entry of members.get(row)!) entries[positions[i++]!] = entry;
      }
    }
  }
  return { entries, revision: server.revision, conflicts };
}
