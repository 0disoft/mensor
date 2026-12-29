import { expect, test } from 'bun:test';
import { OutputValidationError } from '../../src/runtime/output.ts';
import { SqliteIdempotencyStore } from '../../src/adapter/sqlite/idempotency-store.ts';
import { verifyIdempotencyStore } from '../../src/testing/index.ts';
import * as api from '../../src/fetch.ts';
import { createContractFormRouter as nodeRouter } from '../../src/form/contract-router.ts';
import { idempotencyDigest } from '../../src/form/idempotency.ts';

test('portable store checks cover SQLite, asynchronous adapters and reject broken fencing', async () => {
  const db = new SqliteIdempotencyStore(':memory:');
  try {
    const report = await verifyIdempotencyStore(db, { digest: idempotencyDigest });
    expect(report.checks).toHaveLength(15);
    const memory = new api.InMemoryIdempotencyStore();
    const store: api.IdempotencyStore = {
      claim: async (...args) => memory.claim(...args),
      complete: async (...args) => memory.complete(...args),
      markUnknown: async (...args) => memory.markUnknown(...args),
    };
    expect(await verifyIdempotencyStore(store)).toEqual(report);
    await expect(verifyIdempotencyStore({ ...store, complete: () => true })).rejects.toThrow('stale completion');
    await expect(verifyIdempotencyStore({ ...store, claim: () => ({ status: 'claimed' }) })).rejects.toThrow('one concurrent winner');
    await expect(verifyIdempotencyStore(store, { digest: () => 'bad' })).rejects.toThrow('canonical SHA-256');
  } finally { db.close(); }
});

test('store verifier stops before claiming when cancelled during hashing', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled during digest');
  let claims = 0;
  const store: api.IdempotencyStore = {
    claim() { claims++; return { status: 'claimed' }; },
    complete: () => false, markUnknown: () => false,
  };
  await expect(verifyIdempotencyStore(store, {
    signal: controller.signal,
    digest(input) { controller.abort(reason); return idempotencyDigest(input); },
  })).rejects.toBe(reason);
  expect(claims).toBe(0);
});

test('store verifier releases a stalled completion on abort and never continues after late settlement', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled while waiting for store');
  const memory = new api.InMemoryIdempotencyStore();
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<boolean>();
  let followUps = 0;
  const verification = verifyIdempotencyStore({
    claim: value => memory.claim(value),
    complete() { started.resolve(); return late.promise; },
    markUnknown() { followUps++; return false; },
  }, { signal: controller.signal });
  await started.promise;
  controller.abort(reason);
  try { await expect(verification).rejects.toBe(reason); }
  finally { late.resolve(false); }
  await Promise.resolve();
  expect(followUps).toBe(0);
});

const origin = 'https://orders.test';
const action = { path: '/send', label: 'Send', output: {
  type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'string' } },
} } as const;
const base = { format: 'typehtml-form/2', formId: 'orders', primaryActionId: 'send',
  protocol: { requestKey: 'required' }, actions: { send: action } } as const;
const common = { allowedOrigins: [origin], authenticate: () => ({ id: 'buyer' }), csrfToken: () => 'fixture' };

test('Fetch uses explicit upload identity and disposes every upload on replay and conflict', async () => {
  const contract = await api.defineFormContract({ ...base, fields: {}, multipart: {}, uploads: { invoice: { required: true } } });
  const form = api.bindContractAction(contract, 'send', { inferUploads: true, async validateDecoded(input) {
    const content = await new Response(input.invoice.stream()).arrayBuffer();
    return { value: { invoice: input.invoice, digest: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', content))) } };
  } });
  let effects = 0, disposed = 0;
  const store = new api.InMemoryIdempotencyStore();
  const handler = api.createContractFormRouter(contract, { ...common, uploadStore: {
    async open(metadata) {
      const chunks: BlobPart[] = [];
      return {
        async write(chunk) { chunks.push(chunk.slice()); },
        async finish() {
          const blob = new Blob(chunks);
          return { ...metadata, kind: 'typehtml-upload/1', size: blob.size, stream: () => blob.stream() };
        },
        async dispose() { disposed++; },
      };
    },
  } }, prepare => ({ send: prepare<typeof form.input, typeof form.output, { receipt: string }>(form, {
    authorize: () => true, execute: () => ({ receipt: String(++effects) }),
    project: value => value, success: value => ({ location: '/receipt/' + value.receipt }),
    idempotency: { store, principalScope: p => p.id, identifyInput: input => ({ digest: input.digest }) },
  }) }));
  const key = api.createIdempotencyKey();
  const submit = (text: string) => {
    const body = new FormData();
    body.set('_bc_request', key);
    body.set('_bc_csrf', 'fixture');
    body.set('invoice', new Blob([text]), 'same.txt');
    return handler(new Request(origin + '/send', { method: 'POST', headers: { Origin: origin }, body }));
  };
  expect((await submit('abc')).status).toBe(303);
  expect((await submit('abc')).headers.get('location')).toBe('/receipt/1');
  expect((await submit('def')).status).toBe(409);
  expect(effects).toBe(1);
  expect(disposed).toBe(3);
});

test('Fetch and Node routers share a claim, reauthorize replay and isolate principals', async () => {
  const contract = await api.defineFormContract({ ...base, fields: { reason: { type: 'string', required: true } } });
  const form = api.bindContractAction(contract, 'send', { validateDecoded: input => ({ value: input }) });
  const store = new SqliteIdempotencyStore(':memory:');
  let user = 'buyer', allowed = true, effects = 0;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const configure = (prepare: api.PrepareFetchRouteAction<{ id: string }>) => ({
    send: prepare<typeof form.input, typeof form.output, { receipt: string }>(form, {
      authorize: () => allowed,
      async execute({ signal }) {
        effects++;
        started.resolve();
        await release.promise;
        signal?.throwIfAborted();
        return { receipt: String(effects) };
      },
      project: value => value, success: value => ({ location: '/receipt/' + value.receipt }),
      idempotency: { store, principalScope: p => p.id },
    }),
  });
  const guards = { ...common, authenticate: () => ({ id: user }) };
  const fetchHandler = api.createContractFormRouter(contract, guards, configure);
  const nodeHandler = nodeRouter(contract, guards, configure);
  const key = api.createIdempotencyKey();
  const post = (reason = '한😀') => new Request(origin + '/send', {
    method: 'POST', headers: { Origin: origin },
    body: new URLSearchParams({ reason, _bc_csrf: 'fixture', _bc_request: key }),
  });
  const pending = fetchHandler(post());
  try {
    await Promise.race([started.promise, pending.then(() => { throw new Error('expected a pending effect'); })]);
    const busy = await nodeHandler(post());
    expect(busy.status).toBe(409);
    expect(await busy.text()).toContain('IDEMPOTENCY_BUSY');
    release.resolve();
    expect((await pending).status).toBe(303);
    expect((await nodeHandler(post())).headers.get('location')).toBe('/receipt/1');
    allowed = false;
    expect((await fetchHandler(post())).status).toBe(404);
    allowed = true;
    expect((await fetchHandler(post('different'))).status).toBe(409);
    expect(effects).toBe(1);
    user = 'other';
    expect((await fetchHandler(post())).headers.get('location')).toBe('/receipt/2');
    expect(effects).toBe(2);
  } finally {
    release.resolve();
    await pending;
    store.close();
  }
});

test('Fetch revalidates public output on every replay after a committed effect', async () => {
  const contract = await api.defineFormContract({
    ...base, fields: { reason: { type: 'string', required: true } },
    actions: { send: { ...action, output: { ...action.output,
      properties: { receipt: { type: 'string', minLength: 1 } },
    } } },
  });
  const form = api.bindContractAction(contract, 'send', { validateDecoded: input => ({ value: input }) });
  const store = new api.InMemoryIdempotencyStore();
  const errors: unknown[] = [];
  const projected: number[] = [];
  let effects = 0, successes = 0, valid = false;
  const handler = api.createContractFormRouter(contract, { ...common, onError: error => errors.push(error) },
    prepare => ({ send: prepare<typeof form.input, typeof form.output, { id: number }>(form, {
      authorize: () => true,
      idempotency: { store, principalScope: p => p.id },
      execute: () => ({ id: ++effects }),
      project: ({ id }) => {
        projected.push(id);
        return { receipt: valid ? String(id) : '' };
      },
      success: ({ receipt }) => { successes++; return { location: '/receipt/' + receipt }; },
    }) }));
  const key = api.createIdempotencyKey();
  const post = () => handler(new Request(origin + '/send', {
    method: 'POST', headers: { Origin: origin },
    body: new URLSearchParams({ reason: 'paper', _bc_csrf: 'fixture', _bc_request: key }),
  }));
  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = await post();
    expect(failed.status).toBe(500);
    expect(failed.headers.get('location')).toBeNull();
    expect(effects).toBe(1);
    expect(successes).toBe(0);
    expect(errors[attempt]).toBeInstanceOf(OutputValidationError);
    expect(errors[attempt]).toHaveProperty('path', '$.receipt');
    expect(errors[attempt]).toHaveProperty('message', '$.receipt: must be at least 1 characters');
  }
  valid = true;
  const recovered = await post();
  expect(recovered.status).toBe(303);
  expect(recovered.headers.get('location')).toBe('/receipt/1');
  expect(projected).toEqual([1, 1, 1]);
  expect(effects).toBe(1);
  expect(successes).toBe(1);
  expect(errors).toHaveLength(2);
});
