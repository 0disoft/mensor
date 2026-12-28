import { SQL } from 'bun';
import assert from 'node:assert/strict';
import { postgresReceipts, postgresReceiptSchema } from '../src/adapter/postgres-receipts.ts';
import { defineForm, createRouter, MEDIA } from '../src/v2/index.ts';

if (!process.env.TYPEHTML_DISPOSABLE_POSTGRES) throw Error('requires disposable PostgreSQL');
const db = new SQL(process.env.TYPEHTML_DISPOSABLE_POSTGRES);
try {
  await db.unsafe(postgresReceiptSchema);
  await db.unsafe('CREATE TABLE th_test_orders(id serial primary key)');
  const graph = await defineForm({
    format: 'typehtml-form/3',
    id: 'form',
    fields: { qty: { type: 'integer' } },
    actions: { save: { path: '/save', requestKey: true, output: 'opaque' } },
  });
  let fail = false,
    allowed = true;
  const receipts = postgresReceipts({
    principalScope: () => 'owner',
    async transaction<T>(work: (tx: import('../src/adapter/postgres-receipts.ts').PgTransaction) => Promise<T>) {
      return db.begin(async (tx) => work({ query: async (sql, params) => ({ rows: await tx.unsafe(sql, params) }) }));
    },
    authorize: () => allowed,
    async execute(ctx, tx) {
      await tx.query('INSERT INTO th_test_orders DEFAULT VALUES', []);
      if (fail) throw Error('rollback');
      return { ok: true };
    },
  });
  const origin = 'https://fixture.invalid';
  const handler = createRouter(graph, {
    allowedOrigins: [origin],
    csrfToken: () => 'csrf',
    authenticate: () => ({}),
    authorize: () => true,
    execute: () => {
      throw Error('unexpected execution');
    },
    receipts,
    success: () => ({ location: '/done' }),
  });
  async function send(key: string, qty = '1') {
    const response = await handler(
      new Request(origin + graph.plans.save!.url, {
        method: 'POST',
        headers: { origin, accept: MEDIA },
        body: new URLSearchParams({ _bc_csrf: 'csrf', _bc_request: key, qty }),
      }),
    );
    return response.status;
  }
  const key = 'abcdefghijklmnop',
    other = 'ponmlkjihgfedcba';
  assert.deepEqual(await Promise.all(Array.from({ length: 8 }, () => send(key))), Array(8).fill(200));
  assert.equal(await send(key, '2'), 409);
  allowed = false;
  assert.equal(await send(key), 404);
  allowed = true;
  fail = true;
  assert.equal(await send(other), 500);
  assert.equal((await db.unsafe('SELECT * FROM th_test_orders')).length, 1);
  assert.equal((await db.unsafe('SELECT * FROM typehtml_receipts_v2')).length, 1);
  fail = false;
  assert.equal(await send(other), 200);
  assert.equal((await db.unsafe('SELECT * FROM th_test_orders')).length, 2);
  console.log('PostgreSQL transaction, concurrency, replay authorization, conflict and rollback passed');
} finally {
  await db.close();
}
