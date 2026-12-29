import { decodeRowKey } from '../form/row-address.ts';
import { fieldPath, groupFormEntries, validateGroupedFormFields, type FormFields } from '../form/fields.ts';
import { decodeUploadFields, type UploadFields } from '../form/uploads.ts';
import type { UploadedFile } from '../form/upload-capability.ts';
import { WireError, type FormEntry } from '../runtime/wire.ts';
import type { Fields, Node, Plan } from './graph.ts';

import type { Address, Issue } from './address.ts';
export { controlName as fieldName, type Address, type Issue } from './address.ts';
export function resolveField(fields: Fields, name: string) {
  return resolve(fields, name);
}

// Only canonical tokens are reused. Field paths still resolve against their own schema.
export function createFieldResolver(fields: Fields) {
  const rows = new Map<string, string>();
  return (name: string) => resolve(fields, name, rows);
}

function resolve(fields: Fields, name: string, rows?: Map<string, string>) {
  const address: Array<Address[number]> = [];
  let node: Node | undefined;
  for (const part of name.split('.')) {
    const match = /^([A-Za-z]\w*)(?:\{([^{}]+)\})?$/.exec(part);
    if (!match || !Object.hasOwn(fields, match[1]!)) return;
    node = fields[match[1]!]!;
    address.push({ field: match[1]! });
    if (node.type === 'collection') {
      const token = match[2] ?? '';
      let row = rows?.get(token);
      if (row === undefined) {
        row = decodeRowKey(token);
        if (!row) return;
        rows?.set(token, row);
      }
      address.push({ row });
      fields = node.fields;
    } else {
      if (match[2] !== undefined) return;
      fields = {};
    }
  }
  if (node && node.type !== 'collection') return { node, address };
}
interface Group {
  text: FormEntry[];
  files: Map<string, readonly UploadedFile[]>;
  rows: Map<string, Map<string, Group>>;
}
function group(): Group {
  return { text: [], files: new Map(), rows: new Map() };
}
function prepareGroup(fields: Fields) {
  const nodes = Object.entries(fields);
  const text: Record<string, FormFields[string]> = Object.create(null);
  const uploads: Record<string, UploadFields[string]> = Object.create(null);
  for (const [name, node] of nodes) {
    if (node.type === 'file') uploads[name] = node;
    else if (node.type !== 'collection') text[name] = node;
  }
  const declarations = Object.entries(text).map(([name, declaration]) => ({ name, declaration, path: fieldPath(name) }));
  return { nodes, text, uploads, declarations };
}

export function decode(
  plan: Plan,
  entries: readonly FormEntry[],
  files: ReadonlyMap<string, readonly UploadedFile[]> = new Map(),
) {
  const root = group();
  const lookup = createFieldResolver(plan.fields);
  const issues: Issue[] = [];
  function add(name: string, value: string | readonly UploadedFile[]) {
    const resolved = lookup(name);
    if (!resolved || (typeof value !== 'string') !== (resolved.node.type === 'file'))
      throw new WireError(400, 'UNKNOWN_FIELD');
    let target = root;
    let fields = plan.fields;
    for (let i = 0; i < resolved.address.length; i += 2) {
      const part = resolved.address[i]!;
      if (!('field' in part)) throw new WireError(400, 'INVALID_ADDRESS');
      const key = part.field;
      const node = fields[key]!;
      if (node.type === 'collection') {
        const id = resolved.address[i + 1]!;
        if (!('row' in id)) throw new WireError(400, 'INVALID_ROW');
        let rows = target.rows.get(key);
        if (!rows) target.rows.set(key, (rows = new Map()));
        let row = rows.get(id.row);
        if (!row) rows.set(id.row, (row = group()));
        if (rows.size > node.maxItems) throw new WireError(400, 'ROW_LIMIT');
        target = row;
        fields = node.fields;
      } else if (typeof value === 'string') target.text.push({ key, value });
      else target.files.set(key, value);
    }
  }
  for (const { key, value } of entries) add(key, value);
  for (const [name, selected] of files) add(name, selected);
  const layouts = new Map<Fields, ReturnType<typeof prepareGroup>>();
  let remaining = 32768;
  function visit(fields: Fields, current: Group, prefix: Address): Record<string, unknown> {
    const out: Record<string, unknown> = Object.create(null);
    let layout = layouts.get(fields);
    if (!layout) {
      layout = prepareGroup(fields);
      layouts.set(fields, layout);
    }
    for (const [field, node] of layout.nodes) {
      if (--remaining < 0) throw new WireError(413, 'NODE_LIMIT');
      if (node.type === 'collection') {
        const rows = current.rows.get(field) ?? new Map<string, Group>();
        if (rows.size < (node.minItems ?? 0)) issues.push({ address: [...prefix, { field }], code: 'MIN_ROWS' });
        out[field] = Object.freeze(
          Array.from(rows, ([row, child]) => {
            if (child.text.find((e) => e.key === node.key)?.value !== row) throw new WireError(400, 'ROW_KEY_MISMATCH');
            return visit(node.fields, child, [...prefix, { field }, { row }]);
          }),
        );
      }
    }
    const grouped = groupFormEntries(layout.text, current.text);
    const validation = validateGroupedFormFields(layout.declarations, grouped, {});
    const uploaded = decodeUploadFields(layout.uploads, current.files);
    for (const issue of [...uploaded.issues, ...(validation.ok ? [] : validation.issues)])
      issues.push({ address: issue.field ? [...prefix, { field: issue.field }] : prefix, code: issue.code });
    return Object.freeze(Object.assign(out, validation.ok ? validation.value : {}, uploaded.value));
  }
  return { value: visit(plan.fields, root, []), issues };
}
/** Map a Standard Schema path in the decoded input back to the submitted row key. */
export function issueAddress(
  fields: Fields,
  input: Record<string, unknown>,
  path?: readonly (PropertyKey | { key: PropertyKey })[],
): Address {
  const address: Array<Address[number]> = [];
  const parts = path?.map((p) => (typeof p === 'object' ? p.key : p)) ?? [];
  for (let i = 0; i < parts.length; i++) {
    const field = parts[i];
    if (typeof field !== 'string' || !Object.hasOwn(fields, field)) return [];
    const node = fields[field]!;
    address.push({ field });
    if (node.type === 'collection' && i + 1 < parts.length) {
      const key = parts[++i];
      const index = typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) ? Number(key) : key;
      const rows = input[field];
      if (!Array.isArray(rows) || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= rows.length) return [];
      const row = rows[index];
      if (typeof row?.[node.key] !== 'string') return [];
      address.push({ row: row[node.key] });
      input = row;
      fields = node.fields;
    } else if (i + 1 < parts.length) return node.type === 'array' ? address : [];
  }
  return address;
}
