import { readUrlEncodedEntries, type FormEntryPolicy } from '../runtime/wire.ts';
import { readMultipartForm } from '../form/multipart-core.ts';
import type { TemporaryUploadStore } from '../form/upload-capability.ts';
import { filePolicy } from './uploads.ts';
import { createFieldResolver } from './decode.ts';
import type { Plan } from './graph.ts';
export function prepareTransport(plan: Plan, store?: TemporaryUploadStore) {
  const { action, multipart, limits, fields } = plan;
  const policy: FormEntryPolicy = {
    names: [
      '_bc_csrf',
      '_bc_revision',
      ...(action.patch ? ['_bc_patch'] : []),
      ...(action.requestKey ? ['_bc_request'] : []),
    ],
  };
  const uploads = Object.fromEntries(
    Object.entries(fields)
      .filter(([, n]) => n.type === 'file')
      .map(([k]) => [k, {}]),
  );

  return {
    policy,
    async read(
      request: Request,
      reportError: (e: unknown) => void,
      registerCleanup: (dispose?: () => Promise<void>) => void,
    ) {
      const lookup = createFieldResolver(fields);
      const requestPolicy: FormEntryPolicy = {
        names: policy.names,
        dynamic(name) {
          const field = lookup(name);
          if (field) return field.node.type === 'array' ? 'repeated' : 'scalar';
        },
      };
      const body =
        multipart && store
          ? await readMultipartForm(request, multipart, limits, requestPolicy, uploads, store, reportError, filePolicy(fields))
          : undefined;
      registerCleanup(body?.dispose);
      const entries = body?.entries ?? (await readUrlEncodedEntries(request, limits, {}, requestPolicy));

      return { body, entries };
    },
  };
}
