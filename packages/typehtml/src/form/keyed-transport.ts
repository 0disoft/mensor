import { WireError, type FormEntry, type FormEntryPolicy } from '../runtime/wire.ts';
import { recordRejectedField } from '../runtime/wire-rejection.ts';
import type { InputIssue } from '../runtime/input.ts';
import type { RawFormValues } from './boundary.ts';
import type { PreparedFormTransport } from './transport.ts';
import { ACTION_FIELD } from './action-selector.ts';
import { decodeRowKey, getKeyedRowOrderProps, keyedFieldName, rowOrderCollection, splitRowAddress } from './row-address.ts';

export function contractEntryPolicy(transport: PreparedFormTransport, uploads: readonly string[] = []): FormEntryPolicy {
  return {
    names: [...Object.keys(transport.fixedDeclarations), ...uploads, ACTION_FIELD],
    repeatable: transport.repeatable.filter(name => Object.hasOwn(transport.fixedDeclarations, name)),
    dynamic(name) {
      const group = rowOrderCollection(name);
      if (group !== undefined && Object.hasOwn(transport.collections, group)) return 'repeated';
      const row = splitRowAddress(name);
      const collection = row === undefined ? undefined : transport.collections[row.collection];
      if (row === undefined || collection === undefined || !Object.hasOwn(collection.fields, row.member)) return;
      return collection.fields[row.member]!.type === 'array' ? 'repeated' : 'scalar';
    },
  };
}

/** Resolve order before mapping names. Keys never create object paths. */
export function decodeKeyedEntries(transport: PreparedFormTransport, entries: readonly FormEntry[]) {
  const rows = new Map<string, Map<string, { index: number; key: string }>>();
  for (const { key: name, value: token } of entries) {
    const group = rowOrderCollection(name);
    if (group === undefined) continue;
    const declaration = transport.collections[group];
    const key = decodeRowKey(token);
    if (declaration === undefined || key === undefined) throw new WireError(400, 'INVALID_ROW_ORDER');
    const order = rows.get(group) ?? new Map();
    if (order.has(token)) throw new WireError(400, 'INVALID_ROW_ORDER');
    if (order.size >= declaration.maxItems) throw recordRejectedField(new WireError(400, 'INVALID_ROW_ORDER'), group);
    if (!rows.has(group)) rows.set(group, order);
    order.set(token, { index: order.size, key });
  }
  const seen = new Set<string>();
  const business: FormEntry[] = [];
  for (const { key: name, value } of entries) {
    if (rowOrderCollection(name) !== undefined) continue;
    const row = splitRowAddress(name);
    if (row === undefined) {
      if (transport.byName[name]?.row !== undefined) throw new WireError(400, 'INDEXED_ROW_ADDRESS');
      business.push({ key: name, value });
      continue;
    }
    const found = rows.get(row.collection)?.get(row.token);
    const declaration = transport.collections[row.collection];
    if (found === undefined || declaration === undefined || !Object.hasOwn(declaration.fields, row.member)) throw new WireError(400, 'INVALID_ROW_ADDRESS');
    const indexed = `${row.collection}[${found.index}].${row.member}`;
    if (row.member === declaration.rowKey) {
      if (value !== found.key) throw new WireError(400, 'ROW_KEY_MISMATCH');
      seen.add(indexed);
    }
    business.push({ key: indexed, value });
  }
  for (const [group, order] of rows) {
    const member = transport.collections[group]!.rowKey;
    for (const { index } of order.values()) {
      if (!seen.has(`${group}[${index}].${member}`)) throw new WireError(400, 'MISSING_ROW_KEY');
    }
  }
  let names: Map<string, string> | undefined;
  return { business, get names(): ReadonlyMap<string, string> {
    if (names === undefined) {
      names = new Map();
      // Only invalid responses and Doctor need stable names, including for omitted fields.
      for (const [group, order] of rows) {
        const fields = Object.keys(transport.collections[group]!.fields);
        for (const [token, { index }] of order) {
          const indexed = `${group}[${index}].`;
          const stable = `${group}{${token}}.`;
          for (const field of fields) names.set(indexed + field, stable + field);
        }
      }
    }
    return names;
  } };
}

export function stableInvalidState(raw: RawFormValues, issues: readonly InputIssue[], names: ReadonlyMap<string, string>) {
  return {
    raw: Object.fromEntries(Object.entries(raw).map(([name, value]) => [names.get(name) ?? name, value])),
    issues: issues.map(issue => issue.field === null ? issue : { ...issue, field: names.get(issue.field) ?? issue.field }),
  };
}

export function renderKeyedRows(transport: PreparedFormTransport, raw: RawFormValues, active: Readonly<Record<string, readonly number[]>>) {
  const order: FormEntry[] = [];
  const names = new Map<string, string>();
  for (const [group, indexes] of Object.entries(active)) {
    const declaration = transport.collections[group]!;
    const keys = new Set<string>();
    for (const [position, index] of indexes.entries()) {
      const key = raw[`${group}[${index}].${declaration.rowKey}`];
      if (index !== position || typeof key !== 'string' || keys.has(key)) throw new TypeError('rendered rows require contiguous positions and unique row keys');
      keys.add(key);
      const props = getKeyedRowOrderProps(group, key);
      order.push({ key: props.name, value: props.value });
      for (const field of Object.keys(declaration.fields)) names.set(`${group}[${index}].${field}`, keyedFieldName(group, key, field));
    }
  }
  return { order, names };
}
