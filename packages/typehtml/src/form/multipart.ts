import type { FormEntryPolicy, FormReadLimits } from '../runtime/wire.ts';
import { readMultipartForm as readMultipartStream } from './multipart-core.ts';
import type { MultipartLimits } from './multipart-limits.ts';
import { createTemporaryUploadStore, type TemporaryUploadStore } from './upload-storage.ts';
import type { UploadFields } from './uploads.ts';

export { UploadStorageError, type MultipartReadResult } from './multipart-core.ts';
export { assertMultipartTransport, DEFAULT_MULTIPART_LIMITS, MULTIPART_HEADER_BYTES, prepareMultipartLimits, type MultipartLimits } from './multipart-limits.ts';

export function readMultipartForm(request: Request, limits: MultipartLimits, text: FormReadLimits,
  policy: FormEntryPolicy, uploads: UploadFields, store: TemporaryUploadStore = createTemporaryUploadStore(),
  onLateCleanupError?: (error: unknown) => void,
) {
  return readMultipartStream(request, limits, text, policy, uploads, store, onLateCleanupError);
}
