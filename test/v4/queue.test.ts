import { test, expect } from 'bun:test';
import * as sdk from '../../src/public.ts';
import * as browser from '../../src/v4/browser.ts';

const origin = 'https://test.local';
const graph = await sdk.defineForm({
  format: 'typehtml-form/5',
  id: 'sheet',
  retired: [],
  fields: {
    a: { type: 'string', name: 'first', required: true },
    b: { type: 'string', name: 'second' },
    privateNote: { type: 'string', name: 'privateNote' },
  },
  actions: {
    save: {
      path: '/save',
      executionVersion: '1',
      output: 'opaque',
      patch: true,
      requestKey: true,
      documentScope: 'orders',
    },
  },
});
const plan = graph.plans.save!;
const policy = { scope: 'tenant.alice', fields: ['a', 'b'] };
const base = sdk.snapshot(plan, { documentId: 'doc', epoch: 'first' }, [
  { key: 'a', value: 'original' },
  { key: 'privateNote', value: 'secret' },
]);
const patch = (name: string, id: string, reads: string[] = []) =>
  sdk.patchEnvelope(plan, base, id, [
    {
      opId: 'edit' + id,
      dependsOn: [],
      reads,
      change: { op: 'set', name, values: [id] },
    },
  ]);
const first = patch('a', 'one'),
  second = patch('b', 'two');
const token = 'fresh-token';
async function fixture() {
  const store = sdk.memoryStore();
  await sdk.initialize(store, plan, base);
  const flags = { allowed: true, writes: 0 };
  const router = sdk.createEditRouter(graph, {
    store,
    allowedOrigins: [origin],
    authenticate: () => ({ id: 'alice' }),
    csrfToken: () => token,
    principalScope: (p) => p.id,
    access: () => flags.allowed,
    authorize: () => {
      flags.writes++;
      return true;
    },
    location: () => '/ok',
    reapply: 'auto',
    canReadCurrent: () => true,
  });
  const send = async (req: Request) => {
    const headers = new Headers(req.headers);
    headers.set('origin', origin);
    return router(new Request(req, { headers }));
  };
  let disk = JSON.stringify(sdk.captureEditQueue(plan, base, [first], policy));
  const persist = (d: sdk.QueueDraft | null) => {
    disk = JSON.stringify(d);
  };
  const open = () => browser.openEditQueue(plan, JSON.parse(disk), policy, persist);
  return {
    flags,
    open,
    send,
    options: { origin, send },
    persist,
    disk: () => disk,
    state: () => sdk.current(store, plan, 'doc'),
  };
}

test('restart before dispatch, after commit without reply, and after durable acknowledgement', async () => {
  const f = await fixture();
  const queue = f.open();
  expect(await queue.resume(token, f.options)).toEqual({ status: 'ready', batchId: 'one' });
  expect(f.flags.writes).toBe(0);
  queue.stop();
  const reopened = f.open();
  await expect(
    reopened.sendNext('one', token, {
      origin,
      send: async (req) => {
        const response = await f.send(req);
        if (!req.headers.has('TypeHTML-Queue')) {
          expect(JSON.parse(f.disk()).extensions.queue.attempt.batchId).toBe('one');
          await reopened.append(second);
          throw Error('lost reply');
        }
        return response;
      },
    }),
  ).rejects.toThrow('lost reply');
  expect(f.disk()).not.toMatch(/secret|privateNote|fresh-token|csrf/);
  expect(f.flags.writes).toBe(1);
  const recovered = f.open();
  expect(await recovered.resume(token, f.options)).toEqual({ status: 'reapply', batchId: 'two' });
  expect(recovered.draft?.extensions.queue).toMatchObject({
    baseCommit: 0,
    confirmed: 1,
    lastCommit: 1,
    following: [],
  });
  expect(recovered.draft?.patch).toEqual(second);
  expect(sdk.preflightDraft(graph, recovered.draft!).changes).toBe(1);
  const checkpoint = f.open();
  await expect(checkpoint.sendNext('one', token, f.options)).rejects.toThrow('no matching');
  expect((await checkpoint.sendNext('two', token, f.options)).status).toBe('confirmed');
  expect(f.flags.writes).toBe(2);
  expect(f.disk()).toBe('null');
  const current = await f.state();
  expect(current.history[1]?.original?.batchId).toBe('two');
  expect(current.snapshot.entries).toContainEqual({ key: 'a', value: 'one' });
  expect(current.snapshot.entries).toContainEqual({ key: 'b', value: 'two' });
  expect(current.snapshot.entries).toContainEqual({ key: 'privateNote', value: 'secret' });
});
test('failed acknowledgement persistence preserves the dispatched attempt and remaining work', async () => {
  const f = await fixture();
  await f.open().append(second);
  const commits: string[] = [];
  const options = {
    origin,
    send: async (request: Request) => {
      const body = new URLSearchParams(await request.clone().text());
      if (!body.has('_bc_lookup')) commits.push(body.get('_bc_request')!);
      return f.send(request);
    },
  };
  const failAcknowledgement = () =>
    sdk.openEditQueue(plan, JSON.parse(f.disk()), policy, async (next) => {
      if (!next?.extensions.queue.attempt) throw Error('acknowledgement storage full');
      f.persist(next);
    });

  const head = failAcknowledgement();
  await expect(head.sendNext('one', token, options)).rejects.toThrow('acknowledgement storage full');
  expect((await f.state()).snapshot.commit).toBe(1);
  expect(head.draft).toEqual(JSON.parse(f.disk()));
  expect(head.draft?.extensions.queue).toMatchObject({
    confirmed: 0, lastCommit: 0, attempt: first, following: [second],
  });
  head.stop();
  expect(await f.open().resume(token, options)).toEqual({ status: 'reapply', batchId: 'two' });
  expect(commits).toEqual(['one']);

  const tail = failAcknowledgement();
  await expect(tail.sendNext('two', token, options)).rejects.toThrow('acknowledgement storage full');
  const saved = await f.state();
  expect(saved.snapshot.commit).toBe(2);
  expect(saved.history[1]?.original?.batchId).toBe('two');
  const replacement = saved.history[1]!.receipt.patch;
  expect(replacement.batchId).not.toBe('two');
  expect(replacement.changes).toEqual(second.changes);
  expect(tail.draft).toEqual(JSON.parse(f.disk()));
  expect(tail.draft?.extensions.queue).toMatchObject({
    confirmed: 1, lastCommit: 1, attempt: replacement, following: [],
  });
  tail.stop();
  expect(await f.open().resume(token, options)).toEqual({ status: 'empty' });
  expect(f.disk()).toBe('null');
  expect(commits).toEqual(['one', replacement.batchId]);
  expect(await f.state()).toEqual(saved);
});

test('lost rebased receipt resolves the replacement, never resubmits the original', async () => {
  const f = await fixture();
  const q = f.open();
  await q.append(second);
  await q.sendNext('one', token, f.options);
  await expect(
    f.open().sendNext('two', token, {
      origin,
      send: async (req) => {
        const result = await f.send(req);
        if (!(req.headers.has('TypeHTML-Queue') || req.headers.has('TypeHTML-Reapply'))) throw Error('lost');
        return result;
      },
    }),
  ).rejects.toThrow('lost');
  expect(f.open().draft?.extensions.queue.attempt?.batchId).not.toBe('two');
  expect(await f.open().resume(token, f.options)).toEqual({ status: 'empty' });
  expect(f.flags.writes).toBe(2);
});
test('unconfirmed dispatch and overlapping follow-up remain queued for review', async () => {
  const f = await fixture();
  await expect(
    f.open().sendNext('one', token, {
      origin,
      send: async (req) => {
        if (req.headers.has('TypeHTML-Queue')) return f.send(req);
        throw Error('offline');
      },
    }),
  ).rejects.toThrow('offline');
  expect(await f.open().resume(token, f.options)).toEqual({ status: 'review', batchId: 'one', reason: 'unknown' });
  expect(f.flags.writes).toBe(0);
  const g = await fixture();
  const q = g.open();
  await q.append(patch('a', 'later'));
  await q.sendNext('one', token, g.options);
  expect((await g.open().resume(token, g.options)).status).toBe('review');
  expect(g.open().draft?.patch.batchId).toBe('later');
  expect(g.flags.writes).toBe(1);
});
test('authentication, checkpoint failures and stopped senders preserve the queue', async () => {
  const f = await fixture();
  const before = f.disk();
  await expect(f.open().resume('stale', f.options)).rejects.toThrow('403');
  f.flags.allowed = false;
  await expect(f.open().resume(token, f.options)).rejects.toThrow('404');
  f.flags.allowed = true;
  const q = sdk.openEditQueue(plan, JSON.parse(before), policy, async () => {
    throw Error('quota');
  });
  await expect(q.sendNext('one', token, f.options)).rejects.toThrow('quota');
  q.stop();
  await expect(q.sendNext('one', token, f.options)).rejects.toThrow();
  expect(f.flags.writes).toBe(0);
  expect(f.disk()).toBe(before);
});
test('legacy v4 drafts are unsubmitted, not receipt queries', async () => {
  const f = await fixture();
  const q = sdk.openEditQueue(plan, sdk.captureDraft(plan, base, first), policy, f.persist);
  expect(q.unsubmitted?.patch).toEqual(first);
  expect(
    await q.resume(token, {
      origin,
      send: async () => {
        throw Error('unexpected lookup');
      },
    }),
  ).toEqual({ status: 'unsubmitted' });
  await expect(q.sendNext('one', token, f.options)).rejects.toThrow('no matching');
  expect(f.flags.writes).toBe(0);
});
test('field restrictions, scope, duplicate ids, corrupt progress and attempts fail closed', () => {
  const saved = sdk.captureEditQueue(plan, base, [first, second], policy);
  expect(() => sdk.openEditQueue(plan, saved, { ...policy, scope: 'bob' }, () => {})).toThrow();
  expect(() => sdk.captureEditQueue(plan, base, [first, first], policy)).toThrow();
  expect(() => sdk.captureEditQueue(plan, base, [first], { ...policy, fields: ['b'] })).toThrow();
  expect(() => sdk.captureEditQueue(plan, base, [patch('privateNote', 'deny')], policy)).toThrow();
  expect(() => sdk.captureEditQueue(plan, base, [patch('a', 'deny', ['privateNote'])], policy)).toThrow();
  for (const change of [{ lastCommit: 3 }, { attempt: second }, { following: [first] }, { csrf: token }]) {
    const d = { ...saved, extensions: { queue: { ...saved.extensions.queue, ...change } } };
    expect(() => sdk.preflightDraft(graph, d)).toThrow();
    expect(() => sdk.openEditQueue(plan, d, policy, () => {})).toThrow();
  }
});
