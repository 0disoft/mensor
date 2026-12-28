import { expect, test } from 'bun:test';
import * as sdk from '../../src/public.ts';

const origin = 'https://local.test';
const graph = await sdk.defineForm({
  format: 'typehtml-form/5',
  id: 'orders',
  retired: [],
  fields: {
    note: { name: 'memo', type: 'string' },
    rows: {
      name: 'items',
      type: 'collection',
      key: 'id',
      maxItems: 10,
      fields: {
        id: { name: 'sku', type: 'string', required: true },
        qty: { name: 'quantity', type: 'integer', required: true },
      },
    },
  },
  actions: {
    save: {
      path: '/save',
      patch: true,
      requestKey: true,
      executionVersion: '1',
      validationVersion: '1',
      documentScope: 'orders',
      output: 'opaque',
      rules: { size: ['rows'], order: ['rows#order'], total: ['rows[].qty'], external: [], always: ['note'] },
    },
  },
});
const plan = graph.plans.save!;
const row = (id: string) => sdk.rowAddress('rows', id);
const field = (id: string) => row(id) + '.qty';
const set = (name: string, value: string): sdk.Intent['change'] => ({ op: 'set', name, values: [value] });
const entries = ['a', 'b', 'c'].flatMap((id) => [
  { key: row(id) + '.id', value: id },
  { key: field(id), value: '1' },
]);

async function fixture() {
  let db = sdk.memoryStore();
  const cache = sdk.createRuleCache();
  const flags = {
    scope: 'team' as string | null,
    owner: 'alice',
    authorized: true,
    gap: false,
    race: false,
    fail: false,
  };
  const store: sdk.AtomicStore = {
    capability: db.capability,
    async load(key) {
      const s = await db.load(key);
      return s && flags.gap ? { ...s, history: [] } : s;
    },
    compareExchange: (key, version, next) => (flags.race ? false : db.compareExchange(key, version, next)),
  };
  const calls = { rows: [] as string[], order: 0, total: 0, external: 0, always: 0 };
  const policy: { version: string; mode: 'shadow' | 'reuse' } = { version: '1', mode: 'reuse' };
  const hooks: sdk.EditHooks<{ id: string }> = {
    store,
    allowedOrigins: [origin],
    authenticate: () => ({ id: flags.owner }),
    principalScope: (p) => p.id,
    csrfToken: () => 'token',
    access: () => true,
    authorize: () => flags.authorized,
    location: () => '/saved',
    rules: {
      size: sdk.rowRule(plan, 'rows', (item) => {
        calls.rows.push(String(item.sku));
        return flags.fail || Number(item.quantity) < 0 ? [{ address: [{ field: 'qty' }], code: 'SIZE' }] : [];
      }),
      order: () => {
        calls.order++;
        return [];
      },
      total: () => {
        calls.total++;
        return [];
      },
      external: () => {
        calls.external++;
        return [];
      },
      always: () => {
        calls.always++;
        return [];
      },
    },
    validationReuse: {
      cache,
      scope: () => flags.scope,
      deterministic: { size: policy, order: policy, total: policy, external: policy },
    },
  };
  const router = sdk.createEditRouter(graph, hooks);
  const full = sdk.createEditRouter(graph, { ...hooks, validationReuse: undefined });
  for (const documentId of ['one', 'two'])
    await sdk.initialize(store, plan, sdk.snapshot(plan, { documentId, epoch: 'epoch' }, entries));
  let i = 0;
  async function send(changes: sdk.Intent['change'][] = [set('note', 'value')], useFull = false, id = 'one') {
    const base = (await sdk.current(store, plan, id)).snapshot;
    const patch = sdk.patchEnvelope(
      plan,
      base,
      'b' + ++i,
      changes.map((change, j) => ({ opId: 'op' + i + '-' + j, change, reads: [], dependsOn: [] })),
    );
    calls.rows = [];
    return sdk.submitEdit(plan, patch, 'token', 'commit', {
      origin,
      send: (req) => {
        const headers = new Headers(req.headers);
        headers.set('origin', origin);
        return (useFull ? full : router)(new Request(req, { headers }));
      },
    });
  }
  async function warm() {
    expect((await send()).status).toBe('confirmed');
    expect((await send()).status).toBe('confirmed');
    expect(cache.stats().comparisons).toBe(5);
    expect(cache.stats().hits).toBe(0);
  }
  return {
    flags,
    cache,
    calls,
    send,
    warm,
    policy,
    store,
    async resetEpoch() {
      db = sdk.memoryStore();
      await sdk.initialize(store, plan, sdk.snapshot(plan, { documentId: 'one', epoch: 'new' }, entries));
    },
  };
}

test('only verified successes skip calls, changed rows, aggregate and order are distinct', async () => {
  const f = await fixture();
  await f.warm();
  await f.send([set(field('b'), '5')]);
  expect(f.calls).toEqual({ rows: ['b'], order: 2, total: 3, external: 3, always: 3 });
  expect(f.cache.stats().hits).toBe(3);
  await f.send([{ op: 'move', name: 'rows', row: 'c', before: 'a' }]);
  expect(f.calls.rows).toEqual(['c', 'a', 'b']);
  expect(f.calls.order).toBe(3);
  await f.send([
    { op: 'remove', name: 'rows', row: 'b' },
    { op: 'insert', name: 'rows', row: 'b', values: { qty: ['5'] } },
  ]);
  expect(f.calls.rows).toEqual(['c', 'a', 'b']);
  expect(f.calls.order).toBe(4);
});
test('reads intervening receipts through reverted values and falls back across gaps and expiry', async () => {
  const f = await fixture();
  await f.warm();
  await f.send([set(field('a'), '2')], true);
  await f.send([set(field('a'), '1')], true);
  await f.send();
  expect(f.calls.rows).toEqual(['a']);
  expect(f.calls.total).toBe(5);
  await f.send(undefined, true);
  await sdk.expireThrough(f.store, plan, 'one', 6);
  await f.send();
  expect(f.calls.rows).toEqual(['a', 'b', 'c']);
  const g = await fixture();
  await g.warm();
  g.flags.gap = true;
  g.flags.authorized = false;
  await expect(g.send()).rejects.toThrow('404');
  expect(g.calls.rows).toEqual(['a', 'b', 'c']);
});
test('document, permission scope, principal, missing context and rule version isolate evidence', async () => {
  const f = await fixture();
  await f.warm();
  await f.send(undefined, false, 'two');
  expect(f.calls.rows).toHaveLength(3);
  f.flags.owner = 'bob';
  await f.send();
  expect(f.calls.rows).toHaveLength(3);
  f.flags.owner = 'alice';
  f.flags.scope = 'other';
  await f.send();
  expect(f.calls.rows).toHaveLength(3);
  f.flags.scope = null;
  await f.send();
  expect(f.calls.rows).toHaveLength(3);
  f.flags.scope = 'team';
  f.policy.version = '2';
  await f.send();
  expect(f.calls.rows).toHaveLength(3);
  expect(f.cache.stats().hits).toBe(0);
});
test('shadow mismatch permanently disables this cache and preserves all issue addresses in order', async () => {
  const f = await fixture();
  f.policy.mode = 'shadow';
  await f.warm();
  f.flags.fail = true;
  const result = await f.send();
  expect(result).toEqual(await f.send(undefined, true));
  if (result.status !== 'invalid') throw Error('expected validation errors');
  expect(result.issues.map((i) => i.address)).toEqual(
    ['a', 'b', 'c'].map((id) => [{ field: 'rows' }, { row: id }, { field: 'qty' }]),
  );
  expect(f.cache.stats().disabled).toBe(true);
  f.cache.clear();
  f.policy.mode = 'reuse';
  f.flags.fail = false;
  for (let i = 0; i < 3; i++) await f.send();
  expect(f.cache.stats()).toMatchObject({ disabled: true, size: 0, hits: 0 });
});
test('denied, invalid and racing commits never establish proof', async () => {
  const f = await fixture();
  f.flags.authorized = false;
  await expect(f.send()).rejects.toThrow('404');
  f.flags.authorized = true;
  expect((await f.send([set(field('a'), '-1')])).status).toBe('invalid');
  f.flags.race = true;
  expect((await f.send()).status).toBe('conflict');
  expect(f.cache.stats().size).toBe(0);
  f.flags.race = false;
  await f.warm();
  const errors = await f.send([set(field('b'), '-1'), set(field('c'), '-2')]);
  expect(f.calls.rows).toEqual(['b', 'c']);
  expect(errors).toEqual(await f.send([set(field('b'), '-1'), set(field('c'), '-2')], true));
  expect(f.cache.stats().disabled).toBe(false);
});

test('a new epoch at an identical commit position and a cleared cache both require full checks', async () => {
  const f = await fixture();
  await f.warm();
  await f.resetEpoch();
  await f.send(undefined, true);
  await f.send(undefined, true);
  await f.send();
  expect(f.calls.rows).toEqual(['a', 'b', 'c']);
  expect(f.cache.stats().hits).toBe(0);
  await f.send();
  f.cache.clear();
  await f.send();
  expect(f.calls.rows).toEqual(['a', 'b', 'c']);
});
test('scalar publication preserves immutable prior snapshots and checks subsequent read guards', async () => {
  const f = await fixture();
  await f.warm();
  const before = (await sdk.current(f.store, plan, 'one')).snapshot;
  await f.send([set(field('a'), '7'), set(field('b'), '8')]);
  const after = (await sdk.current(f.store, plan, 'one')).snapshot;
  expect(before.entries.find((e) => e.key === field('a'))?.value).toBe('1');
  expect(after.entries.find((e) => e.key === field('a'))?.value).toBe('7');
  expect(after.rows).toBe(before.rows);
  expect(after.entries.every(Object.isFrozen)).toBe(true);
  const original = sdk.patchEnvelope(plan, before, 'check', [
    { opId: 'check', reads: [field('a')], dependsOn: [], change: set(field('b'), '4') },
  ]);
  expect(() => sdk.applyPatch(plan, after, { ...original, baseCommit: after.commit })).toThrow('EDIT_CONFLICT');
});
