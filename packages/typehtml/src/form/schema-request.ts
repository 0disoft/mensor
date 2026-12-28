import type { DefinedSchemaForm } from './schema-form.ts';
import { createTemporaryUploadStore, type TemporaryUploadStore } from './upload-storage.ts';
import { parseSchemaRequest, readSchemaWire } from './schema-request-core.ts';
import { waitForUploadCleanup } from './upload-cleanup.ts';

export { parseSchemaRequest, validateSchemaEntries } from './schema-request-core.ts';

export async function readSchemaRequest<Form extends DefinedSchemaForm>(form: Form, request: Request, acceptRequestKey: boolean, store?: TemporaryUploadStore,
  onLateCleanupError?: (error: unknown) => void,
): Promise<ReturnType<typeof parseSchemaRequest<Form>> & { dispose?: () => Promise<void> }> {
  const wire = await readSchemaWire(form, request, store === undefined ? createTemporaryUploadStore : () => store, onLateCleanupError);
  try {
    return parseSchemaRequest(form, request, acceptRequestKey, wire, wire.multipart?.dispose);
  } catch (error) {
    if (wire.multipart !== undefined) {
      const cleanupFailure = (cause: unknown) => new AggregateError([error, cause], 'multipart protocol and cleanup failed', { cause: error });
      try {
        await waitForUploadCleanup(wire.multipart.dispose(), (cause) => onLateCleanupError?.(cleanupFailure(cause)));
      } catch (cause) { throw cleanupFailure(cause); }
    }
    throw error;
  }
}
