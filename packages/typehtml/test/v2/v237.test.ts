import { test, expect } from 'bun:test';
import { createRouter, defineForm, InMemoryIdempotencyStore } from '../../src/v2/index.ts';
import { base, hooks, post } from './core.test.ts';
test('keyed actions await async receipts before responding', async () => {
  const graph = await defineForm({ ...base, actions: { save: { ...base.actions.save, requestKey: true } } });
  let calls = 0;
  const handler = createRouter(graph, {
    ...hooks,
    execute: () => {
      throw Error('non atomic execution');
    },
    receipts: {
      principalScope: () => 'p',
      async atomicAsync(ctx, id, wrap) {
        await Promise.resolve();
        calls++;
        return wrap({ ok: true });
      },
    },
  });
  const response = await handler(
    post(graph.plans.save!.url, new URLSearchParams('_bc_csrf=csrf&_bc_request=abcdefghijklmnop&qty=3')),
  );
  expect(response.status).toBe(200);
  expect(calls).toBe(1);
});

test('cancellation during digest computation prevents both atomic receipt callbacks', async () => {
  const graph = await defineForm({ ...base, actions: { save: { ...base.actions.save, requestKey: true } } });
  for (const asyncStore of [false, true]) {
    const controller = new AbortController();
    const reason = new Error('cancelled while computing the receipt identity');
    const errors: unknown[] = [];
    let writes = 0;
    const policy = {
      principalScope: () => 'p',
      identify: () => {
        queueMicrotask(() => controller.abort(reason));
        return 1;
      },
    };
    const write = (): never => {
      writes++;
      throw new Error('unexpected write');
    };
    const handler = createRouter(graph, {
      ...hooks,
      execute: write,
      onError: error => errors.push(error),
      receipts: asyncStore
        ? { ...policy, atomicAsync: write }
        : { ...policy, atomic: write, store: new InMemoryIdempotencyStore() },
    });
    const request = post(graph.plans.save!.url, new URLSearchParams('_bc_csrf=csrf&_bc_request=abcdefghijklmnop&qty=3'));
    const response = await handler(new Request(request, { signal: controller.signal }));
    expect(response.status).toBe(500);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(reason);
    expect(writes).toBe(0);
  }
});
