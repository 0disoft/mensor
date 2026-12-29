import { SUPPORTED_STRING_PATTERNS, type CodecName, type FieldSchema, type InputContract, type ObjectSchema } from './types.ts';
import {
  expectArray, expectIdentifier, expectLiteral, expectObject, expectSafeInteger, expectString, expectUniqueStrings,
  fail, isPlainObject, pointer, type Obj,
} from './validation-primitives.ts';

function assertOnlyKeys(value: Obj, allowed: readonly string[], path: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) {
      fail('UNSUPPORTED_KEYWORD', pointer(path, key), `unsupported keyword: ${key}`);
    }
  }
}

function expectNonNegativeInteger(value: unknown, path: string): number {
  const number = expectSafeInteger(value, path);
  if (number < 0) fail('OUT_OF_RANGE', path, 'expected an integer >= 0');
  return number;
}

function validateStringConstraints(obj: Obj, path: string): void {
  const minLength = obj.minLength === undefined ? undefined : expectNonNegativeInteger(obj.minLength, pointer(path, 'minLength'));
  const maxLength = obj.maxLength === undefined ? undefined : expectNonNegativeInteger(obj.maxLength, pointer(path, 'maxLength'));
  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
    fail('BOUNDS_INVERTED', path, 'minLength must not exceed maxLength');
  }
  const constValue = obj.const === undefined ? undefined : expectString(obj.const, pointer(path, 'const'));
  let enumValues: string[] | undefined;
  if (obj.enum !== undefined) {
    const values = expectArray(obj.enum, pointer(path, 'enum'), 1);
    const seen = new Set<string>();
    enumValues = values.map((value, index) => {
      const item = expectString(value, pointer(pointer(path, 'enum'), index));
      if (seen.has(item)) fail('DUPLICATE_ITEM', pointer(pointer(path, 'enum'), index), 'duplicate enum value');
      seen.add(item);
      return item;
    });
    if (constValue !== undefined && !enumValues.includes(constValue)) {
      fail('OUT_OF_RANGE', pointer(path, 'const'), 'const must be one of the enum values');
    }
  }
  if (obj.pattern !== undefined) {
    const pattern = expectString(obj.pattern, pointer(path, 'pattern'));
    if (!(SUPPORTED_STRING_PATTERNS as readonly string[]).includes(pattern)) {
      fail('UNSUPPORTED_PATTERN', pointer(path, 'pattern'), `unsupported pattern: ${pattern}`);
    }
  }
  for (const value of [constValue, ...(enumValues ?? [])]) {
    if (value === undefined) continue;
    const length = [...value].length;
    if ((minLength !== undefined && length < minLength) || (maxLength !== undefined && length > maxLength)) {
      fail('OUT_OF_RANGE', path, 'const or enum value is outside minLength/maxLength');
    }
    if (typeof obj.pattern === 'string' && !new RegExp(obj.pattern).test(value)) {
      fail('OUT_OF_RANGE', path, 'const or enum value does not match pattern');
    }
  }
  assertOnlyKeys(obj, ['type', 'minLength', 'maxLength', 'const', 'enum', 'pattern'], path);
}

function validateIntegerConstraints(obj: Obj, path: string): void {
  const minimum = obj.minimum === undefined ? undefined : expectSafeInteger(obj.minimum, pointer(path, 'minimum'));
  const maximum = obj.maximum === undefined ? undefined : expectSafeInteger(obj.maximum, pointer(path, 'maximum'));
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    fail('BOUNDS_INVERTED', path, 'minimum must not exceed maximum');
  }
  const constValue = obj.const === undefined ? undefined : expectSafeInteger(obj.const, pointer(path, 'const'));
  let enumValues: number[] | undefined;
  if (obj.enum !== undefined) {
    const values = expectArray(obj.enum, pointer(path, 'enum'), 1);
    const seen = new Set<number>();
    enumValues = values.map((value, index) => {
      const item = expectSafeInteger(value, pointer(pointer(path, 'enum'), index));
      if (seen.has(item)) fail('DUPLICATE_ITEM', pointer(pointer(path, 'enum'), index), 'duplicate enum value');
      seen.add(item);
      return item;
    });
    if (constValue !== undefined && !enumValues.includes(constValue)) {
      fail('OUT_OF_RANGE', pointer(path, 'const'), 'const must be one of the enum values');
    }
  }
  for (const value of [constValue, ...(enumValues ?? [])]) {
    if (value === undefined) continue;
    if ((minimum !== undefined && value < minimum) || (maximum !== undefined && value > maximum)) {
      fail('OUT_OF_RANGE', path, 'const or enum value is outside minimum/maximum');
    }
  }
  assertOnlyKeys(obj, ['type', 'minimum', 'maximum', 'const', 'enum'], path);
}

export function validateFieldSchema(value: unknown, path = '$'): FieldSchema {
  if (!isPlainObject(value)) {
    fail('EXPECTED_OBJECT', path, 'expected a field schema object');
  }
  assertOnlyKeys(
    value,
    ['type', 'minLength', 'maxLength', 'const', 'enum', 'pattern', 'minimum', 'maximum'],
    path,
  );
  const obj = expectObject(
    value,
    path,
    ['type', 'minLength', 'maxLength', 'const', 'enum', 'pattern', 'minimum', 'maximum'],
    ['type'],
  );
  const type = expectString(obj.type, pointer(path, 'type'));
  if (type === 'string') {
    validateStringConstraints(obj, path);
    return obj as unknown as FieldSchema;
  }
  if (type === 'integer') {
    validateIntegerConstraints(obj, path);
    return obj as unknown as FieldSchema;
  }
  fail('INVALID_VALUE', pointer(path, 'type'), 'supported types are string and integer');
}

export function validateObjectSchema(value: unknown, path = '$'): ObjectSchema {
  const obj = expectObject(
    value,
    path,
    ['type', 'additionalProperties', 'required', 'properties'],
    ['type', 'additionalProperties', 'required', 'properties'],
  );
  expectLiteral(obj.type, 'object', pointer(path, 'type'));
  expectLiteral(obj.additionalProperties, false, pointer(path, 'additionalProperties'));
  const required = expectUniqueStrings(obj.required, pointer(path, 'required'), { identifiers: true });
  if (!isPlainObject(obj.properties)) {
    fail('EXPECTED_OBJECT', pointer(path, 'properties'), 'expected an object');
  }
  const properties = obj.properties;
  if (Object.keys(properties).length === 0) {
    fail('INVALID_VALUE', pointer(path, 'properties'), 'properties must not be empty');
  }
  const fields: Record<string, FieldSchema> = Object.create(null);
  for (const key of Object.keys(properties)) {
    const fieldPath = pointer(pointer(path, 'properties'), key);
    expectIdentifier(key, fieldPath);
    fields[key] = validateFieldSchema(properties[key], fieldPath);
  }
  for (const key of required) {
    if (!Object.hasOwn(fields, key)) {
      fail('REQUIRED_NOT_IN_PROPERTIES', pointer(pointer(path, 'required'), key), `required field is not declared: ${key}`);
    }
  }
  return {
    type: 'object',
    additionalProperties: false,
    required,
    properties: fields,
  };
}

function validateScalarSemantics(value: unknown, path: string): void {
  const obj = expectObject(
    value,
    path,
    ['missing', 'emptyString', 'textNormalization', 'schemaStringLength', 'validationMutatesData'],
    ['missing', 'emptyString', 'textNormalization', 'schemaStringLength', 'validationMutatesData'],
  );
  expectLiteral(obj.missing, 'absent', pointer(path, 'missing'));
  expectLiteral(obj.emptyString, 'preserve', pointer(path, 'emptyString'));
  expectLiteral(obj.textNormalization, 'none', pointer(path, 'textNormalization'));
  expectLiteral(obj.schemaStringLength, 'unicode-code-points', pointer(path, 'schemaStringLength'));
  expectLiteral(obj.validationMutatesData, false, pointer(path, 'validationMutatesData'));
}

export function validateInputContract(value: unknown, path = '$'): InputContract {
  const obj = expectObject(
    value,
    path,
    ['schema', 'codecs', 'unknownKeys', 'duplicateScalars', 'scalarSemantics'],
    ['schema', 'codecs', 'unknownKeys', 'duplicateScalars', 'scalarSemantics'],
  );
  const schema = validateObjectSchema(obj.schema, pointer(path, 'schema'));
  if (!isPlainObject(obj.codecs)) {
    fail('EXPECTED_OBJECT', pointer(path, 'codecs'), 'expected a codecs object');
  }
  const codecs: Record<string, CodecName> = Object.create(null);
  for (const key of Object.keys(obj.codecs)) {
    const codecPath = pointer(pointer(path, 'codecs'), key);
    expectIdentifier(key, codecPath);
    const codec = expectString(obj.codecs[key], codecPath);
    if (codec !== 'text' && codec !== 'decimal-integer') {
      fail('INVALID_VALUE', codecPath, 'supported codecs are text and decimal-integer');
    }
    codecs[key] = codec;
  }
  for (const key of Object.keys(schema.properties)) {
    if (!Object.hasOwn(codecs, key)) {
      fail('MISSING_CODEC', pointer(pointer(path, 'codecs'), key), `missing codec for field: ${key}`);
    }
    const expected = schema.properties[key]!.type === 'string' ? 'text' : 'decimal-integer';
    if (codecs[key] !== expected) {
      fail(
        'CODEC_TYPE_MISMATCH',
        pointer(pointer(path, 'codecs'), key),
        `codec ${codecs[key]} does not match field type ${schema.properties[key]!.type}`,
      );
    }
  }
  for (const key of Object.keys(codecs)) {
    if (!Object.hasOwn(schema.properties, key)) {
      fail('CODEC_FOR_UNKNOWN_FIELD', pointer(pointer(path, 'codecs'), key), `codec for unknown field: ${key}`);
    }
  }
  expectLiteral(obj.unknownKeys, 'reject', pointer(path, 'unknownKeys'));
  expectLiteral(obj.duplicateScalars, 'reject', pointer(path, 'duplicateScalars'));
  validateScalarSemantics(obj.scalarSemantics, pointer(path, 'scalarSemantics'));
  return {
    schema,
    codecs,
    unknownKeys: 'reject',
    duplicateScalars: 'reject',
    scalarSemantics: {
      missing: 'absent',
      emptyString: 'preserve',
      textNormalization: 'none',
      schemaStringLength: 'unicode-code-points',
      validationMutatesData: false,
    },
  };
}
