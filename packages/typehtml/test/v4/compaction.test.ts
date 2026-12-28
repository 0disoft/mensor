import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import * as api from '../../src/public.ts';

const origin = 'https://test.local';
const graph = await api.defineForm({
  format: 'typehtml-form/5',
  id: 'supply',
  retired: [],
  fields: {
    items: {
      type: 'collection',
      name: 'lines',
      maxItems: 4,
      key: 'id',
      fields: {
        id: { type: 'string', name: 'sku', required: true },
        qty: { type: 'integer', name: 'quantity', required: true },
      },
    },
    note: { type: 'string', name: 'note' },
  },
  actions: {
    save: {
      path: '/save',
      executionVersion: '1',
      validationVersion: '1',
      rules: { count: ['items'] },
      output: 'opaque',
      requestKey: true,
      patch: true,
      documentScope: 'orders',
    },
  },
});
const plan = graph.plans.save!;
const row = api.rowAddress('items', 'x');
const base = api.snapshot(plan, { documentId: 'doc', epoch: 'first' }, [
  { key: row + '.id', value: 'x' },
  { key: row + '.qty', value: '1' },
]);
const set = (id: string): api.Intent => ({
  opId: id,
  change: { op: 'set', name: 'note', values: [id] },
  reads: [],
  dependsOn: [],
});
const swap: api.Intent[] = [
  { opId: 'delete', change: { op: 'remove', name: 'items', row: 'x' }, reads: [], dependsOn: [] },
  {
    opId: 'insert',
    change: { op: 'insert', name: 'items', row: 'x', values: { qty: ['1'] } },
    reads: [],
    dependsOn: ['delete'],
  },
];
async function fixture(store = api.memoryStore(), every = 2, undo = 1, reconnect = 1, cache?: api.RuleCache) {
  await api.initialize(store, plan, base);
  const pins = { pending: [] as number[], validation: [] as number[], migrating: false };
  let scope = 'one';
  const hooks: api.EditHooks<{ id: string }> = {
    store,
    allowedOrigins: [origin],
    authenticate: () => ({ id: 'alice' }),
    principalScope: (p) => p.id,
    access: () => true,
    csrfToken: () => 'token',
    authorize: () => true,
    location: () => '/saved',
    retention: 1,
    rules: { count: () => [] },
    undo: { fields: ['note'], allow: () => true },
    ...(cache && {
      validationReuse: { cache, scope: () => scope, deterministic: { count: { version: '1', mode: 'reuse' } } },
    }),
    ...(every && { compaction: { every, reconnect, undo, protect: () => pins } }),
  };
  const route = api.createEditRouter(graph, hooks);
  const options = {
    origin,
    send: (req: Request) => {
      const headers = new Headers(req.headers);
      headers.set('origin', origin);
      return route(new Request(req, { headers }));
    },
  };
  const state = () => api.current(store, plan, 'doc');
  const send = (p: api.Patch, mode: 'lookup' | 'commit' = 'commit') =>
    api.submitEdit(plan, p, 'token', mode, options);
  const make = async (id: string, intents = [set(id)]) =>
    api.patchEnvelope(plan, (await state()).snapshot, 'batch' + id, intents);
  const write = async (id: string) => {
    const result = await send(await make(id));
    if (result.status !== 'confirmed') throw Error('not confirmed');
    return result.receipt;
  };
  return {
    state,
    make,
    send,
    write,
    pins,
    options,
    hooks,
    store,
    setScope(value: string) {
      scope = value;
    },
  };
}
test('compacted and ordinary histories agree after replacement, delayed replay and rollback', async () => {
  const a = await fixture(),
    b = await fixture(api.memoryStore(), 0);
  const old = await a.make('swap', swap);
  expect(await a.send(old)).toEqual(await b.send(old));
  for (const id of ['a', 'b', 'c']) {
    const p = await a.make(id);
    expect(await a.send(p)).toEqual(await b.send(p));
  }
  const state = await a.state();
  expect(state.segment?.base.commit).toBe(2);
  expect(state.segment?.prefix).toHaveLength(1);
  expect(state.segment?.base.rows[row]).toBe('i:insert');
  expect(state.snapshot.rows[row]).not.toBe(base.rows[row]);
  expect(state.snapshot).toEqual((await b.state()).snapshot);
  const duplicate = await a.make('new', [set('delete')]);
  const staleId = await a.make('swap', [set('fresh')]);
  const last = state.history[0]!.receipt.patch;
  for (const p of [old, duplicate, staleId, last]) expect(await a.send(p)).toEqual(await b.send(p));
  expect((await a.send(old, 'lookup')).status).toBe('expired');
  expect((await a.send(duplicate)).status).toBe('conflict');
  expect((await a.send(staleId)).status).toBe('expired');
  const restored = await api.restoreHistory(a.store, plan, 'doc', state.version);
  expect(restored.segment?.base).toEqual(base);
  expect(restored.segment?.prefix).toHaveLength(3);
  for (const key of ['snapshot', 'history', 'expired', 'used', 'floor'] as const)
    expect(restored[key]).toEqual(state[key]);
  expect((await a.send(old)).status).toBe('expired');
  expect((await a.send(last)).status).toBe('confirmed');
  await expect(api.restoreHistory(a.store, plan, 'doc', restored.version)).rejects.toThrow();
});
test('reconnect, pending work, validation and migration protect the common floor', async () => {
  const f = await fixture(api.memoryStore(), 1, 1, 2);
  await f.write('a');
  await f.write('b');
  expect((await f.state()).floor).toBe(0);
  f.pins.pending = [0];
  f.pins.validation = [1];
  await f.write('c');
  expect((await f.state()).floor).toBe(0);
  f.pins.pending = [];
  await f.write('d');
  expect((await f.state()).floor).toBe(1);
  f.pins.validation = [];
  f.pins.migrating = true;
  await f.write('e');
  expect((await f.state()).floor).toBe(1);
  await expect(api.expireThrough(f.store, plan, 'doc', 3)).rejects.toThrow();
  f.pins.migrating = false;
  await f.write('f');
  expect((await f.state()).segment?.base.commit).toBe(4);
  f.pins.pending = [0];
  await f.write('g');
  expect((await f.state()).floor).toBe(4);
});
test('active rule cache and undo window remain usable after switching', async () => {
  const cache = api.createRuleCache();
  const f = await fixture(api.memoryStore(), 1, 2, 1, cache);
  await f.write('a');
  f.setScope('two');
  await f.write('b');
  await f.write('c');
  const receipt = await f.write('d');
  expect((await f.state()).floor).toBe(1);
  cache.clear();
  await f.write('e');
  expect((await f.state()).floor).toBe(3);
  const before = await f.state();
  const eligible = await api.previewUndo(plan, before.history[1]!.receipt, 'e', 'token', f.options);
  expect(eligible.status).toBe('preview');
  expect((await api.lookupEdit(plan, receipt.patch, 'token', f.options)).status).toBe('confirmed');
  expect(before.segment?.base.commit).toBe(3);
});
test('failed replay and rejected publication leave the old active version unchanged', async () => {
  const inner = api.memoryStore();
  let corrupt = false,
    blocked = false;
  const f = await fixture(
    {
      ...inner,
      async load(k) {
        const s = await inner.load(k);
        if (!s?.segment || !corrupt) return s;
        const wrong = { ...s.segment.base, rows: { [row]: 'wrong' } };
        return { ...s, segment: { ...s.segment, base: wrong } };
      },
      switchHistory(...args) {
        return blocked ? false : inner.switchHistory!(...args);
      },
    },
    1,
  );
  await f.write('a');
  const before = await f.state(),
    p = await f.make('b');
  corrupt = true;
  await expect(f.send(p)).rejects.toThrow();
  corrupt = false;
  expect(await f.state()).toEqual(before);
  blocked = true;
  expect((await f.send(p)).status).toBe('conflict');
  expect(await f.state()).toEqual(before);
  blocked = false;
  expect((await f.send(p)).status).toBe('confirmed');
  await expect(api.restoreHistory(f.store, plan, 'doc', before.version)).rejects.toThrow();
});
test('SQLite restore rejects a valid backup with a different row generation without switching history', async () => {
  const db = new Database(':memory:');
  try {
    const f = await fixture(api.sqliteStore(db), 1);
    const expired = await f.write('a');
    const live = await f.write('b');
    const before = await f.state();
    const archive = db.query<{ data: string }, []>('SELECT data FROM typehtml_history_v4').get();
    if (!archive) throw Error('expected archived history');
    const original: api.HistorySegment = JSON.parse(archive.data);
    const changed = { ...original.base, rows: { ...original.base.rows, [row]: 'other-generation' } };
    api.checkSnapshot(plan, changed);
    const damaged = JSON.stringify({ ...original, base: changed });
    const replace = db.query('UPDATE typehtml_history_v4 SET data = ?');
    expect(replace.run(damaged).changes).toBe(1);
    const restore = () => api.restoreHistory(api.sqliteStore(db), plan, 'doc', before.version);
    await expect(restore()).rejects.toMatchObject({ status: 409, code: 'HISTORY_MISMATCH' });
    expect(await f.state()).toEqual(before);
    expect(db.query('SELECT data FROM typehtml_history_v4').get()).toEqual({ data: damaged });
    expect((await f.send(expired.patch, 'lookup')).status).toBe('expired');
    expect(await f.send(live.patch, 'lookup')).toMatchObject({ status: 'confirmed', receipt: live });

    expect(replace.run(archive.data).changes).toBe(1);
    const restored = await restore();
    expect(restored.snapshot).toEqual(before.snapshot);
    expect(restored.floor).toBe(before.floor);
    expect(restored.history).toEqual(before.history);
    expect(db.query('SELECT data FROM typehtml_history_v4').get()).toBeNull();
  } finally {
    db.close();
  }
});

test('SQLite failure between quarantine and active CAS rolls back both records', async () => {
  const db = new Database(':memory:');
  try {
    const f = await fixture(api.sqliteStore(db), 1);
    await f.write('a');
    await f.write('b');
    const before = await f.state();
    const archive = db.query('SELECT * FROM typehtml_history_v4').all();
    expect(archive).toHaveLength(1);
    db.exec(
      "CREATE TRIGGER fail AFTER UPDATE ON typehtml_documents_v4 BEGIN SELECT RAISE(ABORT,'interrupt'); END",
    );
    await expect(f.write('c')).rejects.toThrow();
    expect(await f.state()).toEqual(before);
    expect(db.query('SELECT * FROM typehtml_history_v4').all()).toEqual(archive);
    db.exec('DROP TRIGGER fail');
    const restored = await api.restoreHistory(api.sqliteStore(db), plan, 'doc', before.version);
    expect(restored.snapshot).toEqual(before.snapshot);
    expect(db.query('SELECT * FROM typehtml_history_v4').all()).toHaveLength(0);
  } finally {
    db.close();
  }
});

test('SQLite transaction rollback reports the original failure even when the savepoint is gone', async () => {
  const db = new Database(':memory:');
  try {
    const f = await fixture(api.sqliteStore(db), 1);
    await f.write('a');
    await f.write('b');
    const before = await f.state();
    const archive = db.query('SELECT * FROM typehtml_history_v4').all();
    const errors: unknown[] = [];
    const route = api.createEditRouter(graph, { ...f.hooks, onError: (error) => errors.push(error) });
    db.exec("CREATE TRIGGER fail AFTER UPDATE ON typehtml_documents_v4 BEGIN SELECT RAISE(ROLLBACK,'switch interrupted'); END");
    const patch = await f.make('c');
    const response = await route(new Request(origin + plan.url, {
      method: 'POST',
      headers: { origin, accept: api.MEDIA },
      body: api.editBody(plan, patch, 'token', 'commit'),
    }));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('switch interrupted');
    expect(await f.state()).toEqual(before);
    expect(db.query('SELECT * FROM typehtml_history_v4').all()).toEqual(archive);
    expect(errors).toHaveLength(1);
    const failure = errors[0];
    expect(String(failure)).toContain('switch interrupted');
    expect(failure).toBeInstanceOf(AggregateError);
    if (failure instanceof AggregateError) {
      expect(failure.errors[0].message).toContain('switch interrupted');
      expect(failure.errors[1].message).toContain('no such savepoint');
    }
    db.exec('DROP TRIGGER fail');
    expect((await f.send(patch)).status).toBe('confirmed');
    expect((await f.state()).snapshot.commit).toBe(before.snapshot.commit + 1);
  } finally {
    db.close();
  }
});

test('rollout starts at the existing head and opt-out retires the isolated backup', async () => {
  const f = await fixture(api.memoryStore(), 0);
  await f.write('before');
  const router = api.createEditRouter(graph, {
    ...f.hooks,
    compaction: { every: 1, reconnect: 1, undo: 1, protect: () => f.pins },
  });
  const send = (req: Request) => {
    const headers = new Headers(req.headers);
    headers.set('origin', origin);
    return router(new Request(req, { headers }));
  };
  for (const id of ['first', 'second']) {
    const result = await api.submitEdit(plan, await f.make(id), 'token', 'commit', { origin, send });
    expect(result.status).toBe('confirmed');
  }
  const switched = await f.state();
  expect(switched.segment?.base.commit).toBe(2);
  expect(switched.segment?.previous).toBeDefined();
  const realKey = JSON.stringify([plan.formId, plan.documentScope, 'doc']);
  expect((await f.store.archive!(realKey, switched.segment!.previous!))?.base.commit).toBe(1);
  await f.write('manual');
  expect((await f.state()).segment).toBeUndefined();
  expect(await f.store.archive!(realKey, switched.segment!.previous!)).toBeUndefined();
});
test('unsupported adapters and invalid windows cannot silently bypass protected history', async () => {
  const f = await fixture();
  const { load, compareExchange, capability } = f.store;
  expect(() => api.createEditRouter(graph, { ...f.hooks, store: { load, compareExchange, capability } })).toThrow(
    'atomic history switch',
  );
  expect(() =>
    api.createEditRouter(graph, {
      ...f.hooks,
      compaction: { every: 0, reconnect: 1, undo: 1, protect: () => f.pins },
    }),
  ).toThrow('windows');
  const before = await f.state();
  f.pins.pending = [99];
  await expect(f.write('ahead')).rejects.toThrow();
  expect(await f.state()).toEqual(before);
});
