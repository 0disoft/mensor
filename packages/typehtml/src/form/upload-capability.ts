export interface UploadMetadata {
  readonly field: string;
  /** Untrusted display metadata, never a filesystem path. */
  readonly name: string;
  /** Untrusted client declaration, not a content inspection result. */
  readonly type: string;
}
export interface UploadedFile extends UploadMetadata {
  readonly kind: 'typehtml-upload/1';
  readonly size: number;
  /** Valid only while the handler is running. Await any durable copy inside execute. */
  readonly stream: () => ReadableStream<Uint8Array>;
}
export interface TemporaryUpload {
  readonly write: (bytes: Uint8Array, signal: AbortSignal) => Promise<void>;
  readonly finish: () => Promise<UploadedFile>;
  readonly dispose: () => Promise<void>;
}
export interface TemporaryUploadStore {
  /** Must create private temporary storage, never a permanent/public destination. */
  readonly open: (metadata: UploadMetadata, signal: AbortSignal) => Promise<TemporaryUpload>;
}

export function snapshotTemporaryUploadStore(providedStore?: TemporaryUploadStore): TemporaryUploadStore | undefined {
  const open = providedStore?.open;
  if (providedStore !== undefined && typeof open !== 'function') throw new TypeError('uploadStore must implement open');
  return providedStore === undefined ? undefined : Object.freeze({ open: (metadata: UploadMetadata, signal: AbortSignal) => Reflect.apply(open!, providedStore, [metadata, signal]) });
}

const ownedUploads = new WeakSet<object>();
/** Mark a host temporary-store result without granting capabilities to request data. */
export function captureUploadedFile(file: UploadedFile, metadata: UploadMetadata, size: number, isDisposed?: () => boolean): UploadedFile {
  if (file === null || typeof file !== 'object' || typeof file.stream !== 'function') throw new TypeError('temporary store must return an upload stream capability');
  const stream = file.stream;
  const captured: UploadedFile = Object.freeze({ ...metadata, kind: 'typehtml-upload/1', size,
    stream() {
      if (isDisposed?.()) throw new Error('upload is outside its request lifetime');
      return Reflect.apply(stream, file, []);
    },
  });
  ownedUploads.add(captured);
  return captured;
}

/** Clone decoded data while retaining immutable, request-owned file capabilities. */
export function cloneUploadInput(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && ownedUploads.has(value)) return value;
  if (Array.isArray(value)) return value.map(cloneUploadInput);
  if (value !== null && typeof value === 'object') {
    const copy: Record<string, unknown> = Object.create(null);
    for (const [key, item] of Object.entries(value)) copy[key] = cloneUploadInput(item);
    return copy;
  }
  return structuredClone(value);
}
