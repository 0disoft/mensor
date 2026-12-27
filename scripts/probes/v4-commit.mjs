import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@0disoft/typehtml';
import * as v4 from '@0disoft/typehtml/v4';
import * as browser from '@0disoft/typehtml/v4/browser';
import * as v3 from '@0disoft/typehtml/v3';
import * as v2 from '@0disoft/typehtml/v2';
import * as v1 from '@0disoft/typehtml/v1';
assert.equal(sdk.defineForm, v4.defineForm);
assert.equal(typeof v1.defineForm, 'function');
assert.equal(v2.defineForm, sdk.v2.defineForm);
assert.equal(sdk.v3.defineForm, v3.defineForm);
const [mode, runtime] = process.argv.slice(2);
const db =
  runtime === 'bun'
    ? new (await import('bun:sqlite')).Database('bun.db')
    : new (await import('node:sqlite')).DatabaseSync('node.db');
const old = await v3.defineForm({
  format: 'typehtml-form/4',
  id: 'supply',
  retired: [],
  fields: { q: { type: 'integer', required: true, minimum: 1, name: 'quantity' } },
  actions: { save: { executionVersion: '1', path: '/supply', patch: true, output: 'opaque' } },
});
const graph = await sdk.migrateV3(old, { save: 'orders' });
const plan = graph.plans.save;
const store = sdk.sqliteStore(db);
const origin = 'https://example.test';
assert.throws(() => sdk.createEditRouter(graph, { store: { load: store.load } }), /atomic/);
const router = sdk.createEditRouter(graph, {
  store,
  allowedOrigins: [origin],
  authenticate: () => ({ id: 'owner' }),
  csrfToken: () => 'token',
  principalScope: (p) => p.id,
  access: () => true,
  canReadCurrent: () => true,
  undo: { fields: ['q'], allow: ({ opId }) => opId === 'change' },
  authorize: ({ input, compensates }) => (compensates ? input.quantity === 1 : input.quantity === 4),
  location: () => '/saved',
});
const options = {
  origin,
  send: (req) =>
    router(
      new Request(req, {
        headers: { ...Object.fromEntries(req.headers), origin },
      }),
    ),
};
const save = (name, data) => writeFileSync(name + '.json', JSON.stringify(data));
if (mode === 'interrupt') {
  const base = sdk.snapshot(plan, { documentId: 's1', epoch: 'initial' }, [{ key: 'q', value: '1' }]);
  await sdk.initialize(store, plan, base);
  const patch = browser.patchEnvelope(plan, base, 'batch', [
    { opId: 'change', reads: ['q'], dependsOn: [], change: { op: 'set', name: 'q', values: ['4'] } },
  ]);
  const denied = browser.patchEnvelope(plan, base, 'not-permitted', [
    { opId: 'other', reads: ['q'], dependsOn: [], change: { op: 'set', name: 'q', values: ['9'] } },
  ]);
  await assert.rejects(browser.submitEdit(plan, denied, 'token', 'commit', options), /404/);
  assert.equal((await sdk.current(store, plan, 's1')).snapshot.commit, 0);
  save('draft', browser.captureDraft(plan, base, patch));
  await browser.submitEdit(plan, patch, 'token', 'commit', {
    origin,
    send: async (request) => {
      const response = await options.send(request);
      assert.equal(response.status, 200);
      // Terminate this isolated consumer before it reads the acknowledgement or closes SQLite.
      process.exit(71);
    },
  });
}
const draft = JSON.parse(readFileSync('draft.json', 'utf8'));
const outcome = await browser.submitEdit(plan, draft.patch, 'token', 'lookup', options);
assert.equal(outcome.status, 'confirmed');
assert.deepEqual(await browser.submitEdit(plan, draft.patch, 'token', 'commit', options), outcome);
const state = await sdk.current(store, plan, 's1');
assert.equal(state.history.length, 1);
assert.equal(browser.rewriteEdit, sdk.rewriteEdit);
assert.equal(typeof browser.reapplyEdit, 'function');
assert.equal(browser.reapplyEdit, sdk.reapplyEdit);
const prior = await browser.reapplyEdit(plan, draft.patch, 'token', options);
assert.equal(prior.decision, 'already-used');
assert.deepEqual(structuredClone(prior.outcome), structuredClone(outcome));
assert.deepEqual(browser.inspectEditConflicts(plan, draft, state.snapshot), { status: 'review', conflicts: [] });
const recovered = await browser.lookupEdit(plan, draft.patch, 'token', options);
assert.deepEqual(recovered.receipt, outcome.receipt);
// Compare all data across the strict JSON and SQLite object prototypes.
assert.deepEqual(structuredClone(recovered.current), structuredClone({ commit: 1, snapshot: state.snapshot }));
assert.equal(state.snapshot.entries[0].value, '4');
save('old', old.definition);
save('new', graph.definition);
save('scopes', { save: 'orders' });
writeFileSync(
  'form.html',
  '<form method="post" action="' +
    plan.url +
    '"><input type="hidden" name="_bc_csrf"><input type="hidden" name="_bc_patch"><input type="hidden" name="_bc_request"><button>Save</button></form>',
);
save('verify', {
  format: 'typehtml-verify/8',
  environment: 'ci',
  build: 'local',
  extensions: {},
  drafts: [draft],
  evidence: [
    {
      format: 'typehtml-evidence/3',
      environment: 'ci',
      build: 'local',
      contract: graph.digest,
      action: 'save',
      actionDigest: plan.digest,
      kind: 'commit',
      receipt: outcome.receipt,
      floor: state.floor,
      base: draft.base,
      saved: state.snapshot,
      extensions: {},
    },
  ],
});
const approval = await sdk.reviewEditTransition({ build: 'prior', graph }, { build: 'local', graph }, 'save');
const policy = {
  baseline: { build: 'prior', definition: graph.definition },
  retention: 1,
  compaction: { every: 1, undo: 1, reconnect: 1 },
  fixtures: [{ approval, base: draft.base, patch: draft.patch }],
};
const structural = JSON.parse(readFileSync('verify.json', 'utf8'));
save('recovery', { ...structural, recovery: { mode: 'required', policy } });
const proposal = await browser.previewUndo(plan, outcome.receipt, 'change', 'token', options);
assert.equal(proposal.status, 'preview');
assert.equal((await sdk.current(store, plan, 's1')).snapshot.commit, 1);
const compensation = await browser.commitUndo(plan, proposal, 'token', options);
assert.equal(compensation.status, 'confirmed');
assert.deepEqual(await browser.commitUndo(plan, proposal, 'token', options), compensation);
const restored = await sdk.current(store, plan, 's1');
assert.equal(restored.snapshot.commit, 2);
assert.equal(restored.snapshot.entries[0].value, '1');
assert.deepEqual(restored.history[1].compensates, { commit: 1, opId: 'change' });
db.close();
