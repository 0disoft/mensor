import {
  defineForm,
  actionInput,
  createRouter,
  rowProps,
  observe,
  release,
  MEDIA,
  InMemoryIdempotencyStore,
} from '../src/v2/index.ts';

/** Synthetic purchase fixture. All data and effects stay in this process. */
export async function purchaseExample() {
  const graph = await defineForm({
    format: 'typehtml-form/3',
    id: 'purchase',
    fields: {
      reason: { type: 'string', required: true, minLength: 1 },
      items: {
        type: 'collection',
        key: 'id',
        minItems: 1,
        maxItems: 5000,
        fields: {
          id: { type: 'string', required: true },
          quantity: { type: 'integer', minimum: 1, required: true },
        },
      },
    },
    actions: {
      send: {
        path: '/purchase',
        requestKey: true,
        output: {
          type: 'object',
          additionalProperties: false,
          required: ['receipt'],
          properties: { receipt: { type: 'string' } },
        },
      },
    },
  });
  const origin = 'https://purchase.test';
  let writes = 0;
  const handler = createRouter(graph, {
    allowedOrigins: [origin],
    authenticate: () => ({ id: 'fixture-owner' }),
    csrfToken: () => 'fixture',
    authorize: (ctx) => ctx.principal.id === 'fixture-owner',
    receipts: { store: new InMemoryIdempotencyStore(), principalScope: (user) => user.id },
    execute(ctx) {
      const input = actionInput(graph, 'send', ctx);
      const quantity = input.items.reduce((total, item) => total + item.quantity, 0);
      return { receipt: 'purchase-' + quantity + '-' + ++writes };
    },
    success: () => ({ location: '/received' }),
  });
  const row = rowProps(graph.plans.send!.fields, [], 'items', 'keyboard');
  const send = async (target: { url: string }) =>
    handler(
      new Request(origin + target.url, {
        method: 'POST',
        headers: { origin, accept: MEDIA },
        body: new URLSearchParams({
          _bc_csrf: 'fixture',
          _bc_request: 'example-purchase-0001',
          reason: 'Replacement',
          [row.identity.name]: row.identity.value,
          [row.name('quantity')]: '2',
        }),
      }),
    );
  const sample = await observe(
    graph,
    graph,
    'send',
    'purchase-example',
    send,
    (result) => result.status === 'success' && result.location === '/received',
    { origin, receipts: async () => (await send(graph.plans.send!)).status === 200 && writes === 1 },
  );
  return { sample, writes, report: release(graph, graph, [sample]) };
}
if (import.meta.main) console.log(JSON.stringify(await purchaseExample(), null, 2));
