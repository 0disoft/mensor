export type ContractValidationCode =
  | 'EXPECTED_OBJECT'
  | 'EXPECTED_ARRAY'
  | 'EXPECTED_STRING'
  | 'EXPECTED_INTEGER'
  | 'EXPECTED_BOOLEAN'
  | 'MISSING_KEY'
  | 'UNKNOWN_KEY'
  | 'UNSUPPORTED_KEYWORD'
  | 'UNSUPPORTED_PATTERN'
  | 'INVALID_VALUE'
  | 'INVALID_ID'
  | 'INVALID_PATH'
  | 'INVALID_TEMPLATE_PATH'
  | 'INVALID_SHA256'
  | 'DUPLICATE_ITEM'
  | 'REQUIRED_NOT_IN_PROPERTIES'
  | 'MISSING_CODEC'
  | 'CODEC_FOR_UNKNOWN_FIELD'
  | 'CODEC_TYPE_MISMATCH'
  | 'SERVER_OWNED_INPUT_CONFLICT'
  | 'PROTOCOL_INPUT_CONFLICT'
  | 'BOUNDS_INVERTED'
  | 'OUT_OF_RANGE';

export class ContractValidationError extends Error {
  readonly code: ContractValidationCode;
  readonly path: string;

  constructor(code: ContractValidationCode, path: string, message: string) {
    super(message);
    this.name = 'ContractValidationError';
    this.code = code;
    this.path = path;
  }
}

export type Obj = Record<string, unknown>;

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
export function fail(code: ContractValidationCode, path: string, message: string): never {
  throw new ContractValidationError(code, path, message);
}

export function pointer(path: string, key: string | number): string {
  const escaped = String(key).replace(/~/g, '~0').replace(/\//g, '~1');
  return `${path}/${escaped}`;
}

export function isPlainObject(value: unknown): value is Obj {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function expectObject(
  value: unknown,
  path: string,
  allowed: readonly string[],
  required: readonly string[],
): Obj {
  if (!isPlainObject(value)) fail('EXPECTED_OBJECT', path, 'expected an object');
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) fail('UNKNOWN_KEY', pointer(path, key), `unknown key: ${key}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail('MISSING_KEY', pointer(path, key), `missing key: ${key}`);
  }
  return value;
}

export function expectString(value: unknown, path: string, minLength = 0): string {
  if (typeof value !== 'string') fail('EXPECTED_STRING', path, 'expected a string');
  if (value.length < minLength) fail('INVALID_VALUE', path, 'string is too short');
  return value;
}

export function expectSafeInteger(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Object.is(value, -0)) {
    fail('EXPECTED_INTEGER', path, 'expected a safe integer');
  }
  return value;
}

export function expectArray(value: unknown, path: string, minItems = 0): unknown[] {
  if (!Array.isArray(value)) fail('EXPECTED_ARRAY', path, 'expected an array');
  if (value.length < minItems) fail('INVALID_VALUE', path, `expected at least ${minItems} item(s)`);
  return value;
}

export function expectLiteral<T extends string | number | boolean>(
  value: unknown,
  expected: T,
  path: string,
): T {
  if (value !== expected) fail('INVALID_VALUE', path, `expected ${JSON.stringify(expected)}`);
  return expected;
}

export function expectIdentifier(value: unknown, path: string): string {
  const text = expectString(value, path, 1);
  if (!IDENTIFIER.test(text)) fail('INVALID_ID', path, 'expected a field identifier');
  return text;
}

export function expectUniqueStrings(
  value: unknown,
  path: string,
  options: { readonly minItems?: number; readonly identifiers?: boolean } = {},
): string[] {
  const array = expectArray(value, path, options.minItems ?? 0);
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < array.length; i++) {
    const itemPath = pointer(path, i);
    const item = options.identifiers
      ? expectIdentifier(array[i], itemPath)
      : expectString(array[i], itemPath, 1);
    if (seen.has(item)) fail('DUPLICATE_ITEM', itemPath, `duplicate item: ${item}`);
    seen.add(item);
    out.push(item);
  }
  return out;
}
