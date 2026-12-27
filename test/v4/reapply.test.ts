import { expect, test } from 'bun:test';
import * as api from '../../src/public.ts';
import * as browser from '../../src/v4/browser.ts';

const origin = 'https://local.test';
const row = (id: string) => api.rowAddress('rows', id);
const field = (id: string) => row(id) + '.qty';
async function fixture(mode: 'auto' | 'observe' | 'off' = 'auto', deps: string[] = ['note']) {
  const graph = await api.defineForm({
    format: 'typehtml-form/5',
    id: 'buy',
    retired: [],
    fields: {
      rows: {
        type: 'collection',
        key: 'id',
        name: 'items',
        maxItems: 5,
        fields: {
          id: { type: 'string', name: 'id', required: true },
          qty: { type: 'integer', minimum: 1, required: true, name: 'quantity' },
        },
      },
      note: { type: 'string', name: 'note' },
    },
    actions: {
      save: {
        path: '/save',
        executionVersion: '1',
        validationVersion: '1',
        rules: { check: deps },
        documentScope: 'orders',
        requestKey: true,
        patch: true,
        output: 'opaque',
      },
    },
  });
  const plan = graph.plans.save!;
  const base = api.snapshot(
    plan,
    { documentId: 'doc', epoch: 'epoch' },
    ['a', 'b', 'c'].flatMap((id) => [
      { key: row(id) + '.id', value: id },
      { key: field(id), value: '1' },
    ]),
  );
  const store = api.memoryStore();
  await api.initialize(store, plan, base);
  const flags = { allowed: true, valid: true, checks: 0, authorized: 0, gap: false };
  const router = api.createEditRouter(graph, {
    store: {
      ...store,
      async load(key) {
        const state = await store.load(key);
        return state && flags.gap ? { ...state, history: [] } : state;
      },
    },
    ...(mode === 'off' ? {} : { reapply: mode }),
    allowedOrigins: [origin],
    csrfToken: () => 'token',
    authenticate: () => ({ id: 'alice' }),
    principalScope: (p) => p.id,
    access: () => true,
    authorize: () => {
      flags.authorized++;
      return flags.allowed;
    },
    location: () => '/ok',
    rules: {
      check: () => {
        flags.checks++;
        return flags.valid ? [] : [{ address: [{ field: 'note' }], code: 'invalid' }];
      },
    },
  });
  const send = (req: Request) => {
    const headers = new Headers(req.headers);
    headers.set('origin', origin);
    return router(new Request(req, { headers }));
  };
  const prepared: api.Patch[] = [];
  const auto = {
    origin,
    send,
    mode: 'auto' as const,
    onPrepared: (p: api.Patch) => {
      prepared.push(p);
    },
  };
  const state = () => api.current(store, plan, 'doc');
  const edit = (snapshot: api.Snapshot, id: string, value: string, reads: string[] = []) =>
    api.patchEnvelope(plan, snapshot, crypto.randomUUID(), [
      {
        opId: crypto.randomUUID(),
        dependsOn: [],
        reads,
        change: { op: 'set', name: field(id), values: [value] },
      },
    ]);
  const commit = (patch: api.Patch) => api.submitEdit(plan, patch, 'token', 'commit', { origin, send });
  const write = async (id: string, value: string, reads: string[] = []) => {
    expect((await commit(edit((await state()).snapshot, id, value, reads))).status).toBe('confirmed');
  };
  const local = edit(base, 'a', '3', [field('a')]);
  const run = () => browser.reapplyEdit(plan, local, 'token', auto);
  return { state, store, local, auto, plan, base, flags, prepared, commit, write, edit, run };
}

test('independent rows survive a stale write, observation and a single authorized reapplication', async () => {
  const { state, local, auto, plan, flags, prepared, commit, write, run } = await fixture();
  await write('b', '2');
  expect((await commit(local)).status).toBe('conflict');
  expect((await api.reapplyEdit(plan, local, 'token', { origin, send: auto.send })).decision).toBe('independent');
  expect((await state()).snapshot.commit).toBe(1);
  const result = await run();
  expect(result.outcome.status).toBe('confirmed');
  expect(prepared).toHaveLength(1);
  expect(result.replacement?.changes).toEqual(local.changes);
  expect(result.replacement?.batchId).not.toBe(local.batchId);
  const saved = await state();
  expect(saved.history[1]?.original).toEqual({ batchId: local.batchId, baseCommit: 0 });
  expect(saved.snapshot.entries.filter((e) => e.key.endsWith('.qty')).map((e) => e.value)).toEqual([
    '3',
    '2',
    '1',
  ]);
  expect((await run()).decision).toBe('already-used');
  expect(prepared).toHaveLength(1);
  expect(flags.checks).toBe(2);
  expect(flags.authorized).toBe(2);
});

test('a reapplied batch reserves the original ID through receipt expiry', async () => {
  const { state, local, plan, store, edit, commit, run, write } = await fixture();
  await write('b', '2');
  expect((await run()).outcome.status).toBe('confirmed');
  const reused = { ...edit((await state()).snapshot, 'b', '4'), batchId: local.batchId };
  expect((await commit(reused)).status).toBe('conflict');
  await api.expireThrough(store, plan, 'doc', 2);
  expect((await commit(reused)).status).toBe('expired');
  expect((await state()).snapshot.commit).toBe(2);
});

test('no new batch for current, confirmed, expired or missing history', async () => {
  const { run, write, plan, store, flags, prepared } = await fixture();
  expect((await run()).decision).toBe('unavailable');
  await write('b', '2');
  flags.gap = true;
  expect((await run()).decision).toBe('history-gap');
  flags.gap = false;
  await api.expireThrough(store, plan, 'doc', 1);
  expect((await run()).outcome.status).toBe('expired');
  expect(prepared).toHaveLength(0);
  const other = await fixture();
  expect((await other.commit(other.local)).status).toBe('confirmed');
  expect((await other.run()).decision).toBe('already-used');
  expect(other.prepared).toHaveLength(0);
});

test('reverted writes, reads in either direction and order changes block reapplication', async () => {
  const f = await fixture();
  await f.write('a', '2');
  await f.write('a', '1');
  expect((await f.run()).decision).toBe('overlap');
  const g = await fixture();
  await g.write('b', '2', [field('a')]);
  expect((await g.run()).decision).toBe('overlap');
  const h = await fixture();
  await h.write('b', '2');
  expect((await api.reapplyEdit(h.plan, h.edit(h.base, 'a', '3', [field('b')]), 'token', h.auto)).decision).toBe(
    'overlap',
  );
  const j = await fixture();
  await j.commit(
    api.patchEnvelope(j.plan, j.base, 'order', [
      { opId: 'move', reads: [], dependsOn: [], change: { op: 'move', name: 'rows', row: 'c', before: 'b' } },
    ]),
  );
  expect((await j.run()).decision).toBe('structure');
  for (const ctx of [f, g, h, j]) expect(ctx.prepared).toHaveLength(0);
});

test('aggregate and external rules block independent-looking writes', async () => {
  for (const dependencies of [['rows[].qty'], ['rows'], []]) {
    const f = await fixture('auto', dependencies);
    await f.write('b', '2');
    expect((await f.run()).decision).toBe('rule');
    expect(f.prepared).toHaveLength(0);
  }
});

test('v4.2 fallback and observe mode never write, validation and authorization run again', async () => {
  for (const mode of ['off', 'observe'] as const) {
    const f = await fixture(mode);
    await f.write('b', '2');
    expect((await f.run()).decision).toBe(mode === 'off' ? 'unavailable' : 'independent');
    expect(f.prepared).toHaveLength(0);
  }
  const f = await fixture();
  await f.write('b', '2');
  f.flags.valid = false;
  expect((await f.run()).outcome.status).toBe('invalid');
  f.flags.valid = true;
  f.flags.allowed = false;
  await expect(f.run()).rejects.toThrow('404');
  expect((await f.state()).snapshot.commit).toBe(1);
});

test('server rechecks history and rejects racing or forged replacements', async () => {
  const f = await fixture();
  await f.write('b', '2');
  const result = await api.reapplyEdit(f.plan, f.local, 'token', {
    ...f.auto,
    onPrepared: async () => {
      await f.write('a', '4');
    },
  });
  expect(result.outcome.status).toBe('conflict');
  const forged = { ...f.local, batchId: 'forged', baseCommit: 2 };
  const body = api.editBody(f.plan, forged, 'token', 'commit');
  body.set('_bc_reapply', '0:' + f.local.batchId);
  expect(
    (await f.auto.send(new Request(origin + f.plan.url, { method: 'POST', headers: { accept: api.MEDIA }, body })))
      .status,
  ).toBe(409);
  expect((await f.state()).snapshot.commit).toBe(2);
});

test('lost replacement response can be recovered using its saved batch without another write', async () => {
  const f = await fixture();
  await f.write('b', '2');
  await expect(
    api.reapplyEdit(f.plan, f.local, 'token', {
      ...f.auto,
      send: async (req) => {
        const response = await f.auto.send(req);
        if (!req.headers.has('TypeHTML-Reapply')) throw Error('lost');
        return response;
      },
    }),
  ).rejects.toThrow('lost');
  expect((await api.lookupEdit(f.plan, f.prepared[0]!, 'token', f.auto)).status).toBe('confirmed');
  expect((await f.run()).decision).toBe('already-used');
  expect((await f.state()).snapshot.commit).toBe(2);
});
