import { collectionFieldId, createCollectionRows, type CollectionRow, COLLECTION_LIMITS } from './collections.ts';
import type { RawFormValues } from './boundary.ts';
import type { FormCollectionName } from './helpers.ts';
import type { DefinedSchemaForm } from './schema-form.ts';
import { getSchemaFieldId } from './schema-field-props.ts';
import { createFormState, type FormState } from './state.ts';
import { getActiveTransportRows, getPreparedFormTransport, resolveTransportField, type PreparedFormTransport } from './transport.ts';

/** Host-owned row order and defaults, keyed by declared collection and member name. */
type RowDefaults = Readonly<Record<string, RawFormValues[string] | undefined>>;
export type NativeCollectionRows = Readonly<Record<string, readonly CollectionRow<RowDefaults>[] | undefined>>;

export type NativeCollectionKeyInput = Readonly<{ type: 'hidden'; name: string; value: string; id: string }>;

export interface PreparedNativeCollectionRow<Name extends string, Member extends string> {
  readonly index: number;
  readonly keyName: `${Name}[${number}].${string}`;
  readonly name: <Field extends Member>(member: Field) => `${Name}[${number}].${Field}`;
}

export interface PreparedNativeCollectionRows<Form extends DefinedSchemaForm = DefinedSchemaForm> {
  readonly state: FormState;
  /** Only recovered keys are hidden. Render an ordinary field for an absent entry. */
  readonly hiddenKeys: Readonly<Record<string, NativeCollectionKeyInput | undefined>>;
  readonly fieldId: (name: string) => string;
  readonly rows: <Name extends FormCollectionName<Form>>(collection: Name) =>
    readonly PreparedNativeCollectionRow<Name, Extract<keyof Form['collections'][Name]['fields'], string>>[];
}

interface SubmittedRow {
  readonly names: string[];
  readonly values: Record<string, RawFormValues[string]>;
}

/** Shared keyed restoration for custom SSR and the default native renderer. */
export function prepareNativeCollectionRows<const Form extends DefinedSchemaForm>(form: Form, state: FormState,
  rows: NativeCollectionRows,
): PreparedNativeCollectionRows<Form> {
  const transport = getPreparedFormTransport(form.fields, form.collections);
  const { state: restored, hiddenKeys } = restoreNativeRows(transport, state, rows);
  let active: ReturnType<typeof getActiveTransportRows> | undefined;
  return Object.freeze({
    state: restored,
    hiddenKeys,
    fieldId: (name: string) => getSchemaFieldId(form, name, restored),
    rows<Name extends FormCollectionName<Form>>(collection: Name) {
      const group = transport.collections[collection];
      if (group === undefined) throw new TypeError(`unknown form collection: ${collection}`);
      active ??= getActiveTransportRows(transport, Object.keys(restored.rawValues));
      return Object.freeze(active[collection]!.map((index) => {
        const name = <Member extends string>(member: Member): `${Name}[${number}].${Member}` => {
          if (!Object.hasOwn(group.fields, member)) throw new TypeError(`unknown collection member: ${member}`);
          return `${collection}[${index}].${member}`;
        };
        return Object.freeze({ index, keyName: name(group.rowKey), name });
      }));
    },
  });
}

function restoreNativeRows(transport: PreparedFormTransport, state: FormState, rows: NativeCollectionRows) {
  const raw = Object.assign(Object.create(null) as Record<string, RawFormValues[string]>, state.rawValues);
  const submitted = new Map<string, Map<number, SubmittedRow>>();
  for (const [name, value] of Object.entries(raw)) {
    const row = resolveTransportField(transport, name)?.row;
    if (row === undefined || !Object.hasOwn(rows, row.collection)) continue;
    let collection = submitted.get(row.collection);
    if (collection === undefined) { collection = new Map(); submitted.set(row.collection, collection); }
    let submittedRow = collection.get(row.index);
    if (submittedRow === undefined) {
      submittedRow = { names: [], values: Object.create(null) as SubmittedRow['values'] };
      collection.set(row.index, submittedRow);
    }
    submittedRow.names.push(name);
    submittedRow.values[row.member] = value;
  }
  const remaps = new Map<string, ReadonlyMap<number, number>>();
  const hiddenKeys = Object.create(null) as Record<string, NativeCollectionKeyInput>;
  for (const [collection, supplied] of Object.entries(rows)) {
    if (supplied === undefined) continue;
    const group = transport.collections[collection];
    if (group === undefined) throw new TypeError(`unknown form collection: ${collection}`);
    const ordered = createCollectionRows(supplied, group.maxItems);
    for (const row of ordered) {
      for (const member of Object.keys(row.value)) {
        if (!Object.hasOwn(group.fields, member) || member === group.rowKey) throw new TypeError(`invalid collection default: ${member}`);
      }
    }

    const previous = new Map<string, number>();
    const submittedRows = submitted.get(collection);
    for (const [index, { values }] of submittedRows ?? []) {
      const name = `${collection}[${index}].${group.rowKey}`;
      const key = values[group.rowKey];
      if (typeof key !== 'string' || key.length === 0 || Array.from(key).length > COLLECTION_LIMITS.maxRowKeyLength
          || previous.has(key) || (state.fieldErrors[name]?.length ?? 0) > 0) break;
      previous.set(key, index);
    }
    // Keep all submitted values and visible key errors if identity is ambiguous.
    if (previous.size !== (submittedRows?.size ?? 0)) continue;

    const remap = new Map<number, number>();
    for (const { names } of submittedRows?.values() ?? []) for (const name of names) delete raw[name];
    for (const [index, row] of ordered.entries()) {
      const oldIndex = previous.get(row.key);
      if (oldIndex !== undefined) remap.set(oldIndex, index);
      const values = oldIndex === undefined ? row.value : submittedRows!.get(oldIndex)!.values;
      // The transport validated these names and the host order is bounded by maxItems.
      const prefix = `${collection}[${index}].`;
      for (const [member, value] of Object.entries(values)) if (value !== undefined) raw[prefix + member] = value;
      const keyName = prefix + group.rowKey;
      raw[keyName] = row.key;
      hiddenKeys[keyName] = Object.freeze({
        type: 'hidden', name: keyName, value: row.key, id: collectionFieldId(collection, row.key, group.rowKey),
      });
    }
    remaps.set(collection, remap);
  }
  Object.freeze(hiddenKeys);
  if (remaps.size === 0) return { state, hiddenKeys };
  const issues = state.issues.map((issue) => {
    if (issue.field === null) return issue;
    const row = resolveTransportField(transport, issue.field)?.row;
    const remap = row === undefined ? undefined : remaps.get(row.collection);
    if (row === undefined || remap === undefined) return issue;
    const index = remap.get(row.index);
    return { ...issue, field: index === undefined ? null : `${row.collection}[${index}].${row.member}` };
  });
  return { state: createFormState(raw, issues, { locale: state.locale }), hiddenKeys };
}
