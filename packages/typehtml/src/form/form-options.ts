import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import type { FormReadLimits } from '../runtime/wire.ts';

export interface FormOptions {
  readonly id: string;
  readonly path: string;
  readonly limits?: Partial<FormReadLimits>;
  readonly protocol?: Readonly<{ requestKey: 'required' }>;
}

const LIMITS: Required<FormReadLimits> = {
  maxBytes: 16_384, maxEntries: 16, maxKeyBytes: 64, maxValueBytes: 1_024, readTimeoutMs: 30_000,
};

export function validateFormAddress(data: FormOptions): void {
  if (data.protocol !== undefined && (data.protocol === null || typeof data.protocol !== 'object' || Array.isArray(data.protocol) || Object.keys(data.protocol).length !== 1 || data.protocol.requestKey !== 'required')) throw new TypeError('unsupported form protocol');
  if (typeof data.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]*$/.test(data.id)) throw new TypeError('form id must be a stable identifier');
  if (typeof data.path !== 'string' || !data.path.startsWith('/') || data.path.startsWith('//') || /[\s\\?#:*{}]/.test(data.path) || /%(?:2f|5c)/i.test(data.path)) {
    throw new TypeError('form path must be a fixed canonical absolute path');
  }
  const path = new URL(data.path, 'http://form.invalid');
  if (path.origin !== 'http://form.invalid' || path.pathname !== data.path) throw new TypeError('form path must be canonical');
}

export function prepareFormLimits(input: FormOptions['limits']): Required<FormReadLimits> {
  if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input))) throw new TypeError('form limits must be an object');
  const limits = { ...LIMITS, ...input };
  for (const [key, value] of Object.entries(limits)) {
    if (!Object.hasOwn(LIMITS, key) || !Number.isSafeInteger(value) || value <= 0) throw new TypeError(`invalid form limit: ${key}`);
  }
  return Object.freeze(limits);
}

/** Snapshot only metadata, leaving runtime validators out of the JSON profile. */
export function prepareFormOptions({ id, path, limits, protocol }: FormOptions) {
  const data = decodeStrictJson(canonicalJson({ id, path, ...(limits === undefined ? {} : { limits }), ...(protocol === undefined ? {} : { protocol }) }), { integerOnly: true }) as unknown as FormOptions;
  validateFormAddress(data);
  return { id: data.id, path: data.path, limits: prepareFormLimits(data.limits), protocol: data.protocol === undefined ? undefined : Object.freeze(data.protocol) };
}
