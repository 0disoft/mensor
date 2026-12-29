import type { FormCollection, FormCollections } from './collections.ts';
import type { FormField, FormFields } from './fields.ts';
import { uploadCountBounds, type UploadField, type UploadFields } from './uploads.ts';
import type { DefinedWireForm } from './wire-manifest.ts';

export interface FormActionValidation {
  /** Require submission of these fixed fields. Strings must also be nonempty. */
  readonly requiredFields?: readonly string[];
  /** Require at least one selected file for each named upload. */
  readonly requiredUploads?: readonly string[];
  /** Tighten the shared minimum without increasing transport capacity. */
  readonly minFiles?: Readonly<Record<string, number>>;
  /** Override the shared minimum for the named collections. */
  readonly minRows?: Readonly<Record<string, number>>;
  /** Require these declared members for every active row of each named collection. */
  readonly requiredRowFields?: Readonly<Record<string, readonly string[]>>;
}

type RequiredField<F extends FormField> = F extends { readonly type: 'string' }
  ? Omit<F, 'required' | 'minLength'> & Readonly<{ required: true; minLength: number }>
  : Omit<F, 'required'> & Readonly<{ required: true }>;
type RequiredList<A> = A extends { readonly validation: { readonly requiredFields: infer List extends readonly string[] } } ? List : undefined;
type TuplePositions<List> = Extract<keyof List, `${number}`>;
type GuaranteedAtPosition<List, Name> = {
  [Index in TuplePositions<List>]: List[Index] extends Name ? true : never;
}[TuplePositions<List>];
type Rules<A> = A extends { readonly validation?: infer V extends FormActionValidation } ? V : never;
type CanOmit<List, Name> = List extends readonly string[]
  ? true extends GuaranteedAtPosition<List, Name> ? never : true
  : true;
type RequireSelectedFields<F extends FormFields, Possible, Declared> = {
  [Name in keyof F]: Name extends Extract<Possible, readonly string[]>[number]
    ? true extends CanOmit<Declared, Name> ? F[Name] | RequiredField<F[Name]> : RequiredField<F[Name]>
    : F[Name];
};

export type ActionFields<F extends FormFields, A> = A extends unknown
  ? RequireSelectedFields<F, Rules<A>['requiredFields'], RequiredList<A>>
  : never;

type MemberList<Map, Key extends PropertyKey> = Map extends unknown ? Key extends keyof Map ? Map[Key] : undefined : never;
type DeclaredRowMap<A> = A extends { readonly validation: { readonly requiredRowFields: infer Map } } ? Map : undefined;
// An index signature allows a group to be absent even if its value type is a literal tuple.
type DeclaredEntry<Map, Key extends PropertyKey> = Map extends unknown
  ? string extends keyof Map ? undefined : Map extends Readonly<Record<Key, infer List>> ? List : undefined
  : never;
type WithMembers<Group extends FormCollection, Possible, Declared> =
  [Extract<Possible, readonly string[]>[number]] extends [never] ? Group
    : Omit<Group, 'fields'> & Pick<FormCollection, 'minItems'> & Pick<Group, 'maxItems' | 'rowKey'> & Readonly<{ fields: RequireSelectedFields<Group['fields'], Possible, Declared> }>;
type WithMinimum<Group extends FormCollection, A, Name> = Rules<A> extends never ? Group
  : Name extends keyof NonNullable<Rules<A>['minRows']> ? Pick<Group, 'maxItems' | 'rowKey' | 'fields'> & Readonly<{ minItems?: number }> : Group;

export type ActionCollections<C extends FormCollections, A> = A extends unknown ? {
  [Name in keyof C]: WithMinimum<WithMembers<C[Name],
    MemberList<Rules<A>['requiredRowFields'], Name>, DeclaredEntry<DeclaredRowMap<A>, Name>>, A, Name>;
} : never;

type RequiredUploadList<A> = A extends { readonly validation: { readonly requiredUploads: infer List } } ? List : undefined;
type FileCounts<A> = A extends { readonly validation: { readonly minFiles: infer Counts } } ? Counts : undefined;
type WithFileCount<F extends UploadField, A, Name extends PropertyKey> =
  Name extends keyof NonNullable<Rules<A>['minFiles']>
    ? DeclaredEntry<FileCounts<A>, Name> extends infer N
      ? [N] extends [number] ? Omit<F, 'minFiles'> & Readonly<{ minFiles: N }>
        : Omit<F, 'minFiles'> & Readonly<{ minFiles?: number }>
      : never
    : F;
type RequireUpload<F, A, Name> = Name extends Extract<Rules<A>['requiredUploads'], readonly string[]>[number]
  ? true extends CanOmit<RequiredUploadList<A>, Name>
    ? F extends { readonly required: true } ? F : Omit<F, 'required'> & Readonly<{ required?: boolean }>
    : Omit<F, 'required'> & Readonly<{ required: true }>
  : F;
export type ActionUploads<U extends UploadFields, A> = A extends unknown ? Rules<A> extends never ? U : {
  [Name in keyof U]: U[Name] extends infer F ? F extends UploadField ? RequireUpload<WithFileCount<F, A, Name>, A, Name> : never : never;
} : never;

function requireDeclaredFields(shared: FormFields, selection: unknown, label: string, scope: 'fixed' | 'member') {
  if (!Array.isArray(selection)) throw new TypeError(`${label} must be a list of ${scope} field names`);
  const fields = { ...shared };
  const names = new Set<string>();
  for (const name of selection) {
    if (typeof name !== 'string' || !Object.hasOwn(shared, name) || names.has(name)) {
      throw new TypeError(`${label} must contain distinct declared ${scope} field names`);
    }
    names.add(name);
    const field = shared[name]!;
    if (field.type === 'string') {
      if (field.maxLength === 0 || field.const === '' || field.enum?.every(value => value === '')) {
        throw new TypeError(`required field ${name} cannot accept a nonempty string`);
      }
      fields[name] = { ...field, required: true, minLength: Math.max(1, field.minLength ?? 0) };
    } else {
      if (field.type === 'array' && field.maxItems === 0) throw new TypeError(`required field ${name} cannot accept an item`);
      fields[name] = { ...field, required: true };
    }
  }
  return { fields, names: [...names].sort() };
}

type TransportValidation = Pick<DefinedWireForm['definition'], 'fields' | 'collections' | 'uploads'>;

function compileUploadRules(shared: DefinedWireForm['definition'], { requiredUploads, minFiles }: FormActionValidation, secondary: boolean) {
  if (requiredUploads === undefined && minFiles === undefined) return shared.uploads;
  const uploads = { ...shared.uploads };
  if (requiredUploads !== undefined) {
    if (!Array.isArray(requiredUploads) || new Set(requiredUploads).size !== requiredUploads.length) {
      throw new TypeError('requiredUploads must list distinct upload names');
    }
    for (const name of requiredUploads) {
      if (typeof name !== 'string' || !Object.hasOwn(uploads, name)) throw new TypeError('requiredUploads must name declared uploads');
      uploads[name] = { ...uploads[name], required: true };
    }
  }
  if (minFiles !== undefined) {
    if (minFiles === null || typeof minFiles !== 'object' || Array.isArray(minFiles)) throw new TypeError('minFiles must map uploads to minimum counts');
    for (const [name, count] of Object.entries(minFiles)) {
      if (!Object.hasOwn(uploads, name) || !Number.isSafeInteger(count) || count < (uploads[name]!.minFiles ?? 0)) {
        throw new TypeError('minFiles must name declared uploads and preserve shared minimum counts');
      }
      uploads[name] = { ...uploads[name], minFiles: count };
    }
  }
  let total = 0;
  for (const [name, field] of Object.entries(uploads)) {
    const { min, max } = uploadCountBounds(field);
    if (min > max) throw new TypeError('action upload minimum exceeds the declared maximum for ' + name);
    total += min;
  }
  if (shared.multipart && total > shared.multipart.maxFiles) throw new TypeError('action upload minimum exceeds multipart maxFiles');
  const protocolParts = 1 + Number(secondary) + Number(shared.protocol?.requestKey === 'required');
  if (shared.multipart && total + protocolParts > Math.min(shared.multipart.maxParts, shared.limits.maxEntries)) {
    throw new TypeError('action upload minimum and protocol fields exceed the shared part or entry limit');
  }
  return uploads;
}

/** Compile only validation bounds. Names, codecs, capacity and request limits come from the shared wire. */
export function compileActionValidation(validation: FormActionValidation, shared: DefinedWireForm['definition'], secondary: boolean): {
  readonly declaration: FormActionValidation;
  readonly transport: TransportValidation;
} {
  if (validation === null || typeof validation !== 'object' || Array.isArray(validation) ||
      Object.keys(validation).some(key => !['requiredFields', 'minRows', 'requiredRowFields', 'requiredUploads', 'minFiles'].includes(key))) {
    throw new TypeError('invalid action validation');
  }

  const { requiredFields, minRows, requiredRowFields, requiredUploads, minFiles } = validation;
  const uploads = compileUploadRules(shared, validation, secondary);
  const fixed = requiredFields === undefined ? undefined : requireDeclaredFields(shared.fields, requiredFields, 'requiredFields', 'fixed');
  const collections = { ...shared.collections };
  if (minRows !== undefined) {
    if (minRows === null || typeof minRows !== 'object' || Array.isArray(minRows)) throw new TypeError('minRows must map collections to minimum counts');
    for (const [name, count] of Object.entries(minRows)) {
      const group = Object.hasOwn(collections, name) ? collections[name]! : undefined;
      if (group === undefined || !Number.isSafeInteger(count) || count < 0 || count > group.maxItems) {
        throw new TypeError('minRows must specify counts between zero and the declared collection maximum');
      }
      collections[name] = { ...group, minItems: count };
    }
  }
  const requiredRows: Record<string, readonly string[]> = Object.create(null);
  if (requiredRowFields !== undefined) {
    if (requiredRowFields === null || typeof requiredRowFields !== 'object' || Array.isArray(requiredRowFields)) {
      throw new TypeError('requiredRowFields must map collections to member field lists');
    }
    for (const [name, selection] of Object.entries(requiredRowFields)) {
      const group = Object.hasOwn(collections, name) ? collections[name]! : undefined;
      if (group === undefined) throw new TypeError(`requiredRowFields must name a declared collection: ${name}`);
      const { fields, names } = requireDeclaredFields(group.fields, selection, `requiredRowFields.${name}`, 'member');
      collections[name] = { ...group, fields };
      requiredRows[name] = names;
    }
  }

  return {
    declaration: { ...(fixed === undefined ? {} : { requiredFields: fixed.names }),
      ...(requiredUploads === undefined ? {} : { requiredUploads: [...requiredUploads].sort() }),
      ...(minFiles === undefined ? {} : { minFiles }),
      ...(minRows === undefined ? {} : { minRows }),
      ...(requiredRowFields === undefined ? {} : { requiredRowFields: requiredRows }),
    },
    transport: { fields: fixed?.fields ?? shared.fields, ...(uploads === undefined ? {} : { uploads }), ...(shared.collections === undefined ? {} : { collections }) },
  };
}
