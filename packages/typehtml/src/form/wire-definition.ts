import type { FormReadLimits } from '../runtime/wire.ts';
import { prepareFormOptions } from './form-options.ts';
import { prepareRichTransport } from './rich-transport.ts';
import type { FormFields } from './fields.ts';
import type { FormCollections, PreparedFormCollections } from './collections.ts';
import type { PreparedFormTransport } from './transport.ts';
import type { UploadFields } from './uploads.ts';
import type { MultipartLimits } from './multipart-limits.ts';

export const WIRE_FORM_FORMAT = 'typehtml-wire-form/1';

export interface WireFormDefinition {
  readonly format?: typeof WIRE_FORM_FORMAT;
  readonly id: string;
  readonly path: string;
  readonly fields: FormFields;
  readonly collections?: FormCollections;
  readonly uploads?: UploadFields;
  readonly multipart?: Partial<MultipartLimits>;
  readonly limits?: Partial<FormReadLimits>;
  readonly protocol?: Readonly<{ requestKey: 'required' }>;
}

export interface DefinedWireForm<Fields extends FormFields = FormFields, Collections extends FormCollections = FormCollections, Uploads extends UploadFields = UploadFields> {
  readonly id: string;
  readonly path: string;
  readonly definition: Omit<WireFormDefinition, 'collections' | 'uploads'> & Readonly<{
    format: typeof WIRE_FORM_FORMAT;
    fields: Fields;
    collections?: Collections;
    uploads?: Uploads;
    limits: Required<FormReadLimits>;
    multipart?: MultipartLimits;
  }>;
  readonly prepared: PreparedFormTransport;
  readonly behaviorSha256: string;
}

const ownedWireTransport = new WeakMap<DefinedWireForm, ReturnType<typeof prepareRichTransport>>();

/** Only objects created by this module can supply a reusable transport. */
export function getOwnedWireTransport(form: DefinedWireForm): ReturnType<typeof prepareRichTransport> | undefined {
  return ownedWireTransport.get(form);
}

/** Inspect descriptors before reading configuration, including top-level options. */
export function assertJsonData(value: unknown, ancestors = new Set<object>(), depth = 0): void {
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return;
  if (typeof value !== 'object' || depth > 32) throw new TypeError('wire manifest must contain plain JSON data');
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== (array ? Array.prototype : Object.prototype)) throw new TypeError('wire manifest must contain plain objects');
  if (ancestors.has(value)) throw new TypeError('wire manifest must not contain cycles');
  ancestors.add(value);
  try {
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') throw new TypeError('wire manifest must not contain symbol keys');
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in descriptor) || (!descriptor.enumerable && !(array && key === 'length'))) throw new TypeError('wire manifest must contain enumerable data properties');
      assertJsonData(descriptor.value, ancestors, depth + 1);
    }
  } finally { ancestors.delete(value); }
}

export function freezeData<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeData(child);
    Object.freeze(value);
  }
  return value;
}

export function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  return value as Record<string, unknown>;
}

export function collectionDefinitions(collections: PreparedFormCollections): FormCollections {
  const definitions: Record<string, FormCollections[string]> = Object.create(null);
  for (const [name, group] of Object.entries(collections)) {
    definitions[name] = { ...(group.minItems === undefined ? {} : { minItems: group.minItems }), maxItems: group.maxItems, rowKey: group.rowKey, fields: group.fields };
  }
  return definitions;
}

export function compileWireDefinition(definition: WireFormDefinition) {
  assertJsonData(definition);
  const data = record(definition, 'wire manifest');
  for (const key of Object.keys(data)) if (!['format', 'id', 'path', 'fields', 'collections', 'uploads', 'multipart', 'limits', 'protocol'].includes(key)) throw new TypeError(`unknown wire manifest option: ${key}`);
  if (data.format !== undefined && data.format !== WIRE_FORM_FORMAT) throw new TypeError('unsupported wire manifest format');
  const rich = prepareRichTransport(definition, 'uploads require explicit multipart limits');
  const { transport: prepared, uploads, multipart } = rich;
  const base = prepareFormOptions(definition);
  const normalized = freezeData({
    format: WIRE_FORM_FORMAT, id: base.id, path: base.path, fields: prepared.fixedDeclarations,
    ...(Object.keys(prepared.collections).length === 0 ? {} : { collections: collectionDefinitions(prepared.collections) }),
    limits: base.limits,
    ...(Object.keys(uploads).length === 0 ? {} : { uploads }),
    ...(multipart === undefined ? {} : { multipart }),
    ...(base.protocol === undefined ? {} : { protocol: base.protocol }),
  } as const);
  return { definition: normalized, rich: Object.freeze(rich) };
}

/** Apply a validated contract action address to an immutable wire draft. */
export function wireAtAddress(draft: ReturnType<typeof compileWireDefinition>, id: string, path: string): ReturnType<typeof compileWireDefinition> {
  if (draft.definition.id === id && draft.definition.path === path) return draft;
  return { definition: Object.freeze({ ...draft.definition, id, path }), rich: draft.rich };
}

export function finishWireDefinition(draft: ReturnType<typeof compileWireDefinition>, behaviorSha256: string): DefinedWireForm {
  const { definition, rich } = draft;
  const form = Object.freeze({ id: definition.id, path: definition.path, definition, prepared: rich.transport, behaviorSha256 });
  ownedWireTransport.set(form, rich);
  return form;
}
