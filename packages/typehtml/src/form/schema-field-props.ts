import { getFieldProps, type FieldPropsOptions, type HtmlAttributes } from './attributes.ts';
import type { RawFormValues } from './boundary.ts';
import type { DefinedSchemaForm } from './schema-form.ts';
import { getUploadFieldProps } from './upload-html.ts';
import { formFieldId, isFormRawSnapshot } from './state.ts';
import { getPreparedFormTransport, resolveTransportField, type PreparedFormTransport } from './transport.ts';
import { collectionFieldId, COLLECTION_LIMITS } from './collections.ts';

const rowKeysByRaw = new WeakMap<RawFormValues, WeakMap<PreparedFormTransport, Readonly<Record<string, string>>>>();
function stableRowKeys(transport: PreparedFormTransport, raw: RawFormValues): Readonly<Record<string, string>> {
  const cached = rowKeysByRaw.get(raw)?.get(transport);
  if (cached !== undefined) return cached;
  const counts = new Map<string, number>();
  const candidates: { name: string; key: string; identity: string }[] = [];
  // Snapshots contain submitted values only. Custom state may expose values via property access.
  const fields = isFormRawSnapshot(raw) ? Object.keys(raw).map((name) => resolveTransportField(transport, name)) : transport.fields;
  for (const field of fields) {
    if (field === null || field.row === undefined) continue;
    const { row, name } = field;
    if (row.member !== transport.collections[row.collection]!.rowKey) continue;
    const key = raw[name];
    if (typeof key !== 'string' || key.length === 0 || Array.from(key).length > COLLECTION_LIMITS.maxRowKeyLength) continue;
    const identity = JSON.stringify([row.collection, key]);
    counts.set(identity, (counts.get(identity) ?? 0) + 1);
    candidates.push({ name, key, identity });
  }
  const result: Record<string, string> = Object.create(null);
  for (const { name, key, identity } of candidates) if (counts.get(identity) === 1) result[name] = key;
  Object.freeze(result);
  if (Object.isFrozen(raw)) {
    let byTransport = rowKeysByRaw.get(raw);
    if (byTransport === undefined) { byTransport = new WeakMap(); rowKeysByRaw.set(raw, byTransport); }
    byTransport.set(transport, result);
  }
  return result;
}

/** Submitted stable keys keep labels/error links attached to the same row after reorder. */
export function getSchemaFieldId(form: DefinedSchemaForm, name: string, state?: FieldPropsOptions['state']): string {
  const transport = getPreparedFormTransport(form.fields, form.collections);
  const row = resolveTransportField(transport, name)?.row;
  if (row !== undefined) {
    const group = transport.collections[row.collection]!;
    const keyName = `${row.collection}[${row.index}].${group.rowKey}`;
    const key = state === undefined ? undefined : stableRowKeys(transport, state.rawValues)[keyName];
    if (key !== undefined) return collectionFieldId(row.collection, key, row.member);
  }
  return formFieldId(name);
}

/** Props use declared transport constraints, never vendor-schema introspection. */
export function getSchemaFieldProps(form: DefinedSchemaForm, name: string, options: FieldPropsOptions = {}): HtmlAttributes {
  if (Object.hasOwn(form.uploads, name)) return getUploadFieldProps(form, name, options);
  const normalized = resolveTransportField(getPreparedFormTransport(form.fields, form.collections), name);
  if (normalized === null) throw new TypeError(`unknown form field: ${name}`);
  const field = normalized.declaration;
  const id = options.id ?? getSchemaFieldId(form, name, options.state);
  const item = field.type === 'array' ? field.items : field;
  const control = options.control ?? field.control ?? (item.type === 'boolean' ? 'checkbox' : field.type === 'array' ? 'select' : 'text');
  if (field.type === 'array' && control === 'text') {
    const invalid = (options.state?.fieldErrors[name]?.length ?? 0) > 0;
    return Object.freeze({ id, name, type: 'text', 'aria-invalid': invalid ? 'true' : undefined,
      'aria-describedby': [options.describedBy, invalid ? `${id}-error` : undefined].filter(Boolean).join(' ') || undefined });
  }
  if (item.type === 'boolean') {
    const raw = options.state?.rawValues[name];
    const invalid = (options.state?.fieldErrors[name]?.length ?? 0) > 0;
    const describedBy = [options.describedBy, invalid ? `${id}-error` : undefined].filter(Boolean).join(' ');
    const value = options.optionValue ?? item.trueValue ?? 'on';
    return Object.freeze({ id, name, type: 'checkbox', value,
      checked: Array.isArray(raw) ? raw.includes(value) : raw === value,
      required: field.required === true && field.type !== 'array' || undefined,
      'aria-invalid': invalid ? 'true' : undefined, 'aria-describedby': describedBy || undefined });
  }
  const state = field.type === 'array' && options.state !== undefined && !['checkbox', 'radio'].includes(control)
    ? { ...options.state, rawValues: {} } : options.state;
  const optionValue = options.optionValue ?? (control === 'checkbox' || control === 'radio' ? String(item.const ?? item.enum?.[0] ?? 'on') : undefined);
  const props = getFieldProps({ type: 'object', additionalProperties: false, required: field.required ? [name] : [], properties: { [name]: item } }, name, { ...options, id, state, control, optionValue });
  return Object.freeze({ ...props, ...(field.type === 'array' && control === 'select' ? { multiple: true } : {}) });
}
