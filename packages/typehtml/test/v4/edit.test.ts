import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as api from '../../src/public.ts';

const origin = 'https://local.test';
const guards = { allowedOrigins: [origin], authenticate: () => ({ id: 'alice' }), csrfToken: () => 'token' };
const fields = {
  items: {
    type: 'collection',
    name: 'lines',
    key: 'id',
    maxItems: 10,
    fields: {
      id: { type: 'string', name: 'sku', required: true },
      q: { type: 'integer', name: 'quantity', minimum: 1, required: true },
    },
  },
} as const;
const action = {
  path: '/buy',
  patch: true,
  output: 'opaque',
  executionVersion: '1',
  limits: { maxEntries: 50, maxValueBytes: 8192, maxBytes: 32768 },
} as const;
const old = await api.v3.defineForm({
  format: 'typehtml-form/4',
  id: 'buy',
  retired: [],
  fields,
  actions: { save: action },
});
const graph = await api.migrateV3(old, { save: 'orders' });
const plan = graph.plans.save!;
const doc = { documentId: 'doc', epoch: 'first' };
const row = api.rowAddress('items', 'paper');
const entries = [
  { key: row + '.id', value: 'paper' },
  { key: row + '.q', value: '2' },
];
const base = api.snapshot(plan, doc, entries);
const set = (value: string, opId = 'write') =>
  ({
    opId,
    dependsOn: [],
    reads: [row + '.q'],
    change: { op: 'set', name: row + '.q', values: [value] },
  }) as const;
const patch = api.patchEnvelope(plan, base, 'batch', [set('3')]);
function hooks(store: api.AtomicStore): api.EditHooks<{ id: string }> {
  return {
    ...guards,
    store,
    principalScope: (p) => p.id,
    access: (ctx) => ctx.documentId === 'doc',
    authorize: () => true,
    location: () => '/saved',
  };
}
function send(router: ReturnType<typeof api.createEditRouter>) {
  return (request: Request) =>
    router(
      new Request(request, {
        headers: { origin, accept: api.MEDIA, 'content-type': request.headers.get('content-type')! },
      }),
    );
}
test('multi-field guards preserve value order, absent fields and earlier writes in the same batch', async () => {
  const form = await api.defineForm({
    format: 'typehtml-form/5',
    id: 'sheet',
    retired: [],
    fields: {
      tags: { type: 'array', name: 'tags', items: { type: 'string' } },
      note: { type: 'string', name: 'note' },
      flag: { type: 'string', name: 'flag' },
    },
    actions: { save: { ...action, requestKey: true, documentScope: 'sheet' } },
  });
  const target = form.plans.save!;
  const initial = api.snapshot(target, doc, [
    { key: 'tags', value: 'b' },
    { key: 'note', value: 'before' },
    { key: 'tags', value: 'a' },
  ]);
  const batch = api.patchEnvelope(target, initial, 'multi', [
    { opId: 'first', dependsOn: [], reads: [], change: { op: 'set', name: 'note', values: ['after'] } },
    {
      opId: 'second', dependsOn: ['first'], reads: ['flag', 'tags', 'note'],
      change: { op: 'set', name: 'flag', values: ['yes'] },
    },
  ]);
  expect(batch.changes[1]?.reads).toEqual({ flag: [], tags: ['b', 'a'], note: ['after'] });
  expect(api.applyPatch(target, initial, batch).entries).toContainEqual({ key: 'flag', value: 'yes' });
  expect(() => api.applyPatch(target, { ...initial, entries: [...initial.entries].reverse() }, batch))
    .toThrow('EDIT_CONFLICT');
});

test('batched scalar edits track intermediate values and retain the base on a later conflict', () => {
  const batch = api.patchEnvelope(plan, base, 'repeated', [set('3', 'one'), set('4', 'two')]);
  const [first, second] = batch.changes;
  expect(second!.reads).toEqual({ [row + '.q']: ['3'] });
  const saved = api.applyPatch(plan, base, batch);
  expect(saved.entries).toEqual([entries[0]!, { key: row + '.q', value: '4' }]);
  expect(Object.isFrozen(saved.entries)).toBe(true);
  expect(() => api.applyPatch(plan, base, {
    ...batch, changes: [first!, { ...second!, reads: first!.reads }],
  })).toThrow('EDIT_CONFLICT');
  expect(base.entries).toEqual(entries);
});

test('v4 action identity and generation preconditions cover deletion, replacement and anchors', () => {
  expect(plan.url).toContain('/_th/v4/');
  const replacement = api.patchEnvelope(plan, base, 'swap', [
    { opId: 'delete', change: { op: 'remove', name: 'items', row: 'paper' }, dependsOn: [], reads: [] },
    {
      opId: 'new',
      change: { op: 'insert', name: 'items', row: 'paper', values: { q: ['2'] } },
      dependsOn: ['delete'],
      reads: [],
    },
  ]);
  const replaced = api.applyPatch(plan, base, replacement);
  expect(replaced.entries).toEqual(base.entries);
  expect(replaced.rows[row]).not.toBe(base.rows[row]);
  expect(() => api.applyPatch(plan, replaced, patch)).toThrow('EDIT_CONFLICT');
  const insert = api.patchEnvelope(plan, base, 'add', [
    {
      opId: 'pen',
      change: { op: 'insert', name: 'items', row: 'pen', before: 'paper', values: { q: ['1'] } },
      dependsOn: [],
      reads: [],
    },
  ]);
  expect(() => api.applyPatch(plan, replaced, insert)).toThrow('EDIT_CONFLICT');
  const two = api.applyPatch(plan, base, insert);
  const move = api.patchEnvelope(plan, two, 'sort', [
    { opId: 'move', change: { op: 'move', name: 'items', row: 'paper', before: 'pen' }, dependsOn: [], reads: [] },
  ]);
  const moved = api.applyPatch(plan, two, move);
  expect(moved.rows).toEqual(two.rows);
  expect(moved.entries[0]?.value).toBe('paper');
  expect(() =>
    api.applyPatch(plan, base, {
      ...patch,
      changes: [{ ...patch.changes[0]!, reads: { [row + '.q']: ['old'] } }],
    }),
  ).toThrow('EDIT_CONFLICT');
  expect(() => api.applyPatch(plan, { ...base, epoch: 'second' }, patch)).toThrow();
  expect(() => api.applyPatch(plan, { ...base, documentId: 'other' }, patch)).toThrow();
  expect(() => api.applyPatch(plan, base, { ...patch, changes: [{ ...patch.changes[0]!, rows: {} }] })).toThrow();
  expect(() => api.patchEnvelope(plan, base, 'order', [{ ...set('2'), dependsOn: ['future'] }])).toThrow();
  expect(() =>
    api.createRouter(graph, {
      ...guards,
      execute: () => null,
      authorize: () => true,
      success: () => ({ location: '/' }),
    }),
  ).toThrow('atomic');
});

test('exact replay after lost response, reauthorization, expiry, unknown and denied changes', async () => {
  const store = api.memoryStore();
  await api.initialize(store, plan, base);
  let allowed = true,
    owner = 'alice';
  const router = api.createEditRouter(graph, {
    ...hooks(store),
    access: () => allowed,
    principalScope: () => owner,
  });
  const options = { origin, send: send(router) };
  const run = (p: api.Patch, mode: 'commit' | 'lookup' = 'commit') =>
    api.submitEdit(plan, p, 'token', mode, options);
  expect((await run(patch, 'lookup')).status).toBe('unknown');
  expect((await run(api.patchEnvelope(plan, base, 'invalid', [set('0')]))).status).toBe('invalid');
  await expect(api.submitEdit(plan, patch, 'wrong', 'commit', options)).rejects.toThrow('403');
  const session = api.createEditSession(plan, base);
  session.prepare('batch', [set('3')]);
  await expect(
    api.submitEdit(plan, patch, 'token', 'commit', {
      origin,
      send: async (req) => {
        await options.send(req);
        throw new Error('lost response');
      },
    }),
  ).rejects.toThrow('lost response');
  const saved = await run(patch, 'lookup');
  if (saved.status !== 'confirmed') throw new Error('not confirmed');
  session.commit(saved.receipt);
  expect(session.getSnapshot().commit).toBe(1);
  expect((await run(api.patchEnvelope(plan, base, 'batch', [set('4')]))).status).toBe('conflict');
  expect((await run(api.patchEnvelope(plan, session.getSnapshot(), 'again', [set('4')]))).status).toBe('conflict');
  expect((await run(api.patchEnvelope(plan, session.getSnapshot(), 'second', [set('4', 'write2')]))).status).toBe(
    'confirmed',
  );
  expect(await run(patch)).toEqual(saved);
  expect((await api.current(store, plan, 'doc')).history.length).toBe(2);
  allowed = false;
  await expect(run(patch, 'lookup')).rejects.toThrow('404');
  allowed = true;
  owner = 'bob';
  await expect(run(patch)).rejects.toThrow('404');
  owner = 'alice';
  await api.expireThrough(store, plan, 'doc', 1);
  expect(await run(patch)).toEqual({ status: 'expired', floor: 1, resync: true });
});

test('concurrent commits publish only one state and receipt', async () => {
  const store = api.memoryStore();
  await api.initialize(store, plan, base);
  let unlock!: () => void;
  const wait = new Promise<void>((r) => {
    unlock = r;
  });
  let n = 0;
  const router = api.createEditRouter(graph, {
    ...hooks(store),
    authorize: async () => {
      if (++n === 2) unlock();
      await wait;
      return true;
    },
  });
  const results = await Promise.all(
    [patch, api.patchEnvelope(plan, base, 'alternate', [set('4', 'other')])].map((p) =>
      api.submitEdit(plan, p, 'token', 'commit', { origin, send: send(router) }),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual(['confirmed', 'conflict']);
  expect((await api.current(store, plan, 'doc')).history.length).toBe(1);
});
test('SQLite restart, paused writes and lossless rollback fence off stale v3 and v4 writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-v4-'));
  const file = join(dir, 'state.db');
  let db = new Database(file);
  try {
    const adapter = await api.migration(old, graph, 'save');
    let store = api.sqliteStore(db);
    const initial = await adapter.importDocument(store, doc, api.v3.snapshot(old.plans.save!, 'legacy', entries));
    await expect(adapter.legacyWrite(store, 'doc', 'legacy', entries)).rejects.toThrow('REOPEN_DOCUMENT');
    const p = api.patchEnvelope(plan, initial, 'first', [set('5')]);
    const run = (p: api.Patch) =>
      api.submitEdit(plan, p, 'token', 'commit', {
        origin,
        send: send(api.createEditRouter(graph, hooks(store))),
      });
    expect((await run(p)).status).toBe('confirmed');
    db.close();
    db = new Database(file);
    store = api.sqliteStore(db);
    expect((await run(p)).status).toBe('confirmed');
    const state = await api.pauseWrites(store, plan, 'doc');
    expect(state.snapshot.commit).toBe(1);
    const pending = api.patchEnvelope(plan, state.snapshot, 'second', [set('6', 'different')]);
    expect((await run(pending)).status).toBe('conflict');
    const projected = await adapter.releaseToV3(store, 'doc', state.version);
    expect(projected.entries[1]!.value).toBe('5');
    expect(projected.revision).not.toBe('legacy');
    expect((await run(pending)).status).toBe('conflict');
    await expect(adapter.legacyWrite(store, 'doc', 'legacy', entries)).rejects.toThrow();
    expect((await adapter.legacyWrite(store, 'doc', projected.revision, entries)).entries).toEqual(entries);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('legacy staging fences stale writes on both sides of the cutover', async () => {
  const store = api.memoryStore();
  const adapter = await api.migration(old, graph, 'save');
  await adapter.stageLegacy(store, doc, api.v3.snapshot(old.plans.save!, 'legacy', entries));
  const closed = api.createEditRouter(graph, hooks(store));
  const run = (p: api.Patch) => api.submitEdit(plan, p, 'token', 'commit', { origin, send: send(closed) });
  expect((await run(patch)).status).toBe('conflict');
  const changed = await adapter.legacyWrite(store, 'doc', 'legacy', [
    entries[0]!,
    { key: row + '.q', value: '8' },
  ]);
  await expect(adapter.activate(store, 'doc', 'legacy')).rejects.toThrow('REVIEW_REQUIRED');
  const active = await adapter.activate(store, 'doc', changed.revision);
  expect(active.entries[1]!.value).toBe('8');
  await expect(adapter.legacyWrite(store, 'doc', changed.revision, entries)).rejects.toThrow();
  const paused = await api.pauseWrites(store, plan, 'doc');
  const rollback = await adapter.releaseToV3(store, 'doc', paused.version);
  expect(rollback.entries).toEqual(changed.entries);
  await expect(adapter.activate(store, 'doc', rollback.revision)).rejects.toThrow();
});
test('automatic expiry never reclaims a batch or operation ID', async () => {
  const store = api.memoryStore();
  await api.initialize(store, plan, base);
  const route = api.createEditRouter(graph, { ...hooks(store), retention: 1 });
  const run = (p: api.Patch) => api.submitEdit(plan, p, 'token', 'commit', { origin, send: send(route) });
  await run(patch);
  const next = (await api.current(store, plan, 'doc')).snapshot;
  await run(api.patchEnvelope(plan, next, 'next', [set('6', 'other')]));
  const latest = await api.current(store, plan, 'doc');
  expect(latest.history).toHaveLength(1);
  expect((await run(api.patchEnvelope(plan, latest.snapshot, 'batch', [set('7', 'third')]))).status).toBe(
    'expired',
  );
  expect((await run(api.patchEnvelope(plan, latest.snapshot, 'third', [set('7', 'write')]))).status).toBe(
    'conflict',
  );
});
