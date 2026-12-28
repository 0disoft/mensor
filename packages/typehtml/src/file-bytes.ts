import type { FileHandle } from 'node:fs/promises';

/** Read up to the caller's hard bound, including when the file grows after stat. */
export async function readUpTo(handle: FileHandle, limit: number, sizeHint = 8_191): Promise<Buffer> {
  let bytes = Buffer.allocUnsafe(Math.min(limit, sizeHint + 1));
  let size = 0;
  while (size < limit) {
    if (size === bytes.length) {
      const grown = Buffer.allocUnsafe(limit);
      bytes.copy(grown, 0, 0, size);
      bytes = grown;
    }
    const result = await handle.read(bytes, size, bytes.length - size, size);
    if (result.bytesRead === 0) break;
    size += result.bytesRead;
  }
  return bytes.subarray(0, size);
}
