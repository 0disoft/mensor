import type { JsonValue } from './strict-json.ts';
import {
  CONTRACT_FORMAT,
  FORM_CHECK_FORMAT,
  SUPPORTED_CSRF_FIELD,
  SUPPORTED_PARSER_PROFILE,
  SUPPORTED_REQUEST_KEY_FIELD,
  type BoundaryContract,
  type FormCheck,
} from './types.ts';
import { validateInputContract, validateObjectSchema } from './schema-validation.ts';
import {
  expectIdentifier, expectLiteral, expectObject, expectSafeInteger, expectString, expectUniqueStrings, fail, pointer,
} from './validation-primitives.ts';

export { validateFieldSchema, validateInputContract, validateObjectSchema } from './schema-validation.ts';
export { ContractValidationError, type ContractValidationCode } from './validation-primitives.ts';

const CONTRACT_ID = /^[A-Za-z][A-Za-z0-9_.]*$/;
const PROTOCOL_FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SHA256 = /^[a-f0-9]{64}$/;
const TEMPLATE_PARAM = '{intentId}';

function expectPositiveInteger(value: unknown, path: string): number {
  const number = expectSafeInteger(value, path);
  if (number < 1) fail('OUT_OF_RANGE', path, 'expected an integer >= 1');
  return number;
}

function validateCanonicalPath(value: unknown, path: string): string {
  const text = expectString(value, path, 1);
  if (!text.startsWith('/') || text.startsWith('//')) {
    fail('INVALID_PATH', path, 'path must start with exactly one slash');
  }
  if (/[\s\\?#]/.test(text)) {
    fail('INVALID_PATH', path, 'path must not contain whitespace, backslash, query, or fragment');
  }
  let parsed: URL;
  try {
    parsed = new URL(text, 'http://contract.invalid');
  } catch {
    fail('INVALID_PATH', path, 'path is not URL-parseable');
  }
  if (parsed.origin !== 'http://contract.invalid' || parsed.pathname !== text || parsed.search !== '' || parsed.hash !== '') {
    fail('INVALID_PATH', path, 'path is not canonical under URL round-trip');
  }
  return text;
}

function validateTemplatePath(value: unknown, path: string): string {
  const text = expectString(value, path, 1);
  if (!text.startsWith('/') || text.startsWith('//')) {
    fail('INVALID_TEMPLATE_PATH', path, 'path must start with exactly one slash');
  }
  if (/[\s\\#]/.test(text) || text.includes('{') === false) {
    fail('INVALID_TEMPLATE_PATH', path, 'template path must not contain whitespace, backslash, or fragment');
  }
  const first = text.indexOf(TEMPLATE_PARAM);
  if (first < 0 || text.indexOf(TEMPLATE_PARAM, first + TEMPLATE_PARAM.length) >= 0) {
    fail('INVALID_TEMPLATE_PATH', path, 'template path must contain exactly one {intentId}');
  }
  if (!text.endsWith(TEMPLATE_PARAM)) {
    fail('INVALID_TEMPLATE_PATH', path, 'template path must end with {intentId}');
  }
  if (/[{}]/.test(text.replace(TEMPLATE_PARAM, ''))) {
    fail('INVALID_TEMPLATE_PATH', path, 'template path contains an unsupported template expression');
  }
  const placeholder = text.replace(TEMPLATE_PARAM, 'intent_placeholder');
  let parsed: URL;
  try {
    parsed = new URL(placeholder, 'http://contract.invalid');
  } catch {
    fail('INVALID_TEMPLATE_PATH', path, 'template path is not URL-parseable');
  }
  if (
    parsed.origin !== 'http://contract.invalid' ||
    parsed.hash !== '' ||
    parsed.pathname + parsed.search !== placeholder
  ) {
    fail('INVALID_TEMPLATE_PATH', path, 'template path is not canonical under URL round-trip');
  }
  return text;
}

function validateHttp(value: unknown, path: string): BoundaryContract['http'] {
  const obj = expectObject(
    value,
    path,
    [
      'method', 'path', 'body', 'maxBytes', 'maxEntries', 'maxKeyBytes', 'maxValueBytes',
      'charset', 'contentEncoding', 'parserProfile',
    ],
    [
      'method', 'path', 'body', 'maxBytes', 'maxEntries', 'maxKeyBytes', 'maxValueBytes',
      'charset', 'contentEncoding', 'parserProfile',
    ],
  );
  expectLiteral(obj.method, 'POST', pointer(path, 'method'));
  const requestPath = validateCanonicalPath(obj.path, pointer(path, 'path'));
  expectLiteral(obj.body, 'urlencoded', pointer(path, 'body'));
  const maxBytes = expectPositiveInteger(obj.maxBytes, pointer(path, 'maxBytes'));
  const maxEntries = expectPositiveInteger(obj.maxEntries, pointer(path, 'maxEntries'));
  const maxKeyBytes = expectPositiveInteger(obj.maxKeyBytes, pointer(path, 'maxKeyBytes'));
  const maxValueBytes = expectPositiveInteger(obj.maxValueBytes, pointer(path, 'maxValueBytes'));
  expectLiteral(obj.charset, 'utf-8', pointer(path, 'charset'));
  expectLiteral(obj.contentEncoding, 'identity-only', pointer(path, 'contentEncoding'));
  const parserProfile = expectString(obj.parserProfile, pointer(path, 'parserProfile'));
  if (parserProfile !== SUPPORTED_PARSER_PROFILE) {
    fail('INVALID_VALUE', pointer(path, 'parserProfile'), `unsupported parser profile: ${parserProfile}`);
  }
  return {
    method: 'POST',
    path: requestPath,
    body: 'urlencoded',
    maxBytes,
    maxEntries,
    maxKeyBytes,
    maxValueBytes,
    charset: 'utf-8',
    contentEncoding: 'identity-only',
    parserProfile,
  };
}

function validateProtocol(value: unknown, path: string): BoundaryContract['protocol'] {
  const obj = expectObject(
    value,
    path,
    ['csrfField', 'requestKeyField', 'countProtocolEntries'],
    ['csrfField', 'requestKeyField', 'countProtocolEntries'],
  );
  expectLiteral(obj.csrfField, SUPPORTED_CSRF_FIELD, pointer(path, 'csrfField'));
  expectLiteral(obj.requestKeyField, SUPPORTED_REQUEST_KEY_FIELD, pointer(path, 'requestKeyField'));
  expectLiteral(obj.countProtocolEntries, true, pointer(path, 'countProtocolEntries'));
  return {
    csrfField: SUPPORTED_CSRF_FIELD,
    requestKeyField: SUPPORTED_REQUEST_KEY_FIELD,
    countProtocolEntries: true,
  };
}

function validateBindings(value: unknown, path: string): BoundaryContract['bindings'] {
  const obj = expectObject(
    value,
    path,
    ['module', 'export', 'kind', 'roleType'],
    ['module', 'export', 'kind', 'roleType'],
  );
  const moduleName = expectString(obj.module, pointer(path, 'module'), 1);
  const exportName = expectIdentifier(obj.export, pointer(path, 'export'));
  expectLiteral(obj.kind, 'typed-factory', pointer(path, 'kind'));
  expectLiteral(obj.roleType, 'BindingRoleMap', pointer(path, 'roleType'));
  return { module: moduleName, export: exportName, kind: 'typed-factory', roleType: 'BindingRoleMap' };
}

function validateIdempotency(value: unknown, path: string): BoundaryContract['guards']['idempotency'] {
  const obj = expectObject(
    value,
    path,
    [
      'intent', 'intentTtlSeconds', 'resultRetentionSeconds', 'busyRetryBudgetMs',
      'retryAfterSeconds', 'replay', 'digest', 'issuedResourceRevision', 'missingIntent',
      'resultStorage', 'expiryComparison', 'statePolicy', 'readConsistency', 'replayLock',
      'corruption',
    ],
    [
      'intent', 'intentTtlSeconds', 'resultRetentionSeconds', 'busyRetryBudgetMs',
      'retryAfterSeconds', 'replay', 'digest', 'issuedResourceRevision', 'missingIntent',
      'resultStorage', 'expiryComparison', 'statePolicy', 'readConsistency', 'replayLock',
      'corruption',
    ],
  );
  expectLiteral(obj.intent, 'server-persisted', pointer(path, 'intent'));
  const intentTtlSeconds = expectPositiveInteger(obj.intentTtlSeconds, pointer(path, 'intentTtlSeconds'));
  const resultRetentionSeconds = expectPositiveInteger(obj.resultRetentionSeconds, pointer(path, 'resultRetentionSeconds'));
  const busyRetryBudgetMs = expectPositiveInteger(obj.busyRetryBudgetMs, pointer(path, 'busyRetryBudgetMs'));
  const retryAfterSeconds = expectPositiveInteger(obj.retryAfterSeconds, pointer(path, 'retryAfterSeconds'));
  expectLiteral(obj.replay, 'current-receipt-authorization', pointer(path, 'replay'));
  expectLiteral(obj.digest, 'boundary-behavior/1', pointer(path, 'digest'));
  expectLiteral(obj.issuedResourceRevision, 'required', pointer(path, 'issuedResourceRevision'));
  expectLiteral(obj.missingIntent, 'never-create-on-submit', pointer(path, 'missingIntent'));
  expectLiteral(obj.resultStorage, 'receipt-reference', pointer(path, 'resultStorage'));
  expectLiteral(obj.expiryComparison, 'now-greater-than-or-equal', pointer(path, 'expiryComparison'));
  expectLiteral(obj.statePolicy, 'intent-state/2', pointer(path, 'statePolicy'));
  expectLiteral(obj.readConsistency, 'fresh-local-snapshot', pointer(path, 'readConsistency'));
  expectLiteral(obj.replayLock, 'read-only-transaction', pointer(path, 'replayLock'));
  expectLiteral(obj.corruption, '500-preserve-evidence', pointer(path, 'corruption'));
  return {
    intent: 'server-persisted',
    intentTtlSeconds,
    resultRetentionSeconds,
    busyRetryBudgetMs,
    retryAfterSeconds,
    replay: 'current-receipt-authorization',
    digest: 'boundary-behavior/1',
    issuedResourceRevision: 'required',
    missingIntent: 'never-create-on-submit',
    resultStorage: 'receipt-reference',
    expiryComparison: 'now-greater-than-or-equal',
    statePolicy: 'intent-state/2',
    readConsistency: 'fresh-local-snapshot',
    replayLock: 'read-only-transaction',
    corruption: '500-preserve-evidence',
  };
}

function validateGuards(value: unknown, path: string): BoundaryContract['guards'] {
  const obj = expectObject(
    value,
    path,
    ['csrf', 'originProfile', 'transaction', 'resourceRevision', 'idempotency'],
    ['csrf', 'originProfile', 'transaction', 'resourceRevision', 'idempotency'],
  );
  expectLiteral(obj.csrf, 'session-synchronizer', pointer(path, 'csrf'));
  expectLiteral(obj.originProfile, 'same-origin-with-referer-fallback', pointer(path, 'originProfile'));
  expectLiteral(obj.transaction, 'sqlite-immediate-sync', pointer(path, 'transaction'));
  expectLiteral(obj.resourceRevision, 'required-cas', pointer(path, 'resourceRevision'));
  return {
    csrf: 'session-synchronizer',
    originProfile: 'same-origin-with-referer-fallback',
    transaction: 'sqlite-immediate-sync',
    resourceRevision: 'required-cas',
    idempotency: validateIdempotency(obj.idempotency, pointer(path, 'idempotency')),
  };
}

function validateOutput(value: unknown, path: string): BoundaryContract['output'] {
  const obj = expectObject(value, path, ['schema', 'cache', 'mode'], ['schema', 'cache', 'mode']);
  const schema = validateObjectSchema(obj.schema, pointer(path, 'schema'));
  expectLiteral(obj.cache, 'private-no-store', pointer(path, 'cache'));
  expectLiteral(obj.mode, 'explicit-projection', pointer(path, 'mode'));
  return { schema, cache: 'private-no-store', mode: 'explicit-projection' };
}

function validateInitialResponse(value: unknown, path: string): BoundaryContract['page']['initialResponse'] {
  const obj = expectObject(value, path, ['status', 'renderer'], ['status', 'renderer']);
  expectLiteral(obj.status, 200, pointer(path, 'status'));
  expectLiteral(obj.renderer, 'renderStart', pointer(path, 'renderer'));
  return { status: 200, renderer: 'renderStart' };
}

function validateIntentInitialization(value: unknown, path: string): BoundaryContract['page']['intentInitialization'] {
  const obj = expectObject(
    value,
    path,
    ['status', 'location', 'method', 'path', 'csrf', 'inputFields', 'authorization', 'snapshot', 'getCreatesIntent'],
    ['status', 'location', 'method', 'path', 'csrf', 'inputFields', 'authorization', 'snapshot', 'getCreatesIntent'],
  );
  expectLiteral(obj.status, 303, pointer(path, 'status'));
  const location = validateTemplatePath(obj.location, pointer(path, 'location'));
  expectLiteral(obj.method, 'POST', pointer(path, 'method'));
  const beginPath = validateCanonicalPath(obj.path, pointer(path, 'path'));
  expectLiteral(obj.csrf, 'session-synchronizer', pointer(path, 'csrf'));
  const inputFields = expectUniqueStrings(obj.inputFields, pointer(path, 'inputFields'), { minItems: 1, identifiers: true });
  const authorization = expectString(obj.authorization, pointer(path, 'authorization'), 1);
  expectLiteral(obj.snapshot, 'store-resource-revision', pointer(path, 'snapshot'));
  expectLiteral(obj.getCreatesIntent, false, pointer(path, 'getCreatesIntent'));
  return {
    status: 303,
    location,
    method: 'POST',
    path: beginPath,
    csrf: 'session-synchronizer',
    inputFields,
    authorization,
    snapshot: 'store-resource-revision',
    getCreatesIntent: false,
  };
}

function validatePage(value: unknown, path: string): BoundaryContract['page'] {
  const obj = expectObject(
    value,
    path,
    ['path', 'viewSchema', 'initialResponse', 'intentInitialization', 'queryModes', 'authorization', 'resolver'],
    ['path', 'viewSchema', 'initialResponse', 'intentInitialization', 'queryModes', 'authorization', 'resolver'],
  );
  const pagePath = validateCanonicalPath(obj.path, pointer(path, 'path'));
  const viewSchema = validateObjectSchema(obj.viewSchema, pointer(path, 'viewSchema'));
  const initialResponse = validateInitialResponse(obj.initialResponse, pointer(path, 'initialResponse'));
  const intentInitialization = validateIntentInitialization(obj.intentInitialization, pointer(path, 'intentInitialization'));
  const queryModes = expectUniqueStrings(obj.queryModes, pointer(path, 'queryModes'), { minItems: 1, identifiers: true });
  const authorization = expectString(obj.authorization, pointer(path, 'authorization'), 1);
  expectLiteral(obj.resolver, 'resolvePage', pointer(path, 'resolver'));
  return {
    path: pagePath,
    viewSchema,
    initialResponse,
    intentInitialization,
    queryModes,
    authorization,
    resolver: 'resolvePage',
  };
}

function validateReceipt(value: unknown, path: string): BoundaryContract['response']['receipt'] {
  const obj = expectObject(
    value,
    path,
    ['method', 'path', 'load', 'authorize', 'project', 'renderer'],
    ['method', 'path', 'load', 'authorize', 'project', 'renderer'],
  );
  expectLiteral(obj.method, 'GET', pointer(path, 'method'));
  const receiptPath = validateCanonicalPath(obj.path, pointer(path, 'path'));
  const segments = receiptPath.split('/');
  if (segments.filter((segment) => segment === ':orderId').length !== 1 ||
      segments.some((segment) => segment !== ':orderId' && /[:*{}]/.test(segment))) {
    fail('INVALID_TEMPLATE_PATH', pointer(path, 'path'), 'receipt route must contain exactly one :orderId path segment and no other route parameters');
  }
  expectLiteral(obj.load, 'loadReceipt', pointer(path, 'load'));
  expectLiteral(obj.authorize, 'authorizeReceipt', pointer(path, 'authorize'));
  expectLiteral(obj.project, 'projectReceipt', pointer(path, 'project'));
  expectLiteral(obj.renderer, 'renderReceipt', pointer(path, 'renderer'));
  return { method: 'GET', path: receiptPath, load: 'loadReceipt', authorize: 'authorizeReceipt', project: 'projectReceipt', renderer: 'renderReceipt' };
}

function validateResponse(value: unknown, path: string): BoundaryContract['response'] {
  const obj = expectObject(
    value,
    path,
    ['mode', 'success', 'invalid', 'receipt', 'deniedOrMissing', 'otherErrors'],
    ['mode', 'success', 'invalid', 'receipt', 'deniedOrMissing', 'otherErrors'],
  );
  expectLiteral(obj.mode, 'native-html', pointer(path, 'mode'));
  const success = expectObject(obj.success, pointer(path, 'success'), ['status', 'route', 'parameterFrom'], ['status', 'route', 'parameterFrom']);
  expectLiteral(success.status, 303, pointer(pointer(path, 'success'), 'status'));
  expectLiteral(success.route, 'receipt', pointer(pointer(path, 'success'), 'route'));
  expectLiteral(success.parameterFrom, 'output.orderId', pointer(pointer(path, 'success'), 'parameterFrom'));
  const invalid = expectObject(obj.invalid, pointer(path, 'invalid'), ['status', 'renderer', 'preserve', 'keepIntent'], ['status', 'renderer', 'preserve', 'keepIntent']);
  expectLiteral(invalid.status, 422, pointer(pointer(path, 'invalid'), 'status'));
  expectLiteral(invalid.renderer, 'renderForm', pointer(pointer(path, 'invalid'), 'renderer'));
  expectLiteral(invalid.preserve, 'allowed-bounded-raw-values', pointer(pointer(path, 'invalid'), 'preserve'));
  expectLiteral(invalid.keepIntent, true, pointer(pointer(path, 'invalid'), 'keepIntent'));
  const receipt = validateReceipt(obj.receipt, pointer(path, 'receipt'));
  expectLiteral(obj.deniedOrMissing, 404, pointer(path, 'deniedOrMissing'));
  expectLiteral(obj.otherErrors, 'escaped-generic-html', pointer(path, 'otherErrors'));
  return {
    mode: 'native-html',
    success: { status: 303, route: 'receipt', parameterFrom: 'output.orderId' },
    invalid: { status: 422, renderer: 'renderForm', preserve: 'allowed-bounded-raw-values', keepIntent: true },
    receipt,
    deniedOrMissing: 404,
    otherErrors: 'escaped-generic-html',
  };
}

function validateHeaders(value: unknown, path: string): BoundaryContract['headers'] {
  const obj = expectObject(
    value,
    path,
    ['cacheControl', 'contentType', 'xContentTypeOptions', 'referrerPolicy', 'contentSecurityPolicy'],
    ['cacheControl', 'contentType', 'xContentTypeOptions', 'referrerPolicy', 'contentSecurityPolicy'],
  );
  expectLiteral(obj.cacheControl, 'private, no-store', pointer(path, 'cacheControl'));
  expectLiteral(obj.contentType, 'text/html; charset=utf-8', pointer(path, 'contentType'));
  expectLiteral(obj.xContentTypeOptions, 'nosniff', pointer(path, 'xContentTypeOptions'));
  expectLiteral(obj.referrerPolicy, 'same-origin', pointer(path, 'referrerPolicy'));
  const contentSecurityPolicy = expectString(obj.contentSecurityPolicy, pointer(path, 'contentSecurityPolicy'), 1);
  return {
    cacheControl: 'private, no-store',
    contentType: 'text/html; charset=utf-8',
    xContentTypeOptions: 'nosniff',
    referrerPolicy: 'same-origin',
    contentSecurityPolicy,
  };
}

export function validateBoundaryContract(value: JsonValue): BoundaryContract {
  const obj = expectObject(
    value,
    '$',
    [
      'format', 'status', 'id', 'operation', 'sourceMode', 'http', 'protocol', 'input',
      'serverOwnedFields', 'bindings', 'guards', 'output', 'page', 'response', 'headers',
      'operationRevision',
    ],
    [
      'format', 'status', 'id', 'operation', 'sourceMode', 'http', 'protocol', 'input',
      'serverOwnedFields', 'bindings', 'guards', 'output', 'page', 'response', 'headers',
      'operationRevision',
    ],
  );
  expectLiteral(obj.format, CONTRACT_FORMAT, '/format');
  expectLiteral(obj.status, 'design-reference', '/status');
  const id = expectString(obj.id, '/id', 1);
  if (!CONTRACT_ID.test(id)) fail('INVALID_ID', '/id', 'contract id must start with a letter and contain [A-Za-z0-9_.]');
  expectLiteral(obj.operation, 'write', '/operation');
  expectLiteral(obj.sourceMode, 'json-authoritative', '/sourceMode');
  const http = validateHttp(obj.http, '/http');
  const protocol = validateProtocol(obj.protocol, '/protocol');
  const input = validateInputContract(obj.input, '/input');
  const serverOwnedFields = expectUniqueStrings(obj.serverOwnedFields, '/serverOwnedFields', { identifiers: true });
  for (const key of serverOwnedFields) {
    if (Object.hasOwn(input.schema.properties, key)) {
      fail('SERVER_OWNED_INPUT_CONFLICT', '/serverOwnedFields', `server-owned field is also an input: ${key}`);
    }
  }
  for (const key of [protocol.csrfField, protocol.requestKeyField]) {
    if (Object.hasOwn(input.schema.properties, key)) {
      fail('PROTOCOL_INPUT_CONFLICT', '/input/schema/properties', `protocol field is also an input: ${key}`);
    }
  }
  const bindings = validateBindings(obj.bindings, '/bindings');
  const guards = validateGuards(obj.guards, '/guards');
  const output = validateOutput(obj.output, '/output');
  const page = validatePage(obj.page, '/page');
  for (const key of page.intentInitialization.inputFields) {
    if (!Object.hasOwn(input.schema.properties, key)) {
      fail('MISSING_KEY', '/page/intentInitialization/inputFields', `begin input field is not declared in input.schema: ${key}`);
    }
  }
  const response = validateResponse(obj.response, '/response');
  if (!output.schema.required.includes('orderId') || output.schema.properties.orderId?.type !== 'string') {
    fail('INVALID_VALUE', '/output/schema/properties/orderId', 'receipt redirect requires a required string orderId output');
  }
  const headers = validateHeaders(obj.headers, '/headers');
  const operationRevision = expectPositiveInteger(obj.operationRevision, '/operationRevision');
  return {
    format: CONTRACT_FORMAT,
    status: 'design-reference',
    id,
    operation: 'write',
    sourceMode: 'json-authoritative',
    http,
    protocol,
    input,
    serverOwnedFields,
    bindings,
    guards,
    output,
    page,
    response,
    headers,
    operationRevision,
  };
}

function validateFormCheckSource(value: unknown, path: string): FormCheck['source'] {
  const obj = expectObject(
    value,
    path,
    ['path', 'sha256', 'generator', 'projection', 'runtimeCoverage', 'behaviorSha256'],
    ['path', 'sha256', 'generator', 'projection', 'runtimeCoverage', 'behaviorSha256'],
  );
  const sourcePath = expectString(obj.path, pointer(path, 'path'), 1);
  const sha256 = expectString(obj.sha256, pointer(path, 'sha256'));
  if (!SHA256.test(sha256)) fail('INVALID_SHA256', pointer(path, 'sha256'), 'expected a lowercase SHA-256 hex digest');
  const generator = expectString(obj.generator, pointer(path, 'generator'), 1);
  expectLiteral(obj.projection, 'exact-for-selected-structural-fields', pointer(path, 'projection'));
  expectLiteral(obj.runtimeCoverage, 'not-evaluated', pointer(path, 'runtimeCoverage'));
  const behaviorSha256 = expectString(obj.behaviorSha256, pointer(path, 'behaviorSha256'));
  if (!SHA256.test(behaviorSha256)) fail('INVALID_SHA256', pointer(path, 'behaviorSha256'), 'expected a lowercase SHA-256 hex digest');
  return {
    path: sourcePath,
    sha256,
    generator,
    projection: 'exact-for-selected-structural-fields',
    runtimeCoverage: 'not-evaluated',
    behaviorSha256,
  };
}

function validateFormCheckAction(value: unknown, path: string): FormCheck['action'] {
  const obj = expectObject(
    value,
    path,
    ['id', 'method', 'path', 'encoding', 'parserProfile'],
    ['id', 'method', 'path', 'encoding', 'parserProfile'],
  );
  const id = expectString(obj.id, pointer(path, 'id'), 1);
  expectLiteral(obj.method, 'POST', pointer(path, 'method'));
  const actionPath = validateCanonicalPath(obj.path, pointer(path, 'path'));
  expectLiteral(obj.encoding, 'urlencoded', pointer(path, 'encoding'));
  const parserProfile = expectString(obj.parserProfile, pointer(path, 'parserProfile'));
  if (parserProfile !== SUPPORTED_PARSER_PROFILE) {
    fail('INVALID_VALUE', pointer(path, 'parserProfile'), `unsupported parser profile: ${parserProfile}`);
  }
  return { id, method: 'POST', path: actionPath, encoding: 'urlencoded', parserProfile };
}

export function validateFormCheck(value: JsonValue): FormCheck {
  const obj = expectObject(
    value,
    '$',
    ['format', 'status', 'source', 'action', 'input', 'protocolFields'],
    ['format', 'status', 'source', 'action', 'input', 'protocolFields'],
  );
  expectLiteral(obj.format, FORM_CHECK_FORMAT, '/format');
  if (obj.status !== 'generated' && obj.status !== 'generated-design-reference-not-product-output') {
    fail('INVALID_VALUE', '/status', 'expected a generated form projection');
  }
  const source = validateFormCheckSource(obj.source, '/source');
  const action = validateFormCheckAction(obj.action, '/action');
  const input = validateInputContract(obj.input, '/input');
  const protocolFields = expectUniqueStrings(obj.protocolFields, '/protocolFields');
  for (let i = 0; i < protocolFields.length; i++) {
    if (!PROTOCOL_FIELD.test(protocolFields[i]!)) {
      fail('INVALID_ID', pointer('/protocolFields', i), 'expected a protocol field name');
    }
    if (Object.hasOwn(input.schema.properties, protocolFields[i]!)) {
      fail('PROTOCOL_INPUT_CONFLICT', pointer('/protocolFields', i), 'protocol field is also an input');
    }
  }
  return {
    format: FORM_CHECK_FORMAT,
    status: obj.status,
    source,
    action,
    input,
    protocolFields,
  };
}
