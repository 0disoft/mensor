import { actionSuffix, v2Protocol } from '../form/action-protocol.ts';
import { acceptsDependency } from './dependencies.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import { validateObjectSchema } from '../contract/schema-validation.ts';
import type { ObjectSchema } from '../contract/types.ts';
import { sha256Utf8 } from '../runtime/fetch-crypto.ts';
import type { FormReadLimits } from '../runtime/wire.ts';
import { prepareFormLimits, validateFormAddress } from '../form/form-options.ts';
import { fieldPath, prepareFields, type FormField } from '../form/fields.ts';
import { prepareUploadFields, type UploadField } from '../form/uploads.ts';
import { prepareMultipartLimits, type MultipartLimits } from '../form/multipart-limits.ts';
import type { UploadedFile } from '../form/upload-capability.ts';

export type Fields = { readonly [name: string]: Node };
export type Collection = {
  readonly type: 'collection';
  readonly key: string;
  readonly fields: Fields;
  readonly maxItems: number;
  readonly minItems?: number;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
  readonly rowFiles?: number;
  readonly rowBytes?: number;
};
export type Node = FormField | Collection | ({ readonly type: 'file' } & UploadField);
export interface Action {
  readonly ruleReuse?: { readonly version: string; readonly preserved: readonly string[] };
  readonly rules?: Readonly<Record<string, readonly string[]>>;
  readonly label?: string;
  readonly formNoValidate?: boolean;
  readonly patch?: boolean;
  readonly input?: readonly string[];
  readonly from?: readonly (string | null)[];
  readonly path: string;
  readonly fields?: Fields;
  readonly output: ObjectSchema | 'opaque';
  readonly limits?: Partial<FormReadLimits>;
  readonly multipart?: Partial<MultipartLimits>;
  readonly requestKey?: boolean;
  readonly binding?: string;
}
export interface Definition {
  readonly format: 'typehtml-form/3';
  readonly id: string;
  readonly fields: Fields;
  readonly actions: Readonly<Record<string, Action>>;
}
type Value<N> = N extends { type: 'integer' }
  ? number
  : N extends { type: 'boolean' }
    ? boolean
    : N extends { type: 'file' }
      ? N extends { multiple: true }
        ? readonly UploadedFile[]
        : UploadedFile
      : N extends { type: 'array'; items: infer I }
        ? readonly Value<I>[]
        : N extends Collection
          ? readonly Input<N['fields']>[]
          : string;
export type Input<F extends Fields> = {
  readonly [K in keyof F]:
    | Value<F[K]>
    | (F[K] extends { required: true } | { type: 'array' | 'boolean' | 'collection' } | { multiple: true }
        ? never
        : undefined);
};
export interface Plan {
  readonly id: string;
  readonly url: string;
  readonly digest: string;
  readonly fields: Fields;
  readonly action: Action;
  readonly limits: FormReadLimits;
  readonly multipart?: MultipartLimits;
}
export interface Graph<D extends Definition = Definition> {
  readonly format: 'typehtml-compiled-form/1';
  readonly definition: D;
  readonly digest: string;
  readonly plans: Readonly<Record<string, Plan>>;
}
export function freeze<T>(data: T): T {
  if (data && typeof data === 'object' && !Object.isFrozen(data)) {
    for (const child of Object.values(data)) freeze(child);
    Object.freeze(data);
  }
  return data;
}
export const hash = (data: unknown) => sha256Utf8(canonicalJson(data));
export function keys(data: unknown, allowed?: string[]) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    (allowed && Object.keys(data).some((k) => !allowed.includes(k)))
  )
    throw new TypeError('invalid contract member');
  return Object.keys(data);
}
export function checkFields(fields: Fields, depth = 0, budget = { nodes: 0 }) {
  const names = keys(fields);
  if (!names.length || depth > 8 || (budget.nodes += names.length) > 4096) throw new TypeError('field budget');
  for (const [name, node] of Object.entries(fields)) {
    if (fieldPath(name).length !== 1) throw new TypeError('expected a field identifier');
    if (node.type === 'collection') {
      keys(node, ['type', 'key', 'fields', 'minItems', 'maxItems', 'rowFiles', 'rowBytes', 'maxFiles', 'maxBytes']);
      for (const limit of [node.rowFiles, node.rowBytes, node.maxFiles, node.maxBytes])
        if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0))
          throw new TypeError('invalid file budget');
      const min = node.minItems ?? 0;
      if (
        !Number.isSafeInteger(min) ||
        !Number.isSafeInteger(node.maxItems) ||
        min < 0 ||
        min > node.maxItems ||
        node.maxItems > 100000
      )
        throw new TypeError('invalid collection bounds');
      checkFields(node.fields, depth + 1, budget);
      const key = node.fields[node.key];
      if (
        typeof node.key !== 'string' ||
        !Object.hasOwn(node.fields, node.key) ||
        key?.type !== 'string' ||
        key.required !== true
      )
        throw new TypeError('required string row key expected');
    } else if (node.type === 'file') {
      const { type, ...file } = node;
      prepareUploadFields({ [name]: file });
    } else prepareFields({ [name]: node });
  }
}
export function containsFiles(fields: Fields): boolean {
  return Object.values(fields).some((f) => f.type === 'file' || (f.type === 'collection' && containsFiles(f.fields)));
}
export function createCompiler() {
  const pool = new Map<string, Fields>();
  function intern(fields: Fields) {
    // Projected field order determines validation issue order, even for identical schemas.
    const key = canonicalJson([Object.keys(fields), fields]);
    const cached = pool.get(key);
    if (cached) return cached;
    checkFields(fields);
    if (pool.size >= 128) pool.delete(pool.keys().next().value!);
    pool.set(key, freeze(fields));
    return fields;
  }
  return <const D extends Definition>(source: D) => compile(source, intern);
}
export function defineForm<const D extends Definition>(source: D) {
  return createCompiler()(source);
}
async function compile<const D extends Definition>(source: D, intern: (fields: Fields) => Fields): Promise<Graph<D>> {
  const definition = decodeStrictJson(canonicalJson(source), { integerOnly: true }) as unknown as D;
  keys(definition, ['format', 'id', 'fields', 'actions']);
  if (definition.format !== 'typehtml-form/3' || !keys(definition.actions).length)
    throw new TypeError('expected typehtml-form/3 with actions');
  validateFormAddress({ id: definition.id, path: '/' });
  const shared = intern(definition.fields);
  const plans: Record<string, Plan> = Object.create(null);
  for (const [id, action] of Object.entries(definition.actions)) {
    keys(action, [
      'label',
      'formNoValidate',
      'rules',
      'ruleReuse',
      'patch',
      'input',
      'from',
      'fields',
      'path',
      'output',
      'limits',
      'multipart',
      'requestKey',
      'binding',
    ]);
    if (['__proto__', 'constructor', 'prototype'].includes(id)) throw new TypeError('reserved action');
    validateFormAddress({ id, path: action.path });
    if (
      (action.label !== undefined && (typeof action.label !== 'string' || !action.label.trim())) ||
      (action.formNoValidate !== undefined && typeof action.formNoValidate !== 'boolean')
    )
      throw new TypeError('invalid submitter');
    if (action.limits !== undefined) keys(action.limits);
    if (action.fields !== undefined) keys(action.fields);
    if (
      (action.binding !== undefined && (typeof action.binding !== 'string' || !action.binding)) ||
      (action.requestKey !== undefined && typeof action.requestKey !== 'boolean')
    )
      throw new TypeError('invalid action');
    if (action.output !== 'opaque') validateObjectSchema(action.output, '/output');
    if (
      action.from !== undefined &&
      (!Array.isArray(action.from) ||
        !action.from.length ||
        action.from.some((k) => k !== null && (typeof k !== 'string' || !Object.hasOwn(definition.actions, k))))
    )
      throw new TypeError('unknown previous step');
    if (
      action.input !== undefined &&
      (action.fields ||
        !Array.isArray(action.input) ||
        !action.input.length ||
        new Set(action.input).size !== action.input.length ||
        action.input.some((k) => typeof k !== 'string' || !Object.hasOwn(definition.fields, k)))
    )
      throw new TypeError('invalid input projection');
    const fields: Fields = action.fields
      ? intern(action.fields)
      : action.input
        ? intern(Object.fromEntries(action.input.map((k) => [k, shared[k]!])))
        : shared;
    if (action.ruleReuse !== undefined) {
      const spec = action.ruleReuse;
      keys(spec, ['version', 'preserved']);
      if (
        !action.binding ||
        !action.patch ||
        typeof spec.version !== 'string' ||
        !spec.version.trim() ||
        !Array.isArray(spec.preserved) ||
        !spec.preserved.length ||
        spec.preserved.some((path) => !acceptsDependency(fields, path))
      )
        throw new TypeError('invalid validation reuse policy');
    }
    if (action.rules !== undefined)
      for (const rule of keys(action.rules)) {
        const deps = action.rules[rule];
        if (!rule || !Array.isArray(deps) || deps.some((k) => !acceptsDependency(fields, k)))
          throw new TypeError('invalid rule dependencies');
      }
    const limits = prepareFormLimits({ maxKeyBytes: 1024, maxEntries: 256, ...action.limits });
    const multipart = action.multipart === undefined ? undefined : prepareMultipartLimits(action.multipart);
    if (action.patch !== undefined && (typeof action.patch !== 'boolean' || (action.patch && multipart)))
      throw new TypeError('patch requires urlencoded');
    if (!multipart && containsFiles(fields)) throw new TypeError('file requires multipart');
    const { label, ...behavior } = action;
    const digest = await hash([v2Protocol.transport, definition.id, id, fields, behavior, limits, multipart ?? null]);
    const url = action.path.replace(/\/$/, '') + actionSuffix(v2Protocol, id, digest);
    plans[id] = { id, action, digest, fields, limits, url, ...(multipart && { multipart }) };
  }
  return freeze({ format: 'typehtml-compiled-form/1', definition, plans, digest: await hash(definition) });
}
export type Project<F extends Fields, A extends Action> = A extends { fields: infer T extends Fields }
  ? T
  : A extends { input: readonly (infer K)[] }
    ? Pick<F, Extract<K, keyof F>>
    : F;
export type ActionInput<D extends Definition, K extends keyof D['actions']> = D['actions'][K] extends {
  binding: string;
}
  ? unknown
  : Input<Project<D['fields'], D['actions'][K]>>;
