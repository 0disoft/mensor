import type { InputContract, ObjectSchema } from '../contract/types.ts';
import { canonicalInput } from './wire.ts';
import { validateScalarInput } from './input-field.ts';
import { sha256Hex } from '../contract/behavior.ts';

export interface InputIssue {
  readonly field: string | null;
  readonly code: string;
  readonly message: string;
}

export type InputValidation =
  | Readonly<{
      ok: true;
      value: Readonly<Record<string, string | number>>;
      raw: Readonly<Record<string, string>>;
    }>
  | Readonly<{ ok: false; issues: readonly InputIssue[]; unknownKeys: readonly string[] }>;

function isIssue(value: unknown): value is InputIssue {
  return typeof value === 'object' && value !== null && 'code' in value && 'field' in value;
}

export function validateBusinessInput(input: InputContract, fields: Readonly<Record<string, string>>): InputValidation {
  const issues: InputIssue[] = [];
  const unknownKeys: string[] = [];
  for (const key of Object.keys(fields)) {
    if (!Object.hasOwn(input.schema.properties, key)) unknownKeys.push(key);
  }
  if (unknownKeys.length > 0) {
    return { ok: false, issues: [], unknownKeys };
  }
  const value: Record<string, string | number> = Object.create(null);
  for (const key of input.schema.required) {
    if (!Object.hasOwn(fields, key)) {
      issues.push({ field: key, code: 'REQUIRED', message: `${key} is required` });
    }
  }
  for (const key of Object.keys(input.schema.properties)) {
    if (!Object.hasOwn(fields, key)) continue;
    const schema = input.schema.properties[key]!;
    const result = validateScalarInput(key, schema, fields[key]!);
    if (isIssue(result)) issues.push(result);
    else value[key] = result;
  }
  const raw: Record<string, string> = Object.create(null);
  for (const key of Object.keys(value)) raw[key] = fields[key]!;
  if (issues.length > 0) return { ok: false, issues, unknownKeys: [] };
  return { ok: true, value: Object.freeze(value), raw: Object.freeze(raw) };
}

export function hashValidatedInput(value: Readonly<Record<string, string | number>>): string {
  return sha256Hex(new TextEncoder().encode(canonicalInput(value)));
}

export function schemaFields(schema: ObjectSchema): readonly string[] {
  return Object.freeze(Object.keys(schema.properties));
}
