/** Spaces encode as +. Strings passed here must already be ASCII. */
export function urlEncodedLength(bytes: Uint8Array | string): number {
  let size = bytes.length;
  for (let index = 0; index < bytes.length; index++) {
    const byte = typeof bytes === 'string' ? bytes.charCodeAt(index) : bytes[index]!;
    if (!(byte === 32 || byte === 42 || byte === 45 || byte === 46 || byte === 95 ||
        byte >= 48 && byte <= 57 || byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122)) size += 2;
  }
  return size;
}
