import type { Graph } from './graph.ts';
import { controlName, type Address, type Issue } from './address.ts';
import { successLocation } from '../form/location.ts';
import { SubmissionHttpError, SubmissionTransportError } from '../form/submission-failure.ts';
import { DEFAULT_MAX_BYTES, decodeStrictJson } from '../contract/strict-json-data.ts';

import { protocolFor, v3Protocol } from '../form/action-protocol.ts';
export { v2Media as MEDIA } from '../form/action-protocol.ts';
export interface Target {
  readonly formId: string;
  readonly actionId: string;
  readonly digest: string;
  readonly url: string;
  readonly multipart: boolean;
}
export function browserTarget(graph: Graph, actionId: string): Target {
  const plan = graph.plans[actionId];
  if (!plan) throw new TypeError('unknown action');
  return { ...(protocolFor(plan) === v3Protocol && { protocol: v3Protocol.transport }), formId: graph.definition.id, actionId, digest: plan.digest, url: plan.url, multipart: !!plan.multipart };
}
export { controlName };
export type Result =
  | { status: 'success'; location: string; revision: string }
  | { status: 'invalid'; issues: readonly Issue[]; revision: string };
export async function bounded(response: Response, signal?: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw new TypeError('missing response');
  const abort = () => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  let bytes = new Uint8Array(4096),
    size = 0;
  try {
    if (signal?.aborted) abort();
    while (true) {
      const { done, value } = await reader.read().catch((cause) => {
        signal?.throwIfAborted();
        throw new SubmissionTransportError(cause);
      });
      signal?.throwIfAborted();
      if (done) return bytes.subarray(0, size);
      if (size + value.length > DEFAULT_MAX_BYTES) {
        void reader.cancel().catch(() => {});
        throw new TypeError('response too large');
      }
      if (size + value.length > bytes.length) {
        const next = new Uint8Array(Math.min(DEFAULT_MAX_BYTES, Math.max(bytes.length * 2, size + value.length)));
        next.set(bytes);
        bytes = next;
      }
      bytes.set(value, size);
      size += value.length;
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}
export async function readResult(response: Response, target: Target, origin: string, signal?: AbortSignal): Promise<Result> {
  return parseResult(response, target, origin, signal);
}
async function parseResult(response: Response, target: Target, origin: string, signal?: AbortSignal): Promise<Result> {
  const protocol = protocolFor(target);
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== protocol.media) {
    void response.body?.cancel().catch(() => {});
    throw new TypeError('unexpected response ' + response.status);
  }
  const value = decodeStrictJson(await bounded(response, signal), { integerOnly: true });
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.format !== protocol.result ||
    value.formId !== target.formId ||
    value.actionId !== target.actionId ||
    value.contractDigest !== target.digest ||
    typeof value.revision !== 'string'
  )
    throw new TypeError('stale or invalid action response');
  const revision = value.revision;
  if (response.status === 200 && value.status === 'success' && typeof value.location === 'string')
    return { status: 'success', revision, location: successLocation({ location: value.location }, origin) };
  if (response.status !== 422 || value.status !== 'invalid' || !Array.isArray(value.issues) || !value.issues.length)
    throw new TypeError('unexpected action response');
  const issues = value.issues.map((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      typeof item.code !== 'string' ||
      !Array.isArray(item.address)
    )
      throw new TypeError('invalid issue');
    const address = item.address as unknown as Address;
    controlName(address);
    return { code: item.code, address };
  });
  return { status: 'invalid', revision, issues };
}
export async function submit(...args: Parameters<typeof prepare>) {
  const { request, origin } = prepare(...args);
  request.signal.throwIfAborted();
  const response = await (args[2]?.send ?? fetch)(request);
  if (request.signal.aborted) {
    void response.body?.cancel(request.signal.reason).catch(() => {});
    request.signal.throwIfAborted();
  }
  const result = await parseResult(response, args[0], origin, request.signal);
  request.signal.throwIfAborted();
  return result;
}
export async function submitDetailed(...args: Parameters<typeof prepare>) {
  const opts = args[2];
  let phase: 'prepare' | 'send' | 'read' = 'prepare';
  try {
    const { request, origin } = prepare(...args);
    request.signal.throwIfAborted();
    phase = 'send';
    const response = await (opts?.send ?? fetch)(request);
    phase = 'read';
    if (request.signal.aborted) {
      void response.body?.cancel(request.signal.reason).catch(() => {});
      return { kind: 'cancelled' } as const;
    }
    const status = response.status;
    if (status !== 200 && status !== 422) {
      void response.body?.cancel().catch(() => {});
      if (status === 429)
        return {
          kind: 'rate-limited',
          retryAfter: new SubmissionHttpError(status, response.headers.get('Retry-After')).retryAfter,
        } as const;
      if (status === 409) {
        const code = response.headers.get('TypeHTML-Conflict');
        return {
          kind: 'conflict',
          reason:
            code === 'REVISION_CONFLICT' ||
            code === 'STEP_CONFLICT' ||
            code === 'RECEIPT_REVIEW_REQUIRED' ||
            code === 'RECEIPT_MIGRATION_REQUIRED'
              ? code
              : 'unknown',
        } as const;
      }
      return { kind: 'http-error', status } as const;
    }
    const result = await parseResult(response, args[0], origin, request.signal);
    request.signal.throwIfAborted();
    return result.status === 'invalid'
      ? ({ kind: 'invalid', ...result } as const)
      : ({ kind: 'success', ...result } as const);
  } catch (error) {
    if (opts?.signal?.aborted) return { kind: 'cancelled' } as const;
    return phase === 'send' || error instanceof SubmissionTransportError
      ? ({ kind: 'transport-error' } as const)
      : ({ kind: 'protocol-error' } as const);
  }
}
function prepare(
  target: Target,
  body: FormData | URLSearchParams,
  options: {
    origin?: string;
    signal?: AbortSignal;
    send?: (request: Request) => Promise<Response>;
  } = {},
) {
  const origin = options.origin ?? globalThis.location.origin;
  const url = new URL(target.url, origin);
  if (url.origin !== origin || url.pathname !== target.url || target.multipart !== body instanceof FormData)
    throw new TypeError('unexpected form target or encoding');
  const request = new Request(url, {
    method: 'POST',
    headers: { Accept: protocolFor(target).media },
    body,
    signal: options.signal,
    redirect: 'error',
    mode: 'same-origin',
  });
  return { request, origin };
}
