import { test, expect } from 'bun:test';
import {
  reviewForward,
  createTransitionRouter,
  createRouter,
  defineForm,
  MEDIA,
  InMemoryIdempotencyStore,
  snapshot,
  patchEnvelope,
  readResult,
  browserTarget,
  type Graph,
  type Definition,
} from '../../src/v3/index.ts';
import { base } from './graph.test.ts';

const origin = 'https://a.test';
const common = {
  allowedOrigins: [origin],
  authenticate: () => ({ id: 'a' }),
  csrfToken: () => 'token',
  authorize: () => true,
  success: () => ({ location: '/done' }),
};
const old = {
  ...base,
  actions: { save: { ...base.actions.save, requestKey: true, validationVersion: '1', rules: { min: ['f17'] } } },
};
const latest = {
  ...old,
  fields: { f17: { ...base.fields.f17, name: 'amount', maximum: 9 } },
  actions: { save: { ...old.actions.save, validationVersion: '2', rules: { max: ['f17'] } } },
};
function post(graph: Graph, body: string, accept = MEDIA) {
  return new Request(origin + graph.plans.save!.url, {
    method: 'POST',
    headers: { origin, accept },
    body: new URLSearchParams(
      '_bc_csrf=token&' + (graph.plans.save!.action.requestKey ? '_bc_request=abcdefghijklmnop&' : '') + body,
    ),
  });
}
const error = (code: string) => [{ address: [{ field: 'f17' }], code }];

test('old tabs validate both plans, run current authorization and share execution with direct retries', async () => {
  const source = await defineForm(old),
    current = await defineForm(latest);
  const approval = await reviewForward(source, current, 'save');
  expect(approval.history?.changes).toEqual([{ id: 'f17', from: 'qty', to: 'amount' }]);
  let writes = 0,
    allowed = true,
    enabled = true,
    legacy = 0;
  const log: string[] = [];
  const store = new InMemoryIdempotencyStore();
  const handler = await createTransitionRouter(
    current,
    {
      ...common,
      receipts: { store, principalScope: (p) => p.id },
      rules: {
        max: (input) => {
          log.push('current');
          return JSON.stringify(input) === JSON.stringify({ amount: 8 }) ? error('MAX') : [];
        },
      },
      authorize: (ctx) => {
        log.push('authorize');
        expect(ctx.plan).toBe(current.plans.save!);
        return allowed;
      },
      execute: (ctx) => {
        writes++;
        expect(ctx.input).toEqual({ amount: 3 });
        return { value: 3 };
      },
    },
    [
      {
        source,
        approval,
        rules: {
          min: (input) => {
            log.push('source');
            return JSON.stringify(input) === JSON.stringify({ qty: 1 }) ? error('MIN') : [];
          },
        },
        invalid: (issues, p) => p.url + issues[0]!.code,
        enabled: () => enabled,
        fallback: async (req) => {
          legacy++;
          expect(req.bodyUsed).toBe(false);
          return new Response('old');
        },
      },
    ],
  );
  const target = browserTarget(source, 'save');
  for (const [value, code] of [
    [1, 'MIN'],
    [8, 'MAX'],
    [10, 'MAXIMUM'],
  ] as const) {
    const response = await handler(post(source, 'f17=' + value));
    expect(response.status).toBe(422);
    expect(await readResult(response, target, origin)).toMatchObject({ status: 'invalid', issues: error(code) });
  }
  expect(log).toEqual(['source', 'source', 'current', 'source']);
  const invalid = await handler(post(source, 'f17=8', 'text/html'));
  expect(invalid.status).toBe(422);
  expect(await invalid.text()).toBe(target.url + 'MAX');
  expect(writes).toBe(0);
  const first = await handler(post(source, 'f17=3'));
  expect(first.status).toBe(200);
  expect(first.headers.get('typehtml-forward')).toBe(approval.digest);
  expect(await readResult(first, target, origin)).toMatchObject({ status: 'success', location: '/done' });
  const native = await handler(post(source, 'f17=3', 'text/html'));
  expect(native.status).toBe(303);
  expect(native.headers.get('location')).toBe('/done');
  expect((await handler(post(current, 'f17=3'))).status).toBe(200);
  expect((await handler(post(source, 'f17=4'))).status).toBe(409);
  allowed = false;
  expect((await handler(post(source, 'f17=3'))).status).toBe(404);
  expect(writes).toBe(1);
  expect(legacy).toBe(0);
  enabled = false;
  expect(await (await handler(post(source, 'f17=3'))).text()).toBe('old');
  expect(legacy).toBe(1);
});
test('prior receipt without review blocks replay, source aliasing cannot overwrite a direct route', async () => {
  const source = await defineForm(old),
    current = await defineForm(latest);
  const approval = await reviewForward(source, current, 'save');
  let writes = 0;
  const hooks = {
    ...common,
    receipts: { store: new InMemoryIdempotencyStore(), principalScope: () => 'a' },
    rules: { min: () => [], max: () => [] },
    execute: () => ++writes,
  };
  const original = createRouter(source, hooks);
  expect((await original(post(source, 'f17=3'))).status).toBe(200);
  const link = { source, approval, rules: hooks.rules };
  const handler = await createTransitionRouter(current, hooks, [link]);
  expect((await handler(post(source, 'f17=3'))).status).toBe(409);
  expect(writes).toBe(1);
  await expect(createTransitionRouter(current, hooks, [link, link])).rejects.toThrow();
  await expect(
    createTransitionRouter(current, hooks, [{ ...link, approval: { ...approval, ids: [] } }]),
  ).rejects.toThrow();
});
test('patch retains the original envelope and uses the current server snapshot and revision', async () => {
  const action = { ...base.actions.save, patch: true };
  const source = await defineForm({ ...base, actions: { save: action } });
  const current = await defineForm({ ...base, fields: latest.fields, actions: { save: action } });
  let writes = 0;
  const handler = await createTransitionRouter(
    current,
    {
      ...common,
      snapshot: (_, plan) => snapshot(plan, 'r2', [{ key: 'f17', value: '2' }]),
      execute: (ctx) => {
        writes++;
        expect(ctx.input).toEqual({ amount: 4 });
        return {};
      },
    },
    [{ source, approval: await reviewForward(source, current, 'save') }],
  );
  const send = (g: Graph, rev: string) =>
    handler(
      post(
        source,
        '_bc_revision=' +
          rev +
          '&_bc_patch=' +
          encodeURIComponent(
            JSON.stringify(patchEnvelope(g.plans.save!, rev, [{ op: 'set', name: 'f17', values: ['4'] }])),
          ),
      ),
    );
  expect((await send(source, 'r1')).status).toBe(409);
  expect((await send(current, 'r2')).status).toBe(400);
  expect((await send(source, 'r2')).status).toBe(200);
  expect(writes).toBe(1);
});
test('refuses irreversible transitions before accepting requests', async () => {
  const source = await defineForm(base);
  const candidates: Definition[] = [
    { ...base, actions: { save: { ...base.actions.save, executionVersion: '2' } } },
    {
      ...base,
      actions: {
        save: {
          ...base.actions.save,
          output: {
            type: 'object',
            properties: { value: { type: 'integer' } },
            required: ['value'],
            additionalProperties: false,
          },
        },
      },
    },
    { ...base, actions: { save: { ...base.actions.save, multipart: {} } } },
    { ...base, fields: { other: base.fields.f17 } },
    { ...base, fields: { f17: { name: 'qty', type: 'string' } } },
    { ...base, fields: { ...base.fields, extra: { name: 'extra', type: 'string', required: true } } },
  ];
  for (const next of candidates) await expect(reviewForward(source, await defineForm(next), 'save')).rejects.toThrow();
  const added = await defineForm({ ...base, fields: { ...base.fields, extra: { type: 'string', name: 'extra' } } });
  expect((await reviewForward(source, added, 'save')).added).toEqual(['extra']);
});

test('in-flight old and current POSTs reserve the same key and never fall back after execution', async () => {
  const source = await defineForm(old),
    current = await defineForm(latest);
  const started = Promise.withResolvers<void>(),
    pending = Promise.withResolvers<void>();
  let writes = 0;
  const handler = await createTransitionRouter(
    current,
    {
      ...common,
      rules: { max: () => [] },
      receipts: { store: new InMemoryIdempotencyStore(), principalScope: () => 'a' },
      execute: async () => {
        writes++;
        started.resolve();
        await pending.promise;
        return 7;
      },
    },
    [{ source, approval: await reviewForward(source, current, 'save'), rules: { min: () => [] } }],
  );
  const first = handler(post(source, 'f17=3'));
  await started.promise;
  try {
    expect((await handler(post(current, 'f17=3'))).status).toBe(409);
  } finally {
    pending.resolve();
  }
  expect((await first).status).toBe(200);
  expect((await handler(post(current, 'f17=3'))).status).toBe(200);
  expect(writes).toBe(1);
});

test('lost acknowledgement after storing a receipt preserves replay across forwarded and direct POSTs', async () => {
  const source = await defineForm(old);
  const current = await defineForm(latest);
  const approval = await reviewForward(source, current, 'save');
  const store = new InMemoryIdempotencyStore();
  const lost = new Error('connection closed after receipt commit');
  const errors: unknown[] = [];
  let writes = 0;
  let completions = 0;
  const handler = await createTransitionRouter(
    current,
    {
      ...common,
      rules: { max: () => [] },
      onError: error => errors.push(error),
      receipts: {
        principalScope: () => 'a',
        store: {
          claim: store.claim.bind(store),
          markUnknown: store.markUnknown.bind(store),
          async complete(...args: Parameters<typeof store.complete>) {
            const stored = store.complete(...args);
            if (stored && ++completions === 1) throw lost;
            return stored;
          },
        },
      },
      execute: () => 'order-' + ++writes,
      success: result => ({ location: '/orders/' + result }),
    },
    [{ source, approval, rules: { min: () => [] } }],
  );

  expect((await handler(post(source, 'f17=3'))).status).toBe(500);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toBe(lost);
  expect(completions).toBe(1);
  expect(writes).toBe(1);
  for (const graph of [current, source]) {
    const response = await handler(post(graph, 'f17=3'));
    expect(response.status).toBe(200);
    expect(response.headers.get('TypeHTML-Forward')).toBe(graph === source ? approval.digest : null);
    expect(await readResult(response, browserTarget(graph, 'save'), origin)).toMatchObject({
      status: 'success', location: '/orders/order-1',
    });
  }
  expect((await handler(post(current, 'f17=4'))).status).toBe(409);
  expect(writes).toBe(1);
  expect(completions).toBe(1);
});
