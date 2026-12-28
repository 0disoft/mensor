import { expect, test } from 'bun:test';
import * as sdk from '../../src/public.ts';
import * as browser from '../../src/v4/browser.ts';
const origin = 'https://local.test';
const graph = await sdk.defineForm({
  format: 'typehtml-form/5',
  id: 'sheet',
  retired: [],
  fields: {
    a: { type: 'string', name: 'first' },
    b: { type: 'string', name: 'second' },
    privateNote: { type: 'string', name: 'hidden' },
    rows: {
      type: 'collection',
      name: 'items',
      maxItems: 8,
      key: 'id',
      fields: {
        id: { name: 'id', type: 'string', required: true },
        qty: { type: 'integer', name: 'quantity', required: true },
        parts: {
          type: 'collection',
          name: 'parts',
          maxItems: 4,
          key: 'sku',
          fields: { sku: { name: 'sku', type: 'string', required: true } },
        },
      },
    },
  },
  actions: {
    save: {
      path: '/sheet',
      executionVersion: '1',
      output: 'opaque',
      patch: true,
      requestKey: true,
      documentScope: 'sheets',
    },
  },
});
const plan = graph.plans.save!;
const row = sdk.rowAddress('rows', 'a'),
  other = sdk.rowAddress('rows', 'b'),
  child = sdk.rowAddress(row + '.parts', 'child');
const base = sdk.snapshot(plan, { documentId: 'doc', epoch: 'one' }, [
  { key: 'a', value: 'old' },
  { key: 'privateNote', value: 'hidden-value' },
  { key: row + '.id', value: 'a' },
  { key: row + '.qty', value: '2' },
  { key: child + '.sku', value: 'child' },
  { key: other + '.id', value: 'b' },
  { key: other + '.qty', value: '4' },
]);
const set = (name: string, value: string): sdk.Intent['change'] => ({ op: 'set', name, values: [value] });
const intent = (opId: string, change: sdk.Intent['change'], reads: string[] = [], dependsOn: string[] = []) => ({
  opId,
  change,
  reads,
  dependsOn,
});
async function setup() {
  const store = sdk.memoryStore();
  await sdk.initialize(store, plan, base);
  const flags = { user: 'alice', allow: true, authorize: true, access: true };
  const hooks: sdk.EditHooks<{ id: string }> = {
    store,
    allowedOrigins: [origin],
    authenticate: () => ({ id: flags.user }),
    principalScope: (p) => p.id,
    csrfToken: () => 'token',
    access: () => flags.access,
    authorize: () => flags.authorize,
    location: () => '/done',
    undo: { fields: ['a', 'b', 'rows', row + '.qty'], allow: () => flags.allow },
  };
  const options = (undo = true) => {
    const router = sdk.createEditRouter(graph, undo ? hooks : { ...hooks, undo: undefined });
    return {
      origin,
      send: (req: Request) => {
        const headers = new Headers(req.headers);
        headers.set('origin', origin);
        return router(new Request(req, { headers }));
      },
    };
  };
  const opts = options();
  const state = () => sdk.current(store, plan, 'doc');
  const write = async (...changes: sdk.Intent[]) => {
    const patch = sdk.patchEnvelope(plan, (await state()).snapshot, crypto.randomUUID(), changes);
    const result = await sdk.submitEdit(plan, patch, 'token', 'commit', opts);
    if (result.status !== 'confirmed') throw Error('expected commit');
    return result.receipt;
  };
  const preview = (receipt: sdk.Receipt, opId: string) => browser.previewUndo(plan, receipt, opId, 'token', opts);
  const ready = async (receipt: sdk.Receipt, opId: string) => {
    const proposal = await preview(receipt, opId);
    if (proposal.status !== 'preview') throw Error('expected preview: ' + proposal.status);
    return proposal;
  };
  const undo = (proposal: sdk.UndoPreview) => sdk.commitUndo(plan, proposal, 'token', opts);
  return { write, preview, ready, undo, state, flags, options, store };
}
test('selective compensation is a new commit and preserves unrelated edits and receipt history', async () => {
  const f = await setup();
  const receipt = await f.write(intent('one', set('a', 'new')), intent('two', set('privateNote', 'private')));
  expect((await f.state()).history[0]?.inverses).toHaveLength(1);
  expect(JSON.stringify((await f.state()).history[0]?.inverses)).not.toContain('hidden-value');
  expect((await f.preview(receipt, 'two')).status).toBe('conflict');
  f.flags.user = 'bob';
  await f.write(intent('other', set('b', 'bob')));
  f.flags.user = 'alice';
  const preview = await f.ready(receipt, 'one');
  expect(preview.patch.changes[0]?.change).toEqual(set('a', 'old'));
  expect((await f.state()).snapshot.commit).toBe(2);
  const result = await f.undo(preview);
  expect(result.status).toBe('confirmed');
  expect(await f.undo(preview)).toEqual(result);
  expect((await f.preview(receipt, 'one')).status).toBe('conflict');
  const saved = await f.state();
  expect(saved.history[2]?.compensates).toEqual({ commit: 1, opId: 'one' });
  expect(saved.history[0]?.receipt).toEqual(receipt);
  expect(saved.snapshot.commit).toBe(3);
  expect(saved.snapshot.entries).toContainEqual({ key: 'a', value: 'old' });
  expect(saved.snapshot.entries).toContainEqual({ key: 'privateNote', value: 'private' });
  expect(saved.snapshot.entries).toContainEqual({ key: 'b', value: 'bob' });
  expect(await sdk.lookupEdit(plan, preview.patch, 'token', f.options(false))).toEqual({
    ...result,
    current: { commit: 3 },
  });
});
test('value batches preserve each prior value through repeated writes, no-ops and removals', async () => {
  const f = await setup();
  const receipt = await f.write(
    intent('first', set('a', 'one')),
    intent('same', set('a', 'one')),
    intent('private', set('privateNote', 'changed')),
    intent('clear', { op: 'unset', name: 'a' }),
    intent('last', set('a', 'two')),
  );
  expect((await f.state()).history[0]?.inverses).toEqual([
    { opId: 'first', changes: [set('a', 'old')] },
    { opId: 'clear', changes: [set('a', 'one')] },
    { opId: 'last', changes: [{ op: 'unset', name: 'a' }] },
  ]);
  expect((await f.undo(await f.ready(receipt, 'last'))).status).toBe('confirmed');
  expect((await f.state()).snapshot.entries.some((entry) => entry.key === 'a')).toBe(false);
});

test('restored row and nested rows use new generations and original position', async () => {
  const f = await setup();
  const receipt = await f.write(intent('remove', { op: 'remove', name: 'rows', row: 'a' }));
  f.flags.user = 'bob';
  await f.write(intent('bob', set(other + '.qty', '7')));
  f.flags.user = 'alice';
  const proposal = await f.ready(receipt, 'remove');
  expect(proposal.patch.changes.map((op) => op.change.op)).toEqual(['insert', 'insert', 'move']);
  expect((await f.undo(proposal)).status).toBe('confirmed');
  const { snapshot } = await f.state();
  expect(snapshot.entries).toEqual(base.entries.map((e) => (e.key === other + '.qty' ? { ...e, value: '7' } : e)));
  expect(snapshot.rows[row]).not.toBe(base.rows[row]);
  expect(snapshot.rows[child]).not.toBe(base.rows[child]);
  expect(snapshot.rows[other]).toBe(base.rows[other]);
});
test('move, insertion and previously absent scalar reverse without overwriting history', async () => {
  for (const change of [
    { op: 'move', name: 'rows', row: 'b', before: 'a' },
    { op: 'insert', name: 'rows', row: 'c', values: { qty: ['6'] } },
    set('b', 'hello'),
  ] as const) {
    const f = await setup();
    const receipt = await f.write(intent('one', change));
    expect((await f.undo(await f.ready(receipt, 'one'))).status).toBe('confirmed');
    expect((await f.state()).snapshot.entries).toEqual(base.entries);
  }
});
test('owner, access, undo permission and normal authorization are checked at preview and confirmation', async () => {
  const f = await setup();
  const receipt = await f.write(intent('one', set('a', 'new')));
  const proposal = await f.ready(receipt, 'one');
  for (const denied of [{ user: 'bob' }, { access: false }, { allow: false }, { authorize: false }]) {
    const previous = { ...f.flags };
    Object.assign(f.flags, denied);
    await expect(f.preview(receipt, 'one')).rejects.toThrow('404');
    await expect(f.undo(proposal)).rejects.toThrow('404');
    Object.assign(f.flags, previous);
  }
  await expect(sdk.commitUndo(plan, proposal, 'token', f.options(false))).rejects.toThrow('404');
  expect((await f.state()).snapshot.commit).toBe(1);
});
test('stale, modified, expired and dependent changes cannot be compensated', async () => {
  const f = await setup();
  const receipt = await f.write(intent('one', set('a', 'new')));
  const proposal = await f.ready(receipt, 'one');
  const tampered = sdk.patchEnvelope(plan, (await f.state()).snapshot, 'tamper', [
    intent('modified', set('a', 'wrong')),
  ]);
  expect((await f.undo({ ...proposal, patch: tampered })).status).toBe('conflict');
  await f.write(intent('read', set('b', 'result'), ['a']));
  expect((await f.undo(proposal)).status).toBe('conflict');
  expect((await f.preview(receipt, 'one')).status).toBe('conflict');
  await sdk.expireThrough(f.store, plan, 'doc', 1);
  expect((await f.preview(receipt, 'one')).status).toBe('expired');
  expect((await f.undo(proposal)).status).toBe('expired');
  const g = await setup();
  const same = await g.write(intent('one', set('a', 'new')), intent('two', set('b', 'change'), [], ['one']));
  expect((await g.preview(same, 'one')).status).toBe('conflict');
  const h = await setup();
  const original = await h.write(intent('one', set('a', 'new')));
  await h.write(intent('two', set('a', 'other')));
  await h.write(intent('three', set('a', 'new')));
  expect((await h.preview(original, 'one')).status).toBe('conflict');
});

test('stale previews require fresh review, and simultaneous confirmations publish once', async () => {
  const f = await setup();
  const source = await f.write(intent('one', set('a', 'new')));
  const stale = await f.ready(source, 'one');
  await f.write(intent('unrelated', set('b', 'other')));
  expect((await f.undo(stale)).status).toBe('conflict');
  const left = await f.ready(source, 'one'),
    right = await f.ready(source, 'one');
  const outcomes = await Promise.all([f.undo(left), f.undo(right)]);
  expect(outcomes.map((o) => o.status).sort()).toEqual(['confirmed', 'conflict']);
  expect((await f.state()).history.filter((h) => h.compensates)).toHaveLength(1);
});
test('a valid large prior value is not offered when the inverse exceeds the action wire budget', async () => {
  const store = sdk.memoryStore();
  const large = sdk.snapshot(plan, { documentId: 'doc', epoch: 'one' }, [{ key: 'a', value: 'a'.repeat(900) }]);
  await sdk.initialize(store, plan, large);
  const route = sdk.createEditRouter(graph, {
    store,
    allowedOrigins: [origin],
    authenticate: () => ({ id: 'alice' }),
    principalScope: (p) => p.id,
    csrfToken: () => 'token',
    access: () => true,
    authorize: () => true,
    location: () => '/ok',
    undo: { fields: ['a'], allow: () => true },
  });
  const opts = {
    origin,
    send: (req: Request) => {
      const headers = new Headers(req.headers);
      headers.set('origin', origin);
      return route(new Request(req, { headers }));
    },
  };
  const patch = sdk.patchEnvelope(plan, large, 'small', [intent('small', set('a', 'new'))]);
  const saved = await sdk.submitEdit(plan, patch, 'token', 'commit', opts);
  if (saved.status !== 'confirmed') throw Error('expected commit');
  expect((await sdk.previewUndo(plan, saved.receipt, 'small', 'token', opts)).status).toBe('conflict');
  expect((await sdk.current(store, plan, 'doc')).snapshot.commit).toBe(1);
});
