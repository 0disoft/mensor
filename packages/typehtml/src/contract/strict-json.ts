import { readUpTo } from '../file-bytes.ts';
import { DEFAULT_MAX_BYTES, decodeStrictJson, StrictJsonError, type JsonValue, type StrictJsonOptions } from './strict-json-data.ts';

export * from './strict-json-data.ts';

/** Read at most the JSON byte budget plus one byte, before decoding or hashing. */
export async function readBoundedJsonBytes(
  path: string,
  maxBytes = DEFAULT_MAX_BYTES,
  sizeHint?: number,
): Promise<Uint8Array> {
  const { open } = await import("node:fs/promises");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new TypeError("maxBytes must be a non-negative safe integer");
  }
  const handle = await open(path, "r");
  try {
    const bytes = await readUpTo(handle, maxBytes + 1, sizeHint);
    if (bytes.length > maxBytes) {
      throw new StrictJsonError("JSON_TOO_LARGE");
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function readStrictJson(
  path: string,
  options: StrictJsonOptions = {},
): Promise<JsonValue> {
  return decodeStrictJson(await readBoundedJsonBytes(path, options.maxBytes), options);
}
