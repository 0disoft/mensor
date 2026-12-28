import { test, expect, vi } from 'bun:test';
import { defineForm } from '../../src/v3/graph.ts';
import { createRouter } from '../../src/v3/runtime.ts';
import { defineActions } from '../../src/v3/actions.ts';
import { MEDIA, browserTarget, submit, patchEnvelope, snapshot } from '../../src/v3/browser.ts';
import * as old from '../../src/v2/index.ts';
import { base } from './graph.test.ts';
const origin = 'https://example.test';
const common = { allowedOrigins: [origin], authenticate: () => ({ id: 1 }), csrfToken: () => 'token' };
const hooks = { ...common, authorize: () => true, success: () => ({ location: '/ok' }) };
const post = (url: string, body: URLSearchParams, accept = MEDIA) =>
  new Request(origin + url, { method: 'POST', body, headers: { origin, accept } });
test('native and enhanced paths use IDs and the application sees typed names', async () => {
  const g = await defineForm(base);
  const values: number[] = [];
  const handle = defineActions(g, common, {
    save: {
      authorize: () => true,
      execute({ input }) {
        values.push(input.qty);
        return {};
      },
      success: hooks.success,
    },
  });
  const t = browserTarget(g, 'save');
  const send = async (request: Request) => {
    request.headers.set('Origin', origin);
    return handle(request);
  };
  const body = new URLSearchParams('_bc_csrf=token&f17=2');
  expect((await handle(post(t.url, body, 'text/html'))).status).toBe(303);
  expect((await submit(t, body, { send, origin })).status).toBe('success');
  const invalid = await handle(post(t.url, new URLSearchParams('_bc_csrf=token')));
  expect(invalid.status).toBe(422);
  expect(invalid.headers.get('content-type')).toBe(MEDIA);
  expect(await invalid.json()).toMatchObject({
    format: 'typehtml-submission-result/4',
    issues: [{ address: [{ field: 'f17' }], code: 'REQUIRED' }],
  });
  expect((await handle(post(t.url, new URLSearchParams('_bc_csrf=token&qty=3')))).status).toBe(400);
  expect(values).toEqual([2, 2]);
});
test('patch provenance and validated versions are checked before execution', async () => {
  let calls = 0,
    writes = 0;
  const build = (validationVersion: string) =>
    defineForm({
      ...base,
      fields: { ...base.fields, f2: { name: 'note', type: 'string' } },
      actions: { save: { ...base.actions.save, patch: true, validationVersion, rules: { check: ['f17'] } } },
    });
  const g = await build('new'),
    p = g.plans.save!,
    prior = (await build('old')).plans.save!;
  const s = snapshot(p, '1', [{ key: 'f17', value: '1' }]);
  let validatedVersion = prior.validationDigest;
  const handle = createRouter(g, {
    ...hooks,
    snapshot: () => ({ ...s, validatedVersion }),
    rules: {
      check: () => {
        calls++;
        return [];
      },
    },
    execute: () => ++writes,
  });
  const send = (patch: unknown) =>
    handle(
      post(p.url, new URLSearchParams({ _bc_csrf: 'token', _bc_revision: '1', _bc_patch: JSON.stringify(patch) })),
    );
  const patch = patchEnvelope(p, '1', [{ op: 'set', name: 'f2', values: ['memo'] }]);
  for (const bad of [
    patch.changes,
    { ...patch, contractDigest: prior.digest },
    { ...patch, actionId: 'other' },
    { ...patch, revision: 'old' },
  ])
    expect((await send(bad)).status).toBe(400);
  expect(writes).toBe(0);
  expect((await send(patch)).status).toBe(200);
  expect(calls).toBe(1);
  validatedVersion = p.validationDigest;
  expect((await send(patch)).status).toBe(200);
  expect(calls).toBe(1);
});
test('shared operation scope prevents replay across versions and alias changes', async () => {
  const store = new old.InMemoryIdempotencyStore();
  let writes = 0;
  const withReceipts = { ...hooks, receipts: { store, principalScope: () => 'owner' }, execute: () => ++writes };
  const run = async (name: string, qty: number, executionVersion = '1', key = 'abcdefghijklmnop') => {
    const g = await defineForm({
      ...base,
      fields: { f17: { ...base.fields.f17, name } },
      actions: { save: { ...base.actions.save, executionVersion, requestKey: true } },
    });
    return (
      await createRouter(
        g,
        withReceipts,
      )(post(g.plans.save!.url, new URLSearchParams({ _bc_csrf: 'token', _bc_request: key, f17: String(qty) })))
    ).status;
  };
  expect(await run('qty', 1)).toBe(200);
  expect(await run('amount', 1)).toBe(200);
  expect(await run('qty', 2)).toBe(409);
  expect(await run('qty', 1, '2')).toBe(409);
  expect(writes).toBe(1);
  const legacy = await old.defineForm({
    format: 'typehtml-form/3',
    id: base.id,
    fields: { qty: { type: 'integer' } },
    actions: { save: { path: '/save', output: 'opaque', requestKey: true } },
  });
  const key = 'oldrequestkey1234';
  expect(
    (
      await old.createRouter(
        legacy,
        withReceipts,
      )(post(legacy.plans.save!.url, new URLSearchParams({ _bc_csrf: 'token', _bc_request: key, qty: '1' }), old.MEDIA))
    ).status,
  ).toBe(200);
  expect(await run('qty', 1, '1', key)).toBe(409);
  expect(writes).toBe(2);
});

test('row order participates in the operation identity', async () => {
  const g = await defineForm({
    ...base,
    fields: {
      items: {
        type: 'collection',
        name: 'rows',
        key: 'f1',
        maxItems: 2,
        fields: { f1: { name: 'id', type: 'string', required: true } },
      },
    },
    actions: { save: { ...base.actions.save, requestKey: true } },
  });
  let writes = 0;
  const handle = createRouter(g, {
    ...hooks,
    receipts: { store: new old.InMemoryIdempotencyStore(), principalScope: () => 'owner' },
    execute: () => ++writes,
  });
  const send = (rows: string[]) =>
    handle(
      post(g.plans.save!.url, new URLSearchParams('_bc_csrf=token&_bc_request=abcdefghijklmnop&' + rows.join('&'))),
    );
  const rows = ['items{QQ}.f1=A', 'items{Qg}.f1=B'];
  expect((await send(rows)).status).toBe(200);
  expect((await send(rows.reverse())).status).toBe(409);
  expect(writes).toBe(1);
});

test('detailed submission reports a mismatched target without sending or throwing', async () => {
  const graph = await defineForm(base);
  const target = { ...browserTarget(graph, 'save'), url: '/wrong' };
  let sent = 0;
  const { submitDetailed } = await import('../../src/v3/browser.ts');
  const result = await submitDetailed(target, new URLSearchParams(), {
    origin,
    send: async () => {
      sent++;
      return new Response();
    },
  });
  expect(result.kind).toBe('protocol-error');
  expect(sent).toBe(0);
});

test('clients recognize equivalent response media types without accepting another protocol', async () => {
  const modern = await defineForm(base);
  const legacy = await old.defineForm({
    format: 'typehtml-form/3',
    id: base.id,
    fields: { f17: { type: 'integer', required: true } },
    actions: { save: { path: '/save', output: 'opaque' } },
  });
  const handler = { ...hooks, execute: () => ({}) };
  for (const [target, route, media, other] of [
    [browserTarget(modern, 'save'), createRouter(modern, handler), MEDIA, old.MEDIA],
    [old.browserTarget(legacy, 'save'), old.createRouter(legacy, handler), old.MEDIA, MEDIA],
  ] as const) {
    const read = async (value: string, type: string) => {
      const response = await route(post(target.url, new URLSearchParams('_bc_csrf=token' + value), media));
      response.headers.set('Content-Type', type);
      return old.readResult(response, target, origin);
    };
    expect((await read('&f17=1', media.toUpperCase())).status).toBe('success');
    expect(await read('', media + ' ; charset=utf-8')).toMatchObject({
      status: 'invalid', issues: [{ address: [{ field: 'f17' }], code: 'REQUIRED' }],
    });
    await expect(read('', other)).rejects.toThrow('unexpected response');
    await expect(read('', media + 'extra')).rejects.toThrow('unexpected response');
  }
});

test('routers negotiate explicit structured media by quality on success and validation errors', async () => {
  const modern = await defineForm(base);
  const legacy = await old.defineForm({
    format: 'typehtml-form/3',
    id: base.id,
    fields: { f17: { type: 'integer', required: true } },
    actions: { save: { path: '/save', output: 'opaque' } },
  });
  const handler = { ...hooks, execute: () => ({}) };
  for (const [url, route, media] of [
    [modern.plans.save!.url, createRouter(modern, handler), MEDIA],
    [legacy.plans.save!.url, old.createRouter(legacy, handler), old.MEDIA],
  ] as const) {
    const send = (accept: string, suffix = '&f17=1') =>
      route(post(url, new URLSearchParams('_bc_csrf=token' + suffix), accept));
    for (const accept of [media.toUpperCase(), media + ';q=1', 'text/html;q=0.3, ' + media + ';q=0.8']) {
      const response = await send(accept);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(media);
      const invalid = await send(accept, '');
      expect(invalid.status).toBe(422);
      expect(await invalid.json()).toMatchObject({ status: 'invalid' });
    }
    for (const accept of ['*/*', 'text/html, ' + media + ';q=0.2', media + ';q=0, text/html']) {
      expect((await send(accept)).status).toBe(303);
      expect((await send(accept, '')).headers.get('content-type')).toContain('text/html');
    }
  }
});

test('keyed action handlers receive the bounded operation signal and the original request', async () => {
  const graph = await defineForm({
    ...base,
    actions: { save: { ...base.actions.save, requestKey: true } },
  });
  const controller = new AbortController();
  const body = new URLSearchParams('_bc_csrf=token&_bc_request=abcdefghijklmnop&f17=2');
  const request = new Request(post(graph.plans.save!.url, body), { signal: controller.signal });
  const started = Promise.withResolvers<{ signal: AbortSignal; request: Request }>();
  const handler = defineActions(graph, {
    ...common,
    receipts: { store: new old.InMemoryIdempotencyStore(), principalScope: () => 'owner' },
  }, {
    save: {
      authorize: () => true,
      execute(ctx) {
        started.resolve(ctx);
        return new Promise<never>((_, reject) => {
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
        });
      },
      success: hooks.success,
    },
  });
  const pending = handler(request);
  const ctx = await started.promise;
  const reason = new Error('client disconnected');
  controller.abort(reason);
  expect((await pending).status).toBe(500);
  expect(ctx.request).toBe(request);
  expect(ctx.signal).not.toBe(request.signal);
  expect(ctx.signal.aborted).toBe(true);
  expect(ctx.signal.reason).toBe(reason);
  expect((await handler(post(graph.plans.save!.url, body))).status).toBe(409);
});

test('receipt deadline stops late writes without disconnecting the client or reopening the key', async () => {
  const graph = await defineForm({
    ...base,
    actions: { save: { ...base.actions.save, requestKey: true } },
  });
  const started = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const errors: unknown[] = [];
  let calls = 0;
  let writes = 0;
  const handler = defineActions(graph, {
    ...common,
    onError: error => errors.push(error),
    receipts: { store: new old.InMemoryIdempotencyStore(), principalScope: () => 'owner' },
  }, {
    save: {
      authorize: () => true,
      async execute({ signal }) {
        calls++;
        started.resolve(signal);
        await release.promise;
        try {
          signal.throwIfAborted();
          writes++;
          return {};
        } finally {
          finished.resolve();
        }
      },
      success: hooks.success,
    },
  });
  const makeRequest = () => post(graph.plans.save!.url,
    new URLSearchParams('_bc_csrf=token&_bc_request=abcdefghijklmnop&f17=2'));
  const request = makeRequest();
  vi.useFakeTimers();
  try {
    const pending = handler(request);
    const signal = await started.promise;
    vi.advanceTimersByTime(29_999);
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toMatchObject({ code: 'IDEMPOTENCY_TIMEOUT', cause: { name: 'TimeoutError' } });
    expect(request.signal.aborted).toBe(false);
    expect((await pending).status).toBe(503);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(signal.reason);
    release.resolve();
    await finished.promise;
    expect((await handler(makeRequest())).status).toBe(409);
    expect(calls).toBe(1);
    expect(writes).toBe(0);
  } finally {
    release.resolve();
    vi.useRealTimers();
  }
});
