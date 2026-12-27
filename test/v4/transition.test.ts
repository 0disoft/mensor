import { expect, test } from 'bun:test';
import * as sdk from '../../src/public.ts';
const origin = 'https://local.test';
const action = {
  path: '/old',
  executionVersion: '1',
  output: 'opaque',
  patch: true,
  requestKey: true,
  documentScope: 'orders',
} as const;
const definition = {
  format: 'typehtml-form/5',
  id: 'orders',
  retired: [],
  fields: {
    n: { type: 'string', name: 'label' },
    m: { type: 'string', name: 'memo' },
    rows: {
      name: 'items',
      type: 'collection',
      key: 'id',
      maxItems: 4,
      fields: {
        id: { name: 'id', type: 'string', required: true },
        q: { name: 'qty', type: 'integer', required: true },
      },
    },
  },
  actions: { save: action },
} as const;
const A = { build: 'A', graph: await sdk.defineForm(definition) };
const B = {
  build: 'B',
  graph: await sdk.defineForm({
    ...definition,
    fields: { ...definition.fields, n: { ...definition.fields.n, name: 'title' } },
    actions: { save: { ...action, path: '/new' } },
  }),
};
const approval = await sdk.reviewEditTransition(A, B, 'save');
const transition = await sdk.createEditTransition(A, B, approval);
const a = A.graph.plans.save!,
  b = B.graph.plans.save!;
const row = sdk.rowAddress('rows', 'x');
const base = sdk.snapshot(a, { documentId: 'doc', epoch: 'one' }, [
  { key: 'n', value: 'old' },
  { key: row + '.id', value: 'x' },
  { key: row + '.q', value: '1' },
]);
const policy = { scope: 'alice', fields: ['n', 'm', row + '.id', row + '.q'] };
function edit(name: string, batch: string, value = 'new') {
  return sdk.patchEnvelope(a, base, batch, [
    { opId: 'op' + batch, dependsOn: [], reads: [name], change: { op: 'set', name, values: [value] } },
  ]);
}
const first = edit('n', 'first'),
  second = edit('m', 'second');
const original = sdk.captureEditQueue(a, base, [first], policy);
async function fixture(undo = false) {
  const store = sdk.memoryStore();
  await sdk.initialize(store, a, base);
  const flags = { id: 'alice', allowed: true, writes: 0 };
  const inputs: unknown[] = [];
  function client(build: sdk.EditBuild) {
    const route = sdk.createEditRouter(build.graph, {
      store,
      build: build.build,
      allowedOrigins: [origin],
      authenticate: () => ({ id: flags.id }),
      principalScope: (p) => p.id,
      csrfToken: () => 'token',
      access: () => true,
      reapply: 'auto',
      ...(undo && { undo: { fields: ['n'], allow: () => flags.allowed } }),
      authorize: (ctx) => {
        inputs.push(ctx.input);
        flags.writes++;
        return flags.allowed;
      },
      location: () => '/saved',
    });
    return {
      origin,
      send: (req: Request) => {
        const headers = new Headers(req.headers);
        headers.set('origin', origin);
        return route(new Request(req, { headers }));
      },
    };
  }
  const state = (plan: sdk.Plan) => sdk.current(store, plan, 'doc');
  const activate = async () => transition.activate(store, 'doc', (await state(a)).version);
  const rollback = async () => transition.rollback(store, 'doc', (await state(b)).version);
  const transfer = (source: string, d: sdk.QueueDraft) =>
    transition.transfer(store, source, d, policy, (ctx) => ctx.scope === flags.id && flags.allowed);
  return { store, flags, inputs, state, activate, rollback, transfer, old: client(A), next: client(B) };
}
test('v4 comparison tracks the actual contract and route when only document scope changes', async () => {
  const changed = await sdk.defineForm({
    ...definition,
    actions: { save: { ...action, documentScope: 'invoices' } },
  });
  expect(changed.plans.save!.url).not.toBe(a.url);
  const diff = sdk.compareForms(A.graph, changed);
  expect(diff.before).toBe(A.graph.digest);
  expect(diff.after).toBe(changed.digest);
  expect(diff.routes).toEqual(['save']);
  expect(diff.changedScopes).toEqual(['save']);
  expect(diff.changes).toContainEqual({
    action: 'save', node: '@documentScope', reason: 'policy', risk: 'breaking', affected: [],
  });
  expect(diff.directions).toContainEqual({
    action: 'save', node: '@documentScope', forward: 'breaking', rollback: 'breaking',
  });
  expect(sdk.compareForms(changed, changed).routes).toEqual([]);
  expect(sdk.compareForms(A.graph, B.graph).routes).toEqual(['save']);
});

test('only the reviewed pair, owners, and execution semantics can switch', async () => {
  expect(approval.mapping).toContainEqual({ id: 'n', owner: A.graph.owners.n!, from: 'label', to: 'title' });
  await expect(sdk.createEditTransition(A, { ...B, build: 'other' }, approval)).rejects.toThrow('unapproved');
  await expect(sdk.createEditTransition(A, B, { ...approval, mapping: [] })).rejects.toThrow('unapproved');
  for (const change of [{ executionVersion: '2' }, { documentScope: 'other' }]) {
    const other = await sdk.defineForm({ ...definition, actions: { save: { ...action, ...change } } });
    await expect(sdk.reviewEditTransition(A, { build: 'B', graph: other }, 'save')).rejects.toThrow();
  }
});
test('A to B to A: lost B acknowledgement, repeated transfer and delayed A submission produce one commit', async () => {
  const f = await fixture();
  await f.activate();
  const mapped = await f.transfer('A', original);
  if (mapped.status !== 'ready') throw Error('not ready');
  expect(mapped.draft.patch.batchId).not.toBe(first.batchId);
  expect(mapped.draft.patch.changes).toEqual(first.changes);
  expect(await f.transfer('A', original)).toEqual(mapped);
  let saved: sdk.QueueDraft | null = mapped.draft;
  const queue = sdk.openEditQueue(b, saved, policy, (d) => {
    saved = d;
  });
  await expect(
    queue.sendNext(saved.patch.batchId, 'token', {
      origin,
      send: async (req) => {
        const result = await f.next.send(req);
        if (!req.headers.has('TypeHTML-Queue')) {
          expect(result.status).toBe(200);
          throw Error('lost');
        }
        return result;
      },
    }),
  ).rejects.toThrow('lost');
  expect(f.inputs[0]).toMatchObject({ title: 'new' });
  expect((await f.state(b)).history).toHaveLength(1);
  await f.rollback();
  expect(await f.transfer('B', saved)).toEqual({ status: 'confirmed', commits: [1] });
  expect(await f.transfer('A', original)).toEqual({ status: 'confirmed', commits: [1] });
  expect((await sdk.submitEdit(a, first, 'token', 'commit', f.old)).status).toBe('confirmed');
  const recovered = await sdk.lookupEdit(a, first, 'token', f.old);
  expect(recovered.status).toBe('confirmed');
  expect(recovered.current).toEqual({ commit: 1 });
  expect(f.flags.writes).toBe(1);
  expect((await f.state(a)).snapshot.commit).toBe(1);
});
test('rollback permits undo of a mapped receipt under the active batch identity', async () => {
  const f = await fixture(true);
  await f.activate();
  const mapped = await f.transfer('A', original);
  if (mapped.status !== 'ready') throw Error('expected mapped draft');
  const saved = await sdk.submitEdit(b, mapped.draft.patch, 'token', 'commit', f.next);
  expect(saved.status).toBe('confirmed');
  await f.rollback();
  const recovered = await sdk.lookupEdit(a, first, 'token', f.old);
  if (recovered.status !== 'confirmed') throw Error('expected recovered receipt');
  expect(recovered.receipt.patch).toEqual(first);
  const preview = () => sdk.previewUndo(a, recovered.receipt, 'opfirst', 'token', f.old);
  const proposal = await preview();
  expect(proposal.status).toBe('preview');
  if (proposal.status !== 'preview') throw Error('expected undo preview');
  expect((await f.state(a)).snapshot.commit).toBe(1);
  f.flags.allowed = false;
  await expect(preview()).rejects.toThrow('404');
  f.flags.allowed = true;
  const result = await sdk.commitUndo(a, proposal, 'token', f.old);
  expect(result.status).toBe('confirmed');
  expect(await sdk.commitUndo(a, proposal, 'token', f.old)).toEqual(result);
  const state = await f.state(a);
  expect(state.snapshot.entries).toEqual(base.entries);
  expect(state.snapshot.commit).toBe(2);
  expect(state.history[1]?.compensates).toEqual({ commit: 1, opId: 'opfirst' });
  expect((await preview()).status).toBe('conflict');
});

test('confirmed prefix closes before mapping the independent unsent tail', async () => {
  const f = await fixture();
  const draft = sdk.captureEditQueue(a, base, [first, second], policy);
  const attempt = { ...draft, extensions: { queue: { ...draft.extensions.queue, attempt: first } } };
  await sdk.submitEdit(a, first, 'token', 'commit', f.old);
  await f.activate();
  const mapped = await f.transfer('A', attempt);
  if (mapped.status !== 'ready') throw Error('not ready');
  expect(mapped.commits).toEqual([1]);
  expect(mapped.draft.extensions.queue.confirmed).toBe(1);
  expect(mapped.draft.patch.changes).toEqual(second.changes);
  const queue = sdk.openEditQueue(b, mapped.draft, policy, () => {});
  expect((await queue.sendNext(mapped.draft.patch.batchId, 'token', f.next)).status).toBe('confirmed');
  await f.rollback();
  expect(await f.transfer('A', draft)).toEqual({ status: 'confirmed', commits: [1, 2] });
  expect(f.flags.writes).toBe(2);
});
test('rollback restores unprocessed identity and current authorization gates delivery', async () => {
  const f = await fixture();
  await f.activate();
  const attempted = { ...original, extensions: { queue: { ...original.extensions.queue, attempt: first } } };
  const mapped = await f.transfer('A', attempted);
  if (mapped.status !== 'ready') throw Error('not ready');
  f.flags.id = 'bob';
  expect(await f.transfer('A', original)).toEqual({ status: 'held', reason: 'scope' });
  await expect(sdk.submitEdit(b, mapped.draft.patch, 'token', 'commit', f.next)).rejects.toThrow('404');
  f.flags.id = 'alice';
  f.flags.allowed = false;
  await expect(sdk.submitEdit(b, mapped.draft.patch, 'token', 'commit', f.next)).rejects.toThrow('404');
  f.flags.allowed = true;
  await f.rollback();
  const returned = await f.transfer('B', mapped.draft);
  if (returned.status !== 'ready') throw Error('not returned');
  expect(returned.draft).toEqual(original);
  expect((await sdk.submitEdit(a, returned.draft.patch, 'token', 'commit', f.old)).status).toBe('confirmed');
  await f.activate();
  expect((await sdk.submitEdit(b, mapped.draft.patch, 'token', 'commit', f.next)).status).toBe('confirmed');
  expect((await f.state(b)).snapshot.commit).toBe(1);
});
test('same-key replacement, changed payload, unknown build, expiry and stale cutover are held', async () => {
  const f = await fixture();
  const old = (await f.state(a)).version;
  const stale = sdk.captureEditQueue(a, base, [edit(row + '.q', 'update', '2')], policy);
  const swap = sdk.patchEnvelope(a, base, 'swap', [
    { opId: 'del', dependsOn: [], reads: [], change: { op: 'remove', name: 'rows', row: 'x' } },
    {
      opId: 'add',
      dependsOn: [],
      reads: [],
      change: { op: 'insert', name: 'rows', row: 'x', values: { q: ['1'] } },
    },
  ]);
  await sdk.submitEdit(a, swap, 'token', 'commit', f.old);
  await expect(transition.activate(f.store, 'doc', old)).rejects.toThrow('TRANSITION_CONFLICT');
  await f.activate();
  expect((await f.transfer('A', stale)).status).toBe('held');
  expect((await f.transfer('other', original)).status).toBe('held');
  await sdk.expireThrough(f.store, b, 'doc', 1);
  expect(await f.transfer('A', stale)).toEqual({ status: 'held', reason: 'expired' });
  const g = await fixture();
  await g.activate();
  await g.transfer('A', original);
  expect(
    (await g.transfer('A', sdk.captureEditQueue(a, base, [edit('n', 'first', 'different')], policy))).status,
  ).toBe('held');
});

test('two concurrent cutovers and duplicate deliveries have one winner', async () => {
  const f = await fixture();
  const version = (await f.state(a)).version;
  const races = await Promise.allSettled([
    transition.activate(f.store, 'doc', version),
    transition.activate(f.store, 'doc', version),
  ]);
  expect(races.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const mapped = await f.transfer('A', original);
  if (mapped.status !== 'ready') throw Error('expected mapped queue');
  const patch = mapped.draft.patch;
  expect((await sdk.submitEdit(b, { ...patch, batchId: 'other' }, 'token', 'commit', f.next)).status).toBe(
    'conflict',
  );
  const results = await Promise.all([1, 2].map(() => sdk.submitEdit(b, patch, 'token', 'commit', f.next)));
  expect(results.some((r) => r.status === 'confirmed')).toBe(true);
  expect((await f.state(b)).history).toHaveLength(1);
  await f.rollback();
  expect((await sdk.submitEdit(a, first, 'token', 'commit', f.old)).status).toBe('confirmed');
  expect((await f.state(a)).snapshot.commit).toBe(1);
  await sdk.expireThrough(f.store, a, 'doc', 1);
  expect((await sdk.submitEdit(a, first, 'token', 'commit', f.old)).status).toBe('expired');
  expect((await f.state(a)).expired).toContain(patch.batchId);
  expect((await f.state(a)).deployment?.links).toHaveLength(0);
});
test('missing history and epoch mismatch hold an uncertain submission', async () => {
  const f = await fixture();
  await sdk.submitEdit(a, first, 'token', 'commit', f.old);
  await f.activate();
  const state = await f.state(b);
  const partial = { ...f.store, load: () => ({ ...state, history: [] }) };
  expect(await transition.transfer(partial, 'A', original, policy, () => true)).toEqual({
    status: 'held',
    reason: 'history',
  });
  const changed = { ...base, epoch: 'different' };
  const other = sdk.captureEditQueue(a, changed, [{ ...first, epoch: 'different' }], policy);
  expect(await f.transfer('A', other)).toEqual({ status: 'held', reason: 'generation' });
  expect((await f.state(b)).version).toBe(state.version);
});
test('alias-only changes still fence the inactive build even at identical wire digests', async () => {
  const alias = {
    build: 'alias',
    graph: await sdk.defineForm({
      ...definition,
      fields: { ...definition.fields, n: { ...definition.fields.n, name: 'newName' } },
    }),
  };
  expect(alias.graph.plans.save!.digest).toBe(a.digest);
  const proof = await sdk.reviewEditTransition(A, alias, 'save');
  const change = await sdk.createEditTransition(A, alias, proof);
  const f = await fixture();
  await change.activate(f.store, 'doc', (await f.state(a)).version);
  expect((await sdk.submitEdit(a, first, 'token', 'commit', f.old)).status).toBe('conflict');
  expect((await f.state(a)).snapshot.commit).toBe(0);
});
