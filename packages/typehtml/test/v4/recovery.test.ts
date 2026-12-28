import { expect, test } from 'bun:test';
import * as api from '../../src/public.ts';

const origin = 'https://example.test';
const graph = await api.defineForm({
  format: 'typehtml-form/5',
  id: 'supply',
  retired: [],
  fields: { n: { name: 'quantity', type: 'integer', minimum: 1, required: true } },
  actions: {
    save: {
      path: '/supply',
      executionVersion: '1',
      output: 'opaque',
      patch: true,
      documentScope: 'orders',
      requestKey: true,
    },
  },
});
const plan = graph.plans.save!;
const base = api.snapshot(plan, { documentId: 'order', epoch: 'first' }, [{ key: 'n', value: '1' }]);
const set = (value: string) =>
  ({
    opId: 'write' + value,
    dependsOn: [],
    reads: ['n'],
    change: { op: 'set', name: 'n', values: [value] },
  }) as const;
async function setup(full = false) {
  const store = api.memoryStore();
  await api.initialize(store, plan, base);
  const user = { id: 'alice', allowed: true };
  const writes: string[] = [];
  const calls: string[] = [];
  const route = api.createEditRouter(graph, {
    store,
    allowedOrigins: [origin],
    authenticate: () => ({ id: user.id }),
    csrfToken: () => 'token',
    principalScope: (p) => p.id,
    access: (ctx) => {
      calls.push(ctx.principal.id + '/' + ctx.mode);
      return user.allowed;
    },
    ...(full && { canReadCurrent: () => true }),
    authorize: (ctx) => {
      writes.push(ctx.principal.id);
      return true;
    },
    location: () => '/saved',
  });
  const send = (req: Request) => {
    const headers = new Headers(req.headers);
    headers.set('origin', origin);
    return route(new Request(req, { headers }));
  };
  const session = api.createEditSession(plan, base);
  const patch = session.prepare('batch', [set('3')]);
  return { store, user, writes, calls, session, patch, send };
}
test('lost acknowledgement after a concurrent write keeps three distinct versions', async () => {
  const { session, patch, store, send, user, writes, calls } = await setup(true);
  let sent = 0;
  const options = {
    origin,
    recovery: 'auto' as const,
    send: async (req: Request) => {
      if (++sent > 1) return send(req);
      expect((await send(req)).status).toBe(200);
      session.stage([set('4')]);
      user.id = 'bob';
      const head = (await api.current(store, plan, 'order')).snapshot;
      const second = api.patchEnvelope(plan, head, 'bob', [set('7')]);
      expect((await api.submitEdit(plan, second, 'token', 'commit', { origin, send })).status).toBe('confirmed');
      user.id = 'alice';
      throw new Error('lost');
    },
  };
  const saving = api.savePending(session, 'token', options);
  await expect(api.savePending(session, 'token', options)).rejects.toThrow('already sent');
  const result = await saving;
  expect(writes).toEqual(['alice', 'bob']);
  expect(calls).toEqual(['alice/commit', 'bob/commit', 'alice/lookup']);
  expect(sent).toBe(2);
  expect(result).toMatchObject({ status: 'confirmed', receipt: { commit: 1, patch }, current: { commit: 2 } });
  expect(result.current?.snapshot?.entries[0]?.value).toBe('7');
  expect(session.getSnapshot().entries[0]?.value).toBe('3');
  expect(session.staged).toEqual([set('4')]);
  const next = session.prepareNext('next');
  expect(next.baseCommit).toBe(1);
  expect(api.applyPatch(plan, session.getSnapshot(), next).entries[0]?.value).toBe('4');
});
test('observe a broken body without applying it or exposing a full snapshot by default', async () => {
  const { session, patch, send } = await setup();
  const result = await api.savePending(session, 'token', {
    origin,
    recovery: 'observe',
    send: async (req) => {
      const response = await send(req);
      if (req.headers.has('TypeHTML-Recovery')) return response;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('lost'));
          },
        }),
        { headers: response.headers },
      );
    },
  });
  expect(result.current).toEqual({ commit: 1 });
  expect(session.pending).toBe(patch);
  const legacy = await api.submitEdit(plan, patch, 'token', 'lookup', { origin, send });
  expect(legacy).not.toHaveProperty('current');
  if (result.status !== 'confirmed') throw Error('expected confirmation');
  session.commit(result.receipt);
  expect(session.getSnapshot().commit).toBe(1);
});
test('revocation or owner mismatch hides both historical and current content', async () => {
  const { session, send, user, patch, writes } = await setup(true);
  await api.savePending(session, 'token', { origin, send });
  for (const id of ['alice', 'bob']) {
    user.id = id;
    user.allowed = id === 'bob';
    const response = await send(
      new Request(origin + plan.url, {
        method: 'POST',
        headers: { accept: api.MEDIA, 'TypeHTML-Recovery': 'current' },
        body: api.editBody(plan, patch, 'token', 'lookup'),
      }),
    );
    expect(response.status).toBe(404);
    expect(await response.text()).not.toMatch(/write3|snapshot|receipt|entries|batch/);
  }
  expect(writes).toEqual(['alice']);
});
test('unknown, mismatched and expired lookups never execute a write', async () => {
  const { session, patch, store, send, writes } = await setup(true);
  const opts = { origin, send };
  const result = await api.savePending(session, 'token', {
    origin,
    recovery: 'auto',
    send: async (req) => {
      if (!req.headers.has('TypeHTML-Recovery')) throw Error('offline');
      return send(req);
    },
  });
  expect(result.status).toBe('unknown');
  expect(session.pending).toBe(patch);
  await expect(api.savePending(session, 'token', opts)).rejects.toThrow('already sent');
  expect(writes).toEqual([]);
  await api.submitEdit(plan, patch, 'token', 'commit', opts);
  const different = api.patchEnvelope(plan, base, 'batch', [set('5')]);
  expect(await api.lookupEdit(plan, different, 'token', opts)).toEqual({
    status: 'conflict',
    floor: 0,
    resync: false,
  });
  await api.expireThrough(store, plan, 'order', 1);
  expect(await api.lookupEdit(plan, patch, 'token', opts)).toEqual({ status: 'expired', floor: 1, resync: true });
  expect(writes).toEqual(['alice']);
});
for (const phase of ['before-read', 'reading-422']) {
  test('cancelling an edit releases the response body: ' + phase, async () => {
    const { session, patch } = await setup();
    const stop = new AbortController();
    const reason = new Error('stop edit');
    let cancelled: unknown;
    let requests = 0;
    const saving = api.savePending(session, 'token', {
      origin,
      signal: stop.signal,
      recovery: 'auto',
      send: async () => {
        requests++;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            stop.abort(reason);
            if (!cancelled) controller.close();
          },
          cancel(error) {
            cancelled = error;
          },
        }, { highWaterMark: 0 });
        if (phase === 'before-read') stop.abort(reason);
        return new Response(stream, {
          status: phase === 'before-read' ? 200 : 422,
          headers: { 'content-type': api.MEDIA },
        });
      },
    });
    await expect(saving).rejects.toThrow('stop edit');
    expect(cancelled).toBe(reason);
    expect(requests).toBe(1);
    expect(session.pending).toBe(patch);
  });
}

test('edit receipts accept equivalent media types but reject other protocols', async () => {
  const { session, patch, send, writes } = await setup();
  const respond = (type: string) => async (request: Request) => {
    const response = await send(request);
    return new Response(response.body, { status: response.status, headers: { 'content-type': type } });
  };
  const result = await api.savePending(session, 'token', {
    origin,
    send: respond(api.MEDIA.toUpperCase() + ' ; charset=utf-8'),
  });
  expect(result.status).toBe('confirmed');
  expect(session.getSnapshot().commit).toBe(1);
  expect(session.pending).toBeUndefined();
  await expect(api.lookupEdit(plan, patch, 'token', {
    origin,
    send: respond('application/vnd.typehtml.submission-v4+json'),
  })).rejects.toThrow('unexpected edit response');
  expect(writes).toEqual(['alice']);
});

test('manual loss, abort and rejected responses do not trigger lookup', async () => {
  for (const mode of ['manual', 'abort', 'denied']) {
    const { session, send, user, patch } = await setup();
    const controller = new AbortController();
    let attempts = 0;
    await expect(
      api.savePending(session, 'token', {
        origin,
        signal: controller.signal,
        recovery: mode === 'manual' ? 'manual' : 'auto',
        send: async (req) => {
          attempts++;
          if (mode === 'denied') {
            user.allowed = false;
            return send(req);
          }
          if (mode === 'abort') controller.abort();
          throw Error('lost');
        },
      }),
    ).rejects.toThrow();
    expect(session.pending).toBe(patch);
    expect(attempts).toBe(1);
  }
});
test('a mismatched current document cannot advance the pending session', async () => {
  const { session, patch, send } = await setup(true);
  await expect(
    api.savePending(session, 'token', {
      origin,
      recovery: 'auto',
      send: async (req) => {
        const response = await send(req);
        if (!req.headers.has('TypeHTML-Recovery')) throw Error('lost');
        const data = JSON.parse(await response.text());
        data.current.snapshot.documentId = 'another';
        return Response.json(data, { headers: response.headers });
      },
    }),
  ).rejects.toThrow('current snapshot mismatch');
  expect(session.pending).toBe(patch);
});

test('4.0 receipt alone can confirm a lost response without claiming freshness', async () => {
  const { session, send, calls } = await setup(true);
  const outcome = await api.savePending(session, 'token', {
    origin,
    recovery: 'auto',
    send: async (request) => {
      const headers = new Headers(request.headers);
      headers.delete('TypeHTML-Recovery');
      const response = await send(new Request(request, { headers }));
      if (calls.length === 1) throw new Error('lost');
      return response;
    },
  });
  expect(outcome.status).toBe('confirmed');
  expect(outcome).not.toHaveProperty('current');
  expect(session.getSnapshot().commit).toBe(1);
  expect(calls).toEqual(['alice/commit', 'alice/lookup']);
});

test('revocation between commit and automatic lookup keeps local work pending', async () => {
  const { session, send, user, patch, calls, writes } = await setup(true);
  await expect(
    api.savePending(session, 'token', {
      origin,
      recovery: 'auto',
      send: async (request) => {
        const response = await send(request);
        if (calls.length === 1) {
          session.stage([set('9')]);
          user.allowed = false;
          throw new Error('lost');
        }
        return response;
      },
    }),
  ).rejects.toThrow('404');
  expect(session.pending).toBe(patch);
  expect(session.getSnapshot().commit).toBe(0);
  expect(session.staged).toEqual([set('9')]);
  expect(calls).toEqual(['alice/commit', 'alice/lookup']);
  expect(writes).toEqual(['alice']);
});
