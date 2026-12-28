export type IdempotencyJson = null | boolean | number | string | readonly IdempotencyJson[] | { readonly [key: string]: IdempotencyJson };

const maxBytes = 65_536;

// JSON.stringify escapes lone surrogates. Count UTF-8 bytes without allocating an encoded copy.
function jsonStringBytes(encoded: string): number {
  let bytes = encoded.length;
  for (let i = 0; i < encoded.length; i++) {
    const point = encoded.codePointAt(i)!;
    if (point <= 0x7f) continue;
    bytes += point <= 0x7ff ? 1 : 2;
    if (point > 0xffff) i++; // Four bytes for the two UTF-16 units already counted.
  }
  return bytes;
}

/** Bounded canonical JSON; rejects lossy values, accessors and cycles before running any business effect. */
export function encodeIdempotencyValue(value: unknown): string {
  const ancestors = new Set<object>();
  const parts: string[] = [];
  let remainingBytes = maxBytes;
  let nodes = 0;
  // All tokens except quoted strings are ASCII.
  const append = (part: string, bytes = part.length): void => {
    if (bytes > remainingBytes) throw new RangeError('idempotency JSON exceeds 64 KiB');
    remainingBytes -= bytes;
    parts.push(part);
  };
  const string = (item: string): void => {
    // JSON encoding cannot use fewer bytes than UTF-16 units, so reject huge keys before stringify.
    if (item.length > remainingBytes) throw new RangeError('idempotency JSON exceeds 64 KiB');
    const encoded = JSON.stringify(item);
    append(encoded, jsonStringBytes(encoded));
  };
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 10_000 || depth > 32) throw new RangeError('idempotency JSON is too complex');
    if (item === null || typeof item === 'boolean') { append(String(item)); return; }
    if (typeof item === 'string') { string(item); return; }
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || Object.is(item, -0)) throw new TypeError('idempotency JSON requires finite numbers without negative zero');
      append(JSON.stringify(item)); return;
    }
    if (typeof item !== 'object' || ancestors.has(item)) throw new TypeError('idempotency value must be acyclic JSON');
    if (Object.getOwnPropertySymbols(item).length > 0) throw new TypeError('idempotency JSON cannot contain symbol keys');
    ancestors.add(item);
    try {
      if (Array.isArray(item)) {
        append('[');
        for (let i = 0; i < item.length; i++) {
          const descriptor = Object.getOwnPropertyDescriptor(item, String(i));
          if (descriptor === undefined || !('value' in descriptor)) throw new TypeError('idempotency JSON cannot contain array holes or accessors');
          if (i > 0) append(',');
          visit(descriptor.value, depth + 1);
        }
        if (Object.keys(item).some((key) => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)) throw new TypeError('idempotency arrays cannot have named properties');
        append(']'); return;
      }
      const proto = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== null) throw new TypeError('idempotency JSON requires plain objects');
      append('{');
      let first = true;
      for (const key of Object.keys(item).sort()) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
        if (!('value' in descriptor)) throw new TypeError('idempotency JSON cannot contain accessors');
        if (!first) append(',');
        first = false;
        string(key); append(':'); visit(descriptor.value, depth + 1);
      }
      append('}');
    } finally { ancestors.delete(item); }
  };
  visit(value, 0);
  return parts.join('');
}

/** Keep synchronous hashes synchronous. Web Crypto callers await the same canonical input. */
export function digestIdempotencyValue<T extends string | Promise<string>>(input: unknown, sha256: (canonical: string) => T): T {
  return sha256(encodeIdempotencyValue(input));
}

function parseResult(json: string): IdempotencyJson {
  if (typeof json !== 'string' || json.length > maxBytes) throw new RangeError('idempotency JSON exceeds 64 KiB');
  return JSON.parse(json);
}

export function canonicalResult(json: string): string {
  return encodeIdempotencyValue(parseResult(json));
}

export function decodeResult<T extends IdempotencyJson>(json: string): T {
  const value = parseResult(json) as T;
  encodeIdempotencyValue(value);
  return value;
}
