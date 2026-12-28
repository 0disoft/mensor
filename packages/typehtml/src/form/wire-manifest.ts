import { canonicalJson } from '../contract/canonical-json.ts';
import { sha256Hex } from '../contract/behavior.ts';
import { ProjectionError, type ProjectionOptions } from '../contract/project.ts';
import { readContractSnapshot, type ContractSnapshot } from '../contract/json-snapshot.ts';
import { SUPPORTED_PARSER_PROFILE } from '../contract/types.ts';
import type { FormReadLimits } from '../runtime/wire.ts';
import type { FormFields } from './fields.ts';
import type { FormCollections, PreparedFormCollections } from './collections.ts';
import type { PreparedFormTransport } from './transport.ts';
import type { UploadFields } from './uploads.ts';
import type { MultipartLimits } from './multipart.ts';

import { assertJsonData, collectionDefinitions, compileWireDefinition, finishWireDefinition, freezeData, record, WIRE_FORM_FORMAT,
  type DefinedWireForm, type WireFormDefinition } from './wire-definition.ts';

export { WIRE_FORM_FORMAT, getOwnedWireTransport, type DefinedWireForm, type WireFormDefinition } from './wire-definition.ts';

export const RICH_FORM_CHECK_FORMAT = 'typehtml-form-check/1';

/** The lookup index is regenerated, not duplicated or trusted in JSON artifacts. */
export type TransportProjection = Omit<PreparedFormTransport, 'byName'>;
const preparedChecks = new WeakMap<RichFormCheck, PreparedFormTransport>();

export interface RichFormCheck {
  readonly format: typeof RICH_FORM_CHECK_FORMAT;
  readonly status: 'generated';
  readonly source: Readonly<{
    path: string; sha256: string; generator: string; behaviorSha256: string;
    projection: 'exact-for-declared-wire-fields'; runtimeCoverage: 'not-evaluated';
  }>;
  readonly action: Readonly<{
    id: string; method: 'POST'; path: string; encoding: 'urlencoded' | 'multipart';
    parserProfile: typeof SUPPORTED_PARSER_PROFILE | 'bounded-multipart/1';
  }>;
  readonly transport: TransportProjection;
  readonly limits: Required<FormReadLimits>;
  readonly uploads: UploadFields;
  readonly multipart?: MultipartLimits;
  readonly protocolFields: readonly string[];
  readonly runtimeValidationCoverage: 'not-statically-analyzed';
}

/** Static wire declarations only: no validators, output schema or application imports. */
export function defineWireForm<const Definition extends WireFormDefinition>(
  definition: Definition,
): DefinedWireForm<Definition['fields'],
  'collections' extends keyof Definition ? NonNullable<Definition['collections']> : Readonly<Record<never, never>>,
  'uploads' extends keyof Definition ? NonNullable<Definition['uploads']> : Readonly<Record<never, never>>>;
export function defineWireForm<const Fields extends FormFields, const Collections extends FormCollections = FormCollections, const Uploads extends UploadFields = UploadFields>(
  definition: WireFormDefinition & Readonly<{ fields: Fields; collections?: Collections; uploads?: Uploads }>,
): DefinedWireForm<Fields, Collections, Uploads>;
export function defineWireForm(definition: WireFormDefinition): DefinedWireForm {
  const draft = compileWireDefinition(definition);
  return finishWireDefinition(draft, sha256Hex(new TextEncoder().encode(canonicalJson(draft.definition))));
}

/** Pick only public wire data; opaque Standard Schema validators are never inspected or called. */
export function schemaFormWireManifest(form: Readonly<{
  id: string; path: string; fields: FormFields; limits?: Partial<FormReadLimits>;
  collections?: FormCollections;
  uploads?: UploadFields; multipart?: Partial<MultipartLimits>;
  protocol?: Readonly<{ requestKey: 'required' }>;
}>): DefinedWireForm['definition'] {
  const selected: Record<string, unknown> = Object.create(null);
  for (const key of ['id', 'path', 'fields', 'collections', 'uploads', 'multipart', 'limits', 'protocol'] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(form, key);
    if (descriptor === undefined) continue;
    if (!('value' in descriptor)) throw new TypeError('wire source must contain data properties');
    if (descriptor.value !== undefined) {
      if (key === 'collections') {
        assertJsonData(descriptor.value);
        for (const group of Object.values(record(descriptor.value, 'collections'))) {
          const options = record(group, 'collection');
          if (Object.keys(options).some((option) => !['minItems', 'maxItems', 'rowKey', 'fields', 'path'].includes(option))) throw new TypeError('unknown collection option');
        }
        selected[key] = collectionDefinitions(descriptor.value as PreparedFormCollections);
      } else selected[key] = descriptor.value;
    }
  }
  return defineWireForm(selected as unknown as WireFormDefinition).definition;
}

export async function loadWireForm(path: string): Promise<Readonly<{ form: DefinedWireForm; sourceSha256: string }>> {
  return wireFormFromSnapshot(await readContractSnapshot(path));
}

export function wireFormFromSnapshot(snapshot: ContractSnapshot): Readonly<{ form: DefinedWireForm; sourceSha256: string }> {
  const data = record(snapshot.value, 'wire manifest');
  if (data.format !== WIRE_FORM_FORMAT) throw new TypeError(`expected a ${WIRE_FORM_FORMAT} manifest`);
  return Object.freeze({ form: defineWireForm(data as unknown as WireFormDefinition), sourceSha256: snapshot.sourceSha256 });
}

export function projectWireForm(form: DefinedWireForm, options: ProjectionOptions): RichFormCheck {
  assertJsonData(options);
  if (!/^[a-f0-9]{64}$/.test(options.sourceSha256)) throw new TypeError('sourceSha256 must be a SHA-256 hex digest');
  if (typeof options.sourcePath !== 'string' || options.sourcePath.length === 0 || /[\r\n\u2028\u2029]/.test(options.sourcePath)) throw new TypeError('sourcePath must be a non-empty single-line path');
  if (options.generator !== undefined && (typeof options.generator !== 'string' || options.generator.length === 0 || /[\r\n\u2028\u2029]/.test(options.generator))) throw new TypeError('generator must be a non-empty single-line identifier');
  const { byName: _index, ...transport } = form.prepared;
  const check = freezeData({
    format: RICH_FORM_CHECK_FORMAT, status: 'generated',
    source: { path: options.sourcePath, sha256: options.sourceSha256,
      generator: options.generator ?? '@0disoft/typehtml/wire-projection', behaviorSha256: form.behaviorSha256,
      projection: 'exact-for-declared-wire-fields', runtimeCoverage: 'not-evaluated',
    },
    action: { id: form.id, method: 'POST', path: form.path,
      encoding: form.definition.multipart === undefined ? 'urlencoded' : 'multipart',
      parserProfile: form.definition.multipart === undefined ? SUPPORTED_PARSER_PROFILE : 'bounded-multipart/1',
    },
    transport, limits: form.definition.limits, uploads: form.definition.uploads ?? {},
    ...(form.definition.multipart === undefined ? {} : { multipart: form.definition.multipart }),
    protocolFields: form.definition.protocol?.requestKey === 'required' ? ['_bc_csrf', '_bc_request'] : ['_bc_csrf'],
    runtimeValidationCoverage: 'not-statically-analyzed',
  } as const);
  preparedChecks.set(check, form.prepared);
  return check;
}

/** Projection indexes are owned, bounded and rebuilt from declarations when needed. */
export function getRichFormTransport(check: RichFormCheck): PreparedFormTransport {
  const cached = preparedChecks.get(check);
  if (cached !== undefined) return cached;
  // Only projectWireForm registers owned immutable checks. Validate external JSON each time:
  // caching a caller-owned object would silently keep stale declarations after a mutation.
  return getRichFormTransport(validateRichFormCheck(check));
}

export function verifyWireFormSource(check: RichFormCheck, loaded: Readonly<{ form: DefinedWireForm; sourceSha256: string }>): void {
  if (check.source.sha256 !== loaded.sourceSha256) throw new ProjectionError('/source/sha256', 'wire projection source bytes have changed');
  const expected = projectWireForm(loaded.form, { sourcePath: check.source.path, sourceSha256: loaded.sourceSha256, generator: check.source.generator });
  if (canonicalJson(check) !== canonicalJson(expected)) throw new ProjectionError('/', 'wire projection does not match its source');
}

/** Regenerate every derived property; untrusted normalized metadata is never authoritative. */
export function validateRichFormCheck(value: unknown): RichFormCheck {
  assertJsonData(value);
  const data = record(value, 'rich projection');
  const source = record(data.source, 'projection source');
  const action = record(data.action, 'projection action');
  const transport = record(data.transport, 'projection transport');
  if (data.format !== RICH_FORM_CHECK_FORMAT) throw new TypeError(`expected a ${RICH_FORM_CHECK_FORMAT} projection`);
  const form = defineWireForm({ id: action.id as string, path: action.path as string,
    fields: transport.fixedDeclarations as FormFields,
    collections: collectionDefinitions(transport.collections as PreparedFormCollections),
    limits: data.limits as Partial<FormReadLimits>,
    uploads: data.uploads as UploadFields,
    ...(data.multipart === undefined ? {} : { multipart: data.multipart as Partial<MultipartLimits> }),
    ...(Array.isArray(data.protocolFields) && data.protocolFields.includes('_bc_request') ? { protocol: { requestKey: 'required' as const } } : {}),
  });
  const expected = projectWireForm(form, { sourcePath: source.path as string, sourceSha256: source.sha256 as string,
    ...(source.generator === undefined ? {} : { generator: source.generator as string }),
  });
  if (canonicalJson(data) !== canonicalJson(expected)) throw new ProjectionError('/', 'rich projection contains inconsistent or unsupported data');
  return expected;
}

export async function loadRichFormCheck(path: string): Promise<Readonly<{ formCheck: RichFormCheck }>> {
  return Object.freeze({ formCheck: validateRichFormCheck((await readContractSnapshot(path)).value) });
}
