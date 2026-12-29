import { canonicalJson } from './contract/canonical-json.ts';
import { decodeStrictJson } from './contract/strict-json-data.ts';
import { assertFetchCsrfToken, createIdempotencyKey, sha256Utf8 } from './runtime/fetch-crypto.ts';
import { compileContractDefinition, finishContractDefinition, type DefinedFormContract, type FormContractDefinition } from './form/contract-definition.ts';
import { createContractRouter, type ContractRouterGuards, type PrepareRouteAction, type RouteAction } from './form/contract-router-core.ts';
import { prepareContractActionExecution } from './form/contract-idempotency.ts';
import { digestIdempotencyValue } from './form/idempotency-codec.ts';
import { createSchemaTransport } from './form/schema-request-core.ts';
import { snapshotTemporaryUploadStore, type TemporaryUploadStore } from './form/upload-capability.ts';

export { bindContractAction, defineContractFormView } from './form/bind-contract.ts';
export { contractAction, FORM_CONTRACT_FORMAT, type CompiledFormAction, type DefinedFormContract,
  type FormActionValidation, type FormContractAction } from './form/contract-definition.ts';
export type { DecodedContractInput, DecodedContractInputWithUploads } from './form/contract-input.ts';
export type { DefinedSchemaForm, SchemaFormInput, SchemaFormOutput } from './form/schema-definition.ts';
export type { StandardSchemaV1 } from './form/standard-schema.ts';
export { FormHttpError, type FormContext } from './form/boundary.ts';
export { createFormHelpers } from './form/helpers.ts';
export { encodeRowKey, getKeyedRowProps, keyedFieldName, rowOrderName } from './form/row-address.ts';
export { validateSchemaFormInput } from './form/validation.ts';
export { CONTRACT_SUBMISSION_MEDIA_TYPE } from './form/submission-response.ts';
export { UploadStorageError } from './form/multipart-core.ts';
export type { TemporaryUploadStore, TemporaryUpload, UploadedFile, UploadMetadata } from './form/upload-capability.ts';

export { createIdempotencyKey };
export { InMemoryIdempotencyStore } from './form/idempotency-memory.ts';
export { IdempotencyError, assertIdempotencyClaim, assertIdempotencyIdentity, type IdempotencyClaim,
  type IdempotencyClaimResult, type IdempotencyIdentity, type IdempotencyStore } from './form/idempotency-core.ts';
export { encodeIdempotencyValue, type IdempotencyJson } from './form/idempotency-codec.ts';
export type { ContractRouteIdempotencyOptions } from './form/contract-idempotency.ts';

/** Same canonical bytes as the synchronous Node API, hashed with Web Crypto. */
export async function idempotencyDigest(input: unknown): Promise<string> {
  return digestIdempotencyValue(input, sha256Utf8);
}

export type FetchFormContractDefinition = FormContractDefinition;

async function compile(definition: unknown): Promise<DefinedFormContract> {
  const draft = compileContractDefinition(definition);
  const digest = (value: unknown) => sha256Utf8(canonicalJson(value));
  const [behaviorSha256, actionDigests] = await Promise.all([
    digest(draft.definition),
    Promise.all(draft.actions.map(async ({ behavior, wire }) => {
      const [contractSha256, wireSha256] = await Promise.all([digest(behavior), digest(wire.definition)]);
      return { contractSha256, wireSha256 };
    })),
  ]);
  return finishContractDefinition(draft, behaviorSha256, actionDigests);
}

/** Compile a typed canonical declaration using Web Crypto. */
export function defineFormContract<const D extends FetchFormContractDefinition>(definition: D): Promise<DefinedFormContract<D>>;
export function defineFormContract(definition: FetchFormContractDefinition): Promise<DefinedFormContract> {
  return compile(definition);
}

/** Load a static form.json declaration from bytes or text already supplied by the host. */
export async function parseFormContract(input: string | Uint8Array): Promise<DefinedFormContract> {
  return compile(decodeStrictJson(input, { integerOnly: true }));
}

export type FetchContractFormRouterOptions<Principal extends object> = ContractRouterGuards<Principal> & {
  /** Required for multipart contracts. The host owns the private temporary storage. */
  readonly uploadStore?: TemporaryUploadStore;
};
export type PrepareFetchRouteAction<Principal extends object> = PrepareRouteAction<Principal>;

/** Route a canonical POST using Fetch, streams and Web Crypto. */
export function createContractFormRouter<const D extends FormContractDefinition, Principal extends object>(
  contract: DefinedFormContract<D>, common: FetchContractFormRouterOptions<Principal>,
  configure: (action: PrepareFetchRouteAction<Principal>) => Readonly<Record<Extract<keyof D['actions'], string>, RouteAction>>,
): (request: Request) => Promise<Response> {
  const provided = common.uploadStore;
  if (contract.definition.multipart === undefined && provided !== undefined) {
    throw new TypeError('upload storage is unavailable for URL-encoded Fetch form routers');
  }
  const store = snapshotTemporaryUploadStore(provided);
  if (contract.definition.multipart !== undefined && store === undefined) throw new TypeError('multipart Fetch form routers require an uploadStore');
  return createContractRouter<D, Principal, true>(contract, common, configure, {
    assertCsrf: assertFetchCsrfToken,
    wrapExecute(action, policy, execute, hasUploads) {
      const store = policy?.store;
      if (typeof store?.claim !== 'function' || typeof store.complete !== 'function' || typeof store.markUnknown !== 'function') {
        throw new TypeError('Fetch idempotency requires a store with claim, complete and markUnknown');
      }
      if (typeof policy.principalScope !== 'function') throw new TypeError('Fetch idempotency requires principalScope');
      if (hasUploads && typeof policy.identifyInput !== 'function') throw new TypeError('idempotent Fetch uploads require identifyInput');
      return prepareContractActionExecution(action, policy, execute, { digest: idempotencyDigest, newToken: createIdempotencyKey });
    },
    transport: form => createSchemaTransport(form, store === undefined ? undefined : () => store),
  });
}
export * as v2 from './v2/index.ts';
export * as v3 from './v3/index.ts';
