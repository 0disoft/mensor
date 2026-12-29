import { assertCsrfToken } from '../runtime/csrf.ts';
import { createBoundaryHandler } from './boundary.ts';
import type { FormFields } from './fields.ts';
import { assertMultipartTransport } from './multipart-limits.ts';
import { readSchemaRequest } from './schema-request.ts';
import { prepareSchemaResponse, type DefinedSchemaForm, type SchemaFormHandlerOptions } from './schema-definition.ts';
import type { AnyStandardSchema, InferStandardInput, InferStandardOutput } from './standard-schema.ts';
import { snapshotTemporaryUploadStore } from './upload-storage.ts';

export { defineSchemaForm, bindSchemaForm, bindTypedSchemaForm, type DefinedSchemaForm,
  type SchemaFormDefinition, type SchemaFormHandlerOptions, type SchemaFormInput, type SchemaFormOutput } from './schema-definition.ts';

export function createSchemaFormHandler<Fields extends FormFields, Input extends AnyStandardSchema, Output extends AnyStandardSchema, Principal extends object, Result>(
  form: DefinedSchemaForm<Fields, Input, Output>, options: SchemaFormHandlerOptions<InferStandardOutput<Input>, InferStandardOutput<Output>, Principal, Result, InferStandardInput<Output>>,
): (request: Request) => Promise<Response> {
  return createBoundaryHandler(prepareSchemaBoundary(form, options), options, assertCsrfToken);
}

export function prepareSchemaBoundary<Fields extends FormFields, Input extends AnyStandardSchema, Output extends AnyStandardSchema, Principal extends object, Result>(
  form: DefinedSchemaForm<Fields, Input, Output>, options: Pick<SchemaFormHandlerOptions<InferStandardOutput<Input>, InferStandardOutput<Output>, Principal, Result, InferStandardInput<Output>>,
    'acceptRequestKey' | 'errors' | 'invalid' | 'uploadStore'>,
) {
  const response = prepareSchemaResponse(form, options);
  const { acceptRequestKey } = response;
  const uploadStore = snapshotTemporaryUploadStore(options.uploadStore);
  return {
    ...response, uploadStore,
    ...(form.multipart === undefined ? {} : { assertTransport: (request: Request) => assertMultipartTransport(request, form.multipart!) }),
    read: (request: Request, reportError: (error: unknown) => void) => readSchemaRequest(form, request, acceptRequestKey, uploadStore, reportError),
  };
}
