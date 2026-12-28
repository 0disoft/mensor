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
      validationVersion: '1',
      rules: { check: ['hidden'] },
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
const cache = sdk.createRuleCache();
let checks = 0;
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
  retention: 1,
  compaction: {
    every: 2,
    reconnect: 1,
    undo: 0,
    protect() {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      return { pending: saved ? [saved.extensions.queue.baseCommit] : [], migrating: false };
    },
  },
  validationReuse: {
    cache,
    deterministic: { check: { version: '1', mode: 'reuse' } },
    scope: () => 'tenant',
  },
  rules: {
    check: () => {
      checks++;
      return [];
    },
  },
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
assert.equal(state.floor, 0);
assert.deepEqual(state.used, ['opa', 'opb']);
assert.deepEqual(Object.fromEntries(state.snapshot.entries.map((e) => [e.key, e.value])), {
  hidden: 'private',
  a: 'a',
  b: 'b',
});
// This process has only the second successful commit. The first process's
// validation never transfers through SQLite. Compare once before reuse.
assert.equal(checks, 1);
for (const batch of ['compare', 'reuse']) {
  const head = (await sdk.current(store, plan, 'sheet')).snapshot;
  const next = sdk.patchEnvelope(plan, head, batch, [
    { opId: batch, reads: [], dependsOn: [], change: { op: 'set', name: 'a', values: [batch] } },
  ]);
  assert.equal((await browser.submitEdit(plan, next, token, 'commit', options)).status, 'confirmed');
}
assert.equal(checks, 2);
assert.deepEqual(cache.stats(), { size: 1, comparisons: 1, hits: 1, disabled: false });
const compacted = await sdk.current(store, plan, 'sheet');
assert.equal(compacted.segment.base.commit, 2);
assert.equal(compacted.floor, 3);
const late = state.history[0].receipt.patch;
assert.equal((await browser.submitEdit(plan, late, token, 'commit', options)).status, 'expired');
const candidate = await sdk.defineForm({
  ...graph.definition,
  fields: { ...graph.definition.fields, a: { ...graph.definition.fields.a, name: 'renamed' } },
  actions: { save: { ...graph.definition.actions.save, path: '/next' } },
});
const before = { build: 'A', graph },
  after = { build: 'B', graph: candidate };
const approval = await sdk.reviewEditTransition(before, after, 'save');
const transition = await sdk.createEditTransition(before, after, approval);
const pending = browser.patchEnvelope(plan, compacted.snapshot, 'original', [
  { opId: 'original', reads: ['a'], dependsOn: [], change: { op: 'set', name: 'a', values: ['later'] } },
]);
const original = browser.captureEditQueue(plan, compacted.snapshot, [pending], policy);
await transition.activate(store, 'sheet', compacted.version);
const moved = await transition.transfer(store, 'A', original, policy, (ctx) => ctx.scope === 'alice');
assert.equal(moved.status, 'ready');
assert.notEqual(moved.draft.patch.batchId, pending.batchId);
db.close();
const reopened =
  runtime === 'bun'
    ? new (await import('bun:sqlite')).Database('queue-bun.db')
    : new (await import('node:sqlite')).DatabaseSync('queue-node.db');
const activeStore = sdk.sqliteStore(reopened);
const active = await sdk.current(activeStore, candidate.plans.save, 'sheet');
const back = await transition.rollback(activeStore, 'sheet', active.version);
const returned = await transition.transfer(activeStore, 'B', moved.draft, policy, (ctx) => ctx.scope === 'alice');
assert.equal(returned.status, 'ready');
assert.deepEqual(returned.draft, original);
const restored = await sdk.restoreHistory(activeStore, plan, 'sheet', back.version);
assert.deepEqual(restored.snapshot, compacted.snapshot);
assert.deepEqual(restored.used, compacted.used);
assert.equal(restored.floor, 3);
assert.equal(restored.segment.base.commit, 0);
reopened.close();
console.log(runtime, 'SQLite checkpoint, delayed replay, A-B-A transfer and history rollback passed');
console.log(runtime, 'queue restart before dispatch, after commit and after acknowledgement passed');
