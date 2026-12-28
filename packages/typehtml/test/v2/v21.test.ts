import { test, expect } from 'bun:test';
import { submit, submitDetailed, MEDIA } from '../../src/v2/client.ts';
test('bounded, single attempt outcomes', async () => {
  const call = (send: () => Promise<Response>, signal?: AbortSignal) =>
    submitDetailed({ formId: 'a', actionId: 's', url: '/s', digest: 'd', multipart: false }, new URLSearchParams(), {
      origin: 'https://x.test',
      send,
      signal,
    });
  expect(await call(async () => new Response(null, { status: 429, headers: { 'Retry-After': '4' } }))).toEqual({
    kind: 'rate-limited',
    retryAfter: { kind: 'delay', seconds: 4 },
  });
  expect(
    await call(async () => new Response(null, { status: 409, headers: { 'TypeHTML-Conflict': 'REVISION_CONFLICT' } })),
  ).toEqual({ kind: 'conflict', reason: 'REVISION_CONFLICT' });
  let calls = 0;
  expect(
    (
      await call(async () => {
        calls++;
        throw Error();
      })
    ).kind,
  ).toBe('transport-error');
  expect(
    (
      await call(async () => {
        calls++;
        throw Error();
      }, AbortSignal.abort())
    ).kind,
  ).toBe('cancelled');
  expect(calls).toBe(1);
  let cancelled = false;
  expect(
    (
      await call(
        async () =>
          new Response(
            new ReadableStream({
              pull(c) {
                c.enqueue(new Uint8Array(65536));
              },
              cancel() {
                cancelled = true;
              },
            }),
            { headers: { 'Content-Type': MEDIA } },
          ),
      )
    ).kind,
  ).toBe('protocol-error');
  expect(cancelled).toBe(true);
});

test('both submission APIs cancel unread bodies with an unexpected media type', async () => {
  const target = { formId: 'a', actionId: 's', url: '/s', digest: 'd', multipart: false };
  let cancellations = 0;
  const options = {
    origin: 'https://x.test',
    send: async () => new Response(new ReadableStream<Uint8Array>({
      cancel() { cancellations++; },
    }), { headers: { 'Content-Type': 'text/html' } }),
  };
  await expect(submit(target, new URLSearchParams(), options)).rejects.toThrow('unexpected response 200');
  expect(cancellations).toBe(1);
  expect(await submitDetailed(target, new URLSearchParams(), options)).toEqual({ kind: 'protocol-error' });
  expect(cancellations).toBe(2);
});

test('submitDetailed cancels a response returned after the request was aborted', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled during send');
  const cancellations: unknown[] = [];
  const response = new Response(new ReadableStream<Uint8Array>({
    cancel(value) { cancellations.push(value); },
  }), { headers: { 'Content-Type': MEDIA } });
  const result = await submitDetailed(
    { formId: 'a', actionId: 's', url: '/s', digest: 'd', multipart: false },
    new URLSearchParams(),
    {
      origin: 'https://x.test',
      signal: controller.signal,
      send: async () => {
        controller.abort(reason);
        return response;
      },
    },
  );
  expect(result).toEqual({ kind: 'cancelled' });
  expect(cancellations).toHaveLength(1);
  expect(cancellations[0]).toBe(reason);
  expect(response.body?.locked).toBe(false);
});

test('submit skips pre-aborted sends and discards responses that arrive after abort', async () => {
  const target = { formId: 'a', actionId: 's', url: '/s', digest: 'd', multipart: false };
  const origin = 'https://x.test';
  const controller = new AbortController();
  const reason = new Error('stop submission');
  const cancellations: unknown[] = [];
  let calls = 0;
  const send = async () => {
    calls++;
    controller.abort(reason);
    return new Response(new ReadableStream<Uint8Array>({
      cancel(value) { cancellations.push(value); },
    }), { headers: { 'Content-Type': MEDIA } });
  };
  await expect(submit(target, new URLSearchParams(), { origin, send, signal: AbortSignal.abort(reason) }))
    .rejects.toBe(reason);
  expect(calls).toBe(0);
  await expect(submit(target, new URLSearchParams(), { origin, send, signal: controller.signal }))
    .rejects.toBe(reason);
  expect(calls).toBe(1);
  expect(cancellations).toEqual([reason]);
});

test('aborting a pending body read releases the reader in both submission APIs', async () => {
  const target = { formId: 'a', actionId: 's', url: '/s', digest: 'd', multipart: false };
  for (const api of [submit, submitDetailed]) {
    const controller = new AbortController();
    const reason = new Error('stop reading');
    const started = Promise.withResolvers<void>();
    const cancellations: unknown[] = [];
    const response = new Response(new ReadableStream<Uint8Array>({
      pull() { started.resolve(); },
      cancel(value) { cancellations.push(value); },
    }, { highWaterMark: 0 }), { headers: { 'Content-Type': MEDIA } });
    const pending = api(target, new URLSearchParams(), {
      origin: 'https://x.test',
      signal: controller.signal,
      send: async () => response,
    });
    await started.promise;
    expect(response.body?.locked).toBe(true);
    controller.abort(reason);
    if (api === submit) await expect(pending).rejects.toBe(reason);
    else expect(await pending).toEqual({ kind: 'cancelled' });
    expect(cancellations).toEqual([reason]);
    expect(response.body?.locked).toBe(false);
  }
});
