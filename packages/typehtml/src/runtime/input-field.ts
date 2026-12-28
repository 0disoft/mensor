import type { FieldSchema } from '../contract/types.ts';
import { decimalInteger, WireError } from './wire.ts';
import type { InputIssue } from './input.ts';

function codePointLength(value: string): number {
  let length = 0;
  for (const _ of value) length++;
  return length;
}

export function validateScalarInput(field: string, schema: FieldSchema, raw: string): string | number | InputIssue {
  if (schema.type === 'string') {
    const value = raw;
    const length = codePointLength(value);
    if (schema.minLength !== undefined && length < schema.minLength) {
      return { field, code: 'MIN_LENGTH', message: `${field} must be at least ${schema.minLength} characters` };
    }
    if (schema.maxLength !== undefined && length > schema.maxLength) {
      return { field, code: 'MAX_LENGTH', message: `${field} must be at most ${schema.maxLength} characters` };
    }
    if (schema.const !== undefined && value !== schema.const) {
      return { field, code: 'CONST', message: `${field} must be ${JSON.stringify(schema.const)}` };
    }
    if (schema.enum !== undefined && !schema.enum.includes(value)) {
      return { field, code: 'ENUM', message: `${field} is not an allowed value` };
    }
    if (schema.pattern !== undefined) {
      let expression: RegExp;
      try {
        expression = new RegExp(schema.pattern, 'u');
      } catch {
        return { field, code: 'PATTERN_UNSUPPORTED', message: `${field} has an unsupported pattern` };
      }
      if (!expression.test(value)) {
        return { field, code: 'PATTERN', message: `${field} does not match the required pattern` };
      }
    }
    return value;
  }

  let integer: number;
  try {
    integer = decimalInteger(raw);
  } catch (error) {
    if (error instanceof WireError) {
      return { field, code: error.code, message: `${field} must be a decimal integer` };
    }
    throw error;
  }
  if (schema.minimum !== undefined && integer < schema.minimum) {
    return { field, code: 'MINIMUM', message: `${field} must be at least ${schema.minimum}` };
  }
  if (schema.maximum !== undefined && integer > schema.maximum) {
    return { field, code: 'MAXIMUM', message: `${field} must be at most ${schema.maximum}` };
  }
  if (schema.const !== undefined && integer !== schema.const) {
    return { field, code: 'CONST', message: `${field} must be ${schema.const}` };
  }
  if (schema.enum !== undefined && !schema.enum.includes(integer)) {
    return { field, code: 'ENUM', message: `${field} is not an allowed value` };
  }
  return integer;
}
