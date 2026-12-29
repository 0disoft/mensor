import { sourceSha256, type InputDigestSink } from './behavior.ts';
import { decodeStrictJson, readBoundedJsonBytes } from './strict-json.ts';

export function decodeContractSnapshot(bytes: Uint8Array, digest?: string) {
  const value = decodeStrictJson(bytes, { integerOnly: true });
  const format = value !== null && typeof value === 'object' && !Array.isArray(value) ? value.format : undefined;
  return { value, format, sourceSha256: digest ?? sourceSha256(bytes) };
}

export type ContractSnapshot = Readonly<ReturnType<typeof decodeContractSnapshot>>;

/** Only loader-owned, bounded JSON data reaches this snapshot boundary. */
export function freezeSnapshot<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}

/** Reuse successful parses within one verification after a fresh bounded read and hash. */
export class ContractSnapshotCache {
  private readonly entries = new Map<string, { snapshot: ContractSnapshot; bytes: number }>();
  private bytes = 0;

  constructor(readonly onRead?: (bytes: number) => void, private readonly onParse?: () => void) {}

  decode(bytes: Uint8Array, sha256: string): ContractSnapshot {
    const cached = this.entries.get(sha256);
    if (cached !== undefined) {
      this.entries.delete(sha256);
      this.entries.set(sha256, cached);
      return cached.snapshot;
    }
    this.onParse?.();
    const snapshot = freezeSnapshot(decodeContractSnapshot(bytes, sha256));
    const maxRetainedBytes = 8 * 1024 * 1024;
    while (this.entries.size >= 128 || this.bytes + bytes.byteLength > maxRetainedBytes) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)!.bytes;
      this.entries.delete(oldest);
    }
    this.entries.set(sha256, { snapshot, bytes: bytes.byteLength });
    this.bytes += bytes.byteLength;
    return snapshot;
  }
}

export async function readContractSnapshot(path: string, onInput?: InputDigestSink, cache?: ContractSnapshotCache): Promise<ContractSnapshot> {
  const bytes = await readBoundedJsonBytes(path);
  cache?.onRead?.(bytes.byteLength);
  if (onInput === undefined && cache === undefined) return decodeContractSnapshot(bytes);
  const sha256 = sourceSha256(bytes);
  onInput?.(path, sha256);
  return cache?.decode(bytes, sha256) ?? decodeContractSnapshot(bytes, sha256);
}
