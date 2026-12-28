import { WireError } from '../runtime/wire.ts';
import { UPLOAD_LIMITS } from './uploads.ts';

export const MULTIPART_HEADER_BYTES = 16_384;
export const DEFAULT_MULTIPART_LIMITS = Object.freeze({ maxBytes: 10 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024,
  maxTotalFileBytes: 8 * 1024 * 1024, maxFiles: UPLOAD_LIMITS.defaultMultipleCount, maxParts: 64, readTimeoutMs: 30_000 });
export type MultipartLimits = Readonly<{ [Key in keyof typeof DEFAULT_MULTIPART_LIMITS]: number }>;

export function prepareMultipartLimits(options: Partial<MultipartLimits> = {}): MultipartLimits {
  const descriptors = Object.getOwnPropertyDescriptors(options);
  if (options === null || ![null, Object.prototype].includes(Object.getPrototypeOf(options))) throw new TypeError('multipart limits must be plain data');
  const limits = { ...DEFAULT_MULTIPART_LIMITS } as Record<string, number>;
  for (const key of Reflect.ownKeys(descriptors)) {
    const descriptor = descriptors[key as string]!;
    if (typeof key !== 'string' || !Object.hasOwn(limits, key) || !descriptor.enumerable || !('value' in descriptor) || !Number.isSafeInteger(descriptor.value) || descriptor.value < (key === 'maxFiles' ? 0 : 1) || descriptor.value > 2_147_483_647) throw new TypeError('invalid multipart limit');
    limits[key] = descriptor.value;
  }
  if (limits.maxFileBytes! > limits.maxTotalFileBytes! || limits.maxTotalFileBytes! > limits.maxBytes! || limits.maxFiles! > limits.maxParts!) throw new TypeError('inconsistent multipart limits');
  return Object.freeze(limits) as MultipartLimits;
}

/** Header-only gate, before authentication or acquiring request storage. */
export function assertMultipartTransport(request: Request, limits: MultipartLimits): void {
  const contentType = request.headers.get('content-type') ?? '';
  if (contentType.length > 256) throw new WireError(415, 'INVALID_MULTIPART_BOUNDARY');
  const parts = contentType.split(';').map((part) => part.trim());
  if (parts.shift()?.toLowerCase() !== 'multipart/form-data' || parts.length !== 1) throw new WireError(415, 'UNSUPPORTED_MEDIA_TYPE');
  const match = /^boundary=(?:"([A-Za-z0-9'()+_,./:=? -]{1,70})"|([A-Za-z0-9'+_.-]{1,70}))$/i.exec(parts[0]!);
  const boundary = match?.[1] ?? match?.[2];
  if (boundary === undefined || boundary.endsWith(' ')) throw new WireError(415, 'INVALID_MULTIPART_BOUNDARY');
  const encoding = request.headers.get('content-encoding')?.trim().toLowerCase();
  if (encoding !== undefined && encoding !== '' && encoding !== 'identity') throw new WireError(415, 'UNSUPPORTED_CONTENT_ENCODING');
  const length = request.headers.get('content-length');
  if (length !== null && (!/^[0-9]+$/.test(length) || BigInt(length) > BigInt(limits.maxBytes))) throw new WireError(413, 'BODY_TOO_LARGE');
}
