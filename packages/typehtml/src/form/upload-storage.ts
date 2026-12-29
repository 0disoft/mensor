import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';

import type { TemporaryUploadStore, TemporaryUpload, UploadMetadata } from './upload-capability.ts';

export { captureUploadedFile, cloneUploadInput, snapshotTemporaryUploadStore,
  type UploadMetadata, type UploadedFile, type TemporaryUpload, type TemporaryUploadStore } from './upload-capability.ts';

/** Node/Bun disk storage: memory use is bounded by stream buffers, not upload size. */
export function createTemporaryUploadStore(options: Readonly<{ directory?: string }> = {}): TemporaryUploadStore {
  const parent = resolve(options.directory ?? tmpdir());
  return Object.freeze({ async open(metadata: UploadMetadata, signal: AbortSignal): Promise<TemporaryUpload> {
    signal.throwIfAborted();
    await mkdir(parent, { recursive: true });
    const directory = await mkdtemp(join(parent, 'typehtml-upload-'));
    try {
      const path = join(directory, 'body');
      const file = await open(path, 'wx', 0o600);
      let size = 0;
      let closed = false;
      let disposed = false;
      const readers = new Set<ReturnType<typeof createReadStream>>();
      const close = async () => { if (!closed) { await file.close(); closed = true; } };
      return Object.freeze({
        async write(bytes: Uint8Array, active: AbortSignal) {
          active.throwIfAborted();
          if (closed || disposed) throw new Error('temporary upload is closed');
          let offset = 0;
          while (offset < bytes.length) {
            const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset, null);
            if (bytesWritten === 0) throw new Error('temporary upload write made no progress');
            offset += bytesWritten;
            active.throwIfAborted();
          }
          size += bytes.length;
        },
        async finish() {
          if (disposed) throw new Error('temporary upload was disposed');
          await close();
          return Object.freeze({ ...metadata, kind: 'typehtml-upload/1' as const, size,
            stream() {
              if (disposed) throw new Error('upload is outside its request lifetime');
              const reader = createReadStream(path);
              readers.add(reader);
              reader.once('close', () => readers.delete(reader));
              // Node's node:stream/web and DOM declarations differ in their overloads.
              return Readable.toWeb(reader) as unknown as ReadableStream<Uint8Array>;
            },
          });
        },
        async dispose() {
          if (disposed) return;
          disposed = true;
          for (const reader of readers) reader.destroy();
          const errors: unknown[] = [];
          try { await close(); } catch (error) { errors.push(error); }
          try { await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }); } catch (error) { errors.push(error); }
          if (errors.length > 0) throw new AggregateError(errors, 'temporary upload cleanup failed');
        },
      });
    } catch (error) {
      try { await rm(directory, { recursive: true, force: true }); }
      catch (cleanup) { throw new AggregateError([error, cleanup], 'temporary upload acquisition and cleanup failed', { cause: error }); }
      throw error;
    }
  } });
}
