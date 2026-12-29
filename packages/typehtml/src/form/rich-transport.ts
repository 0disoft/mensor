import type { FormCollections } from './collections.ts';
import type { FormFields } from './fields.ts';
import { prepareMultipartLimits, type MultipartLimits } from './multipart-limits.ts';
import { prepareFormTransport } from './transport.ts';
import { assertUploadDomains, prepareUploadFields, type UploadFields } from './uploads.ts';

export function prepareRichTransport(definition: Readonly<{
  fields: FormFields; collections?: FormCollections; uploads?: UploadFields; multipart?: Partial<MultipartLimits>;
}>, missingMultipartMessage: string) {
  const uploads = prepareUploadFields(definition.uploads);
  const hasUploads = Object.keys(uploads).length > 0;
  if (hasUploads && definition.multipart === undefined) throw new TypeError(missingMultipartMessage);
  const multipart = definition.multipart === undefined ? undefined : prepareMultipartLimits(definition.multipart);
  const transport = prepareFormTransport(definition.fields, definition.collections, { allowEmpty: hasUploads });
  assertUploadDomains(transport, uploads);
  return { transport, uploads, multipart };
}
