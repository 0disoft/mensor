import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@0disoft/typehtml';
import * as browser from '@0disoft/typehtml/v4/browser';
const [mode, runtime] = process.argv.slice(2);
const db =
  runtime === 'bun'
    ? new (await import('bun:sqlite')).Database('queue-bun.db')
    : new (await import('node:sqlite')).DatabaseSync('queue-node.db');
const store = sdk.sqliteStore(db);
const graph = await sdk.defineForm({
  format: 'typehtml-form/5',
  id: 'sheet',
  retired: [],
  fields: {
    a: { type: 'string', name: 'first' },
    b: { type: 'string', name: 'second' },
    hidden: { type: 'string', name: 'hidden' },
  },
  actions: {
    save: {
      path: '/queue',
      executionVersion: '1',
      output: 'opaque',
      patch: true,
      requestKey: true,
      documentScope: 'sheets',
    },
  },
});
const plan = graph.plans.save;
const policy = { scope: 'alice', fields: ['a', 'b'] };
const file = runtime + '-queue.json';
const persist = (d) => writeFileSync(file, JSON.stringify(d));
const origin = 'https://example.test';
const router = sdk.createEditRouter(graph, {
  store,
  allowedOrigins: [origin],
  authenticate: () => ({ id: 'alice' }),
  principalScope: (p) => p.id,
  access: () => true,
  authorize: () => true,
  location: () => '/saved',
  csrfToken: () => mode + '-token',
  reapply: 'auto',
});
const options = {
  origin,
  send: async (request) => {
    const headers = new Headers(request.headers);
    headers.set('origin', origin);
    const response = await router(new Request(request, { headers }));
    if (mode === 'interrupt' && !headers.has('TypeHTML-Queue')) {
      assert.equal(response.status, 200);
      process.exit(71);
    }
    return response;
  },
};
if (mode === 'prepare') {
  const base = sdk.snapshot(plan, { documentId: 'sheet', epoch: 'epoch' }, [{ key: 'hidden', value: 'private' }]);
  await sdk.initialize(store, plan, base);
  const patches = ['a', 'b'].map((name) =>
    sdk.patchEnvelope(plan, base, name, [
      {
        opId: 'op' + name,
        change: { op: 'set', name, values: [name] },
        reads: [],
        dependsOn: [],
      },
    ]),
  );
  persist(browser.captureEditQueue(plan, base, patches, policy));
  process.exit(70);
}
const raw = readFileSync(file, 'utf8');
assert.doesNotMatch(raw, /private|hidden|-token/);
const queue = browser.openEditQueue(plan, JSON.parse(raw), policy, persist);
const token = mode + '-token';
if (mode === 'interrupt') {
  assert.equal((await queue.resume(token, options)).status, 'ready');
  await queue.sendNext('a', token, options);
  throw Error('expected process interruption');
}
if (mode === 'recover') {
  assert.deepEqual(await queue.resume(token, options), { status: 'reapply', batchId: 'b' });
  assert.equal(queue.draft.extensions.queue.lastCommit, 1);
  process.exit(72);
}
assert.equal(queue.draft.extensions.queue.confirmed, 1);
assert.equal((await queue.sendNext('b', token, options)).status, 'confirmed');
assert.equal(readFileSync(file, 'utf8'), 'null');
const state = await sdk.current(store, plan, 'sheet');
assert.equal(state.snapshot.commit, 2);
assert.deepEqual(state.used, ['opa', 'opb']);
assert.deepEqual(Object.fromEntries(state.snapshot.entries.map((e) => [e.key, e.value])), {
  hidden: 'private',
  a: 'a',
  b: 'b',
});
db.close();
console.log(runtime, 'queue restart before dispatch, after commit and after acknowledgement passed');
