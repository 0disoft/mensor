import { type BoundaryHooks, type BoundaryInvalidContext, type RawFormValues } from './boundary.ts';
import type { FormFields } from './fields.ts';
import { prepareFormOptions } from './form-options.ts';
import { prepareRichTransport } from './rich-transport.ts';
import type { FormCollections } from './collections.ts';
import type { FormReadLimits } from '../runtime/wire.ts';
import { validateStandard, type AnyStandardSchema, type InferStandardInput, type InferStandardOutput } from './standard-schema.ts';
import type { UploadFields } from './uploads.ts';
import type { MultipartLimits } from './multipart-limits.ts';
import { getOwnedWireTransport, type DefinedWireForm } from './wire-definition.ts';
import type { TemporaryUploadStore } from './upload-storage.ts';
import { renderSchemaFormErrors, type SchemaFormErrorOptions } from './schema-html.ts';
import { boundAction } from './contract-runtime.ts';

export interface SchemaFormDefinition<Fields extends FormFields, Input extends AnyStandardSchema, Output extends AnyStandardSchema, Collections extends FormCollections = FormCollections, Uploads extends UploadFields = UploadFields> {
  readonly id: string;
  readonly path: string;
  /** Explicit wire allowlist/codecs: validators cannot silently strip unknown request keys. */
  readonly fields: Fields;
  readonly collections?: Collections;
  readonly uploads?: Uploads;
  /** Explicit opt-in; URL-encoded forms retain their existing limits and transport. */
  readonly multipart?: Partial<MultipartLimits>;
  readonly input: Input;
  readonly output: Output;
  readonly limits?: Partial<FormReadLimits>;
  readonly validationTimeoutMs?: number;
  readonly protocol?: Readonly<{ requestKey: 'required' }>;
}
export interface DefinedSchemaForm<Fields extends FormFields = FormFields, Input extends AnyStandardSchema = AnyStandardSchema, Output extends AnyStandardSchema = AnyStandardSchema, Collections extends FormCollections = FormCollections, Uploads extends UploadFields = UploadFields> {
  readonly kind: 'typehtml-schema-form/1';
  readonly id: string;
  readonly path: string;
  readonly fields: Fields;
  readonly collections: Collections;
  readonly uploads: Uploads;
  readonly multipart?: MultipartLimits;
  readonly input: Input;
  readonly output: Output;
  readonly limits: Required<FormReadLimits>;
  readonly validationTimeoutMs: number;
  readonly protocol?: Readonly<{ requestKey: 'required' }>;
  /** External refinements/transforms are never represented as static Doctor proof. */
  readonly runtimeValidationCoverage: 'not-statically-analyzed';
}
export type SchemaFormInput<Form extends DefinedSchemaForm> = InferStandardOutput<Form['input']>;
export type SchemaFormOutput<Form extends DefinedSchemaForm> = InferStandardOutput<Form['output']>;
export interface SchemaFormHandlerOptions<Input, Output, Principal extends object, Result, Projected = Output>
  extends BoundaryHooks<Input, Output, Principal, Result, RawFormValues, Projected> {
  readonly errors?: SchemaFormErrorOptions;
  readonly uploadStore?: TemporaryUploadStore;
}

function captureSchema<Schema extends AnyStandardSchema>(schema: Schema): Schema {
  const props = schema?.['~standard'];
  if (props?.version !== 1 || typeof props.vendor !== 'string' || typeof props.validate !== 'function') throw new TypeError('expected a Standard Schema v1 validator');
  const validate = props.validate;
  return Object.freeze({ '~standard': Object.freeze({
    version: 1 as const, vendor: props.vendor,
    validate: (value: unknown, options?: Parameters<typeof validate>[1]) => Reflect.apply(validate, props, [value, options]),
  }) }) as Schema;
}

type SchemaValidators<Input, Output> = Readonly<{ input: Input; output: Output; validationTimeoutMs?: number }>;

function prepareValidationTimeout(timeout?: number): number {
  const validationTimeoutMs = timeout ?? 30_000;
  if (!Number.isSafeInteger(validationTimeoutMs) || validationTimeoutMs < 1 || validationTimeoutMs > 2_147_483_647) throw new TypeError('invalid validation timeout');
  return validationTimeoutMs;
}

function createDefinedSchemaForm<Fields extends FormFields, Input extends AnyStandardSchema, Output extends AnyStandardSchema, Collections extends FormCollections, Uploads extends UploadFields>(
  base: ReturnType<typeof prepareFormOptions>, { transport, uploads, multipart }: ReturnType<typeof prepareRichTransport>,
  validators: SchemaValidators<Input, Output>, validationTimeoutMs: number,
): DefinedSchemaForm<Fields, Input, Output, Collections, Uploads> {
  return Object.freeze({
    kind: 'typehtml-schema-form/1', id: base.id, path: base.path,
    fields: transport.fixedDeclarations as Fields, collections: transport.collections as unknown as Collections,
    uploads: uploads as unknown as Uploads, ...(multipart === undefined ? {} : { multipart }),
    input: captureSchema(validators.input), output: captureSchema(validators.output), limits: base.limits,
    validationTimeoutMs, runtimeValidationCoverage: 'not-statically-analyzed',
    ...(base.protocol === undefined ? {} : { protocol: base.protocol }),
  });
}

/** Rich forms are additive; defineForm's JSON-only analyzable profile is unchanged. */
export function defineSchemaForm<const Fields extends FormFields, Input extends AnyStandardSchema, Output extends AnyStandardSchema, const Collections extends FormCollections = Readonly<Record<never, never>>, const Uploads extends UploadFields = Readonly<Record<never, never>>>(
  definition: SchemaFormDefinition<Fields, Input, Output, Collections, Uploads>,
): DefinedSchemaForm<Fields, Input, Output, Collections, Uploads> {
  const base = prepareFormOptions(definition);
  const timeout = prepareValidationTimeout(definition.validationTimeoutMs);
  const rich = prepareRichTransport(definition, 'uploads require explicit multipart configuration');
  return createDefinedSchemaForm(base, rich, definition, timeout);
}

/** Bind runtime validators to the same wire declaration used by the generator and Doctor. */
export function bindSchemaForm<Fields extends FormFields, Input extends AnyStandardSchema, Output extends AnyStandardSchema>(
  wireForm: DefinedWireForm<Fields>, validators: SchemaValidators<Input, Output>,
): DefinedSchemaForm<Fields, Input, Output> {
  return bindTypedSchemaForm(wireForm, validators);
}

/** Opt in to checked collection and upload names when the wire declaration carries literal types. */
export function bindTypedSchemaForm<Fields extends FormFields, Input extends AnyStandardSchema, Output extends AnyStandardSchema, Collections extends FormCollections, Uploads extends UploadFields>(
  wireForm: DefinedWireForm<Fields, Collections, Uploads>, validators: SchemaValidators<Input, Output>,
): DefinedSchemaForm<Fields, Input, Output, Collections, Uploads> {
  const rich = getOwnedWireTransport(wireForm);
  if (rich !== undefined) {
    const { id, path, limits, protocol } = wireForm.definition;
    return createDefinedSchemaForm({ id, path, limits, protocol }, rich, validators, prepareValidationTimeout(validators.validationTimeoutMs));
  }
  return defineSchemaForm({ ...wireForm.definition, input: validators.input, output: validators.output, validationTimeoutMs: validators.validationTimeoutMs });
}

export function prepareSchemaResponse<Fields extends FormFields, Input extends AnyStandardSchema, Output extends AnyStandardSchema, Principal extends object, Result>(
  form: DefinedSchemaForm<Fields, Input, Output>, options: Pick<SchemaFormHandlerOptions<InferStandardOutput<Input>, InferStandardOutput<Output>, Principal, Result, InferStandardInput<Output>>,
    'acceptRequestKey' | 'errors' | 'invalid'>,
) {
  const action = boundAction(form);
  const declaredRequestKey = form.protocol?.requestKey === 'required';
  if (declaredRequestKey && options.acceptRequestKey === false) throw new TypeError('handler cannot disable the declared request key');
  if (action !== undefined && !declaredRequestKey && options.acceptRequestKey === true) throw new TypeError('declare request keys in the form contract before enabling them');
  const acceptRequestKey = options.acceptRequestKey === true || declaredRequestKey;
  // Snapshot localization config, preserving callback functions but never freezing caller state.
  const errors = options.errors === undefined ? undefined : Object.freeze({ ...options.errors, messages: options.errors.messages === undefined ? undefined : Object.freeze({ ...options.errors.messages }) });
  if (options.invalid === undefined && errors?.view !== undefined && !errors.view.hasAction(form)) {
    throw new TypeError('the handler action is not declared by its native form view');
  }
  return {
    path: form.path, limits: form.limits, action, acceptRequestKey,
    validateOutput: async (value: InferStandardInput<Output>, request: Request): Promise<InferStandardOutput<Output>> => {
      const result = await validateStandard(form.output, value, { signal: request.signal, timeoutMs: form.validationTimeoutMs });
      if (result.issues !== undefined) throw new TypeError('public projection failed Standard Schema validation');
      return result.value;
    },
    renderInvalid: (context: BoundaryInvalidContext<object>) => renderSchemaFormErrors(form, context.rawValues, context.issues, context.csrfToken, errors, context.requestKey),
  };
}
