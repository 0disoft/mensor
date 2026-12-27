import { expect, test } from 'bun:test';
import {
  createRuleCache,
  createRouter,
  defineForm,
  MEDIA,
  rowRule,
  InMemoryIdempotencyStore,
  captureDraft,
  reconcileVersions,
  snapshot,
  patchEnvelope,
  type Graph,
  type Rule,
  type ValidationReuse,
} from '../../src/v3/index.ts';
import { base } from './graph.test.ts';
const origin = 'https://example.test';
const common = {
  allowedOrigins: [origin],
  authenticate: () => ({ id: 1 }),
  csrfToken: () => 'token',
  authorize: () => true,
  execute: () => ({}),
  success: () => ({ location: '/ok' }),
};
const post = (graph: Graph, body: string) =>
  new Request(origin + graph.plans.save!.url, {
    method: 'POST',
    headers: { origin, accept: MEDIA },
    body: new URLSearchParams('_bc_csrf=token&' + body),
  });
type Mode = 'reuse' | 'shadow';
const spec = { ...base.actions.save, validationVersion: '1', rules: { check: ['f17'], external: [] } };
const build = (id = 'f17', extra = false, version = '1', executionVersion = '1') =>
  defineForm({
    ...base,
    fields: { [id]: base.fields.f17, ...(extra && { note: { type: 'string' as const, name: 'note' } }) },
    actions: { save: { ...spec, executionVersion, validationVersion: version, rules: { check: [id], external: [] } } },
  });
const issue = { address: [{ field: 'f17' }], code: 'BAD' };

test('reuse requires agreement and matches dependency identity, versions and scope across contracts', async () => {
  const cache = createRuleCache();
  let calls = 0,
    external = 0;
  function handler(graph: Graph, mode: Mode, scope = 'one', version = '1') {
    const route = createRouter(graph, {
      ...common,
      rules: {
        check: () => {
          calls++;
          return [];
        },
        external: () => {
          external++;
          return [];
        },
      },
      validationReuse: {
        cache,
        deterministic: { check: { version, mode } },
        context: () => ({ scope, source: 'direct' }),
      },
    });
    return async (body = 'f17=1') => expect((await route(post(graph, body))).status).toBe(200);
  }
  const old = await build(),
    current = await build('f17', true);
  await handler(old, 'shadow')();
  await handler(old, 'shadow')();
  expect(cache.stats().comparisons).toBe(1);
  await handler(current, 'reuse')('f17=1&note=a');
  expect(calls).toBe(2);
  await handler(current, 'reuse')('f17=2');
  await handler(current, 'reuse', 'two')();
  await handler(current, 'reuse', 'one', '2')();
  await handler(await build('f17', true, '2'), 'reuse')();
  await handler(await build('f17', true, '1', '2'), 'reuse')();
  await handler(await build('f18'), 'reuse')('f18=1');
  expect(calls).toBe(8);
  expect(external).toBe(9);
  expect(cache.stats().hits).toBe(1);
  cache.clear();
  await handler(current, 'reuse')();
  expect(calls).toBe(9);
});
test('shadow mismatch trips the rule and never caches invalid output', async () => {
  const cache = createRuleCache(),
    graph = await build();
  let fail = false;
  const handler = (mode: Mode) =>
    createRouter(graph, {
      ...common,
      rules: { check: () => (fail ? [issue] : []), external: () => [] },
      validationReuse: {
        cache,
        deterministic: { check: { version: '1', mode } },
        context: () => ({ scope: 'a', source: 'direct' }),
      },
    });
  const shadow = handler('shadow');
  for (const _ of [1, 2]) expect((await shadow(post(graph, 'f17=1'))).status).toBe(200);
  fail = true;
  expect((await shadow(post(graph, 'f17=1'))).status).toBe(422);
  expect(cache.stats()).toMatchObject({ size: 0, disabled: ['check'] });
  fail = false;
  const reuse = handler('reuse');
  for (const _ of [1, 2]) expect((await reuse(post(graph, 'f17=1'))).status).toBe(200);
  fail = true;
  expect((await reuse(post(graph, 'f17=1'))).status).toBe(422);
  expect(cache.stats().hits).toBe(0);
});
test('cached passes cannot bypass input parsing, CSRF, authorization or receipt conflicts', async () => {
  const graph = await defineForm({
    ...base,
    actions: { save: { ...spec, requestKey: true } },
    fields: { ...base.fields, n: { type: 'string', name: 'note' } },
  });
  let writes = 0,
    authorized = 0,
    allowed = true;
  const cache = createRuleCache();
  const route = createRouter(graph, {
    ...common,
    authorize: () => {
      authorized++;
      return allowed;
    },
    execute: () => ++writes,
    receipts: { store: new InMemoryIdempotencyStore(), principalScope: () => 'owner' },
    rules: { check: () => [], external: () => [] },
    validationReuse: {
      cache,
      deterministic: { check: { version: '1', mode: 'reuse' } },
      context: () => ({ scope: 'owner', source: 'direct' }),
    },
  });
  const request = (body = 'f17=1') => route(post(graph, '_bc_request=abcdefghijklmnop&' + body));
  for (const _ of [1, 2, 3]) expect((await request()).status).toBe(200);
  expect((await request('f17=1&n=different')).status).toBe(409);
  allowed = false;
  expect((await request()).status).toBe(404);
  expect((await request('f17=bad')).status).toBe(422);
  expect(
    (
      await route(
        new Request(origin + graph.plans.save!.url, {
          method: 'POST',
          headers: { origin },
          body: new URLSearchParams('f17=1'),
        }),
      )
    ).status,
  ).toBe(403);
  expect([writes, authorized, cache.stats().hits]).toEqual([1, 5, 3]);
});
test('row cache preserves error order, invalidates order changes and keeps repeated values ordered', async () => {
  const graph = await defineForm({
    ...base,
    fields: {
      items: {
        type: 'collection',
        name: 'rows',
        key: 'id',
        maxItems: 5,
        fields: {
          id: { type: 'string', name: 'key', required: true },
          t: { type: 'array', name: 'tags', items: { type: 'string' } },
        },
      },
    },
    actions: { save: { ...spec, rules: { each: ['items'], tags: ['items[].t'], order: ['items#order'] } } },
  });
  const cache = createRuleCache();
  let checked = 0,
    tags = 0,
    order = 0;
  const mode = 'reuse';
  const route = createRouter(graph, {
    ...common,
    rules: {
      each: rowRule(graph.plans.save!, 'items', (row) => {
        checked++;
        return Array.isArray(row.tags) && row.tags.includes('bad') ? [{ code: 'BAD', address: [{ field: 't' }] }] : [];
      }),
      tags: () => {
        tags++;
        return [];
      },
      order: () => {
        order++;
        return [];
      },
    },
    validationReuse: {
      cache,
      deterministic: { each: { version: 'v', mode }, tags: { version: 'v', mode }, order: { version: 'v', mode } },
      context: () => ({ scope: 'a', source: 'direct' }),
    },
  });
  const a = 'items{QQ}.id=A&items{QQ}.t=x&items{QQ}.t=y',
    b = 'items{Qg}.id=B&items{Qg}.t=x';
  const send = (...rows: string[]) => route(post(graph, rows.join('&')));
  for (const _ of [1, 2, 3]) expect((await send(a, b)).status).toBe(200);
  expect([checked, tags, order]).toEqual([4, 2, 2]);
  await send(a.replace('=x', '=y').replace(/=y$/, '=x'), b);
  expect([checked, tags, order]).toEqual([5, 3, 2]);
  await send(b, a);
  expect([checked, tags, order]).toEqual([7, 4, 3]);
  await send(a);
  expect([checked, tags, order]).toEqual([8, 5, 4]);
  const failed = await send(b.replace('=x', '=bad'), a.replace('=x', '=bad'));
  expect(failed.status).toBe(422);
  expect(await failed.json()).toMatchObject({
    issues: ['B', 'A'].map((row) => ({ address: [{ field: 'items' }, { row }, { field: 't' }], code: 'BAD' })),
  });
});
test('unresolved migration or absent scope forces full checks even on a validated patch', async () => {
  const g = await defineForm({
    ...base,
    fields: { ...base.fields, n: { type: 'string', name: 'note' } },
    actions: { save: { ...spec, patch: true } },
  });
  const plan = g.plans.save!;
  const data = (value: string, rev: string) => ({
    graph: g,
    draft: captureDraft(g, snapshot(plan, rev, [{ key: 'f17', value }])),
  });
  const remote = data('1', '2');
  const conflict = reconcileVersions(data('2', '1'), data('3', '1'), remote);
  expect(conflict.kind).toBe('conflict');
  let count = 0,
    external = 0;
  const cache = createRuleCache();
  let context: ReturnType<ValidationReuse<{ id: number }>['context']> = { scope: 'a', source: 'direct' };
  const route = createRouter(g, {
    ...common,
    snapshot: () => ({ ...remote.draft.snapshot, validatedVersion: plan.validationDigest }),
    rules: {
      check: () => {
        count++;
        return [];
      },
      external: () => {
        external++;
        return [];
      },
    },
    validationReuse: { cache, deterministic: { check: { version: 'v', mode: 'reuse' } }, context: () => context },
  });
  const patch = patchEnvelope(plan, '2', [{ op: 'set', name: 'n', values: ['a'] }]);
  const send = async () =>
    expect((await route(post(g, '_bc_revision=2&_bc_patch=' + encodeURIComponent(JSON.stringify(patch))))).status).toBe(
      200,
    );
  await send();
  await send();
  await send();
  expect(count).toBe(2);
  context = { scope: 'a', source: conflict };
  await send();
  context = null;
  await send();
  expect([count, external]).toEqual([4, 5]);
  const ancestor = data('1', '1');
  context = { scope: 'a', source: reconcileVersions(ancestor, ancestor, remote) };
  await send();
  expect(count).toBe(5);
  const matching = {
    graph: g,
    draft: captureDraft(
      g,
      snapshot(plan, '1', [
        { key: 'f17', value: '1' },
        { key: 'n', value: 'a' },
      ]),
    ),
  };
  context = { scope: 'a', source: reconcileVersions(ancestor, matching, remote) };
  await send();
  expect([count, external]).toEqual([5, 7]);
});
test('transformed validator output is never trusted for automatic reuse', async () => {
  const g = await defineForm({ ...base, actions: { save: { ...spec, binding: 'custom' } } });
  let calls = 0;
  const check: Rule = () => {
    calls++;
    return [];
  };
  const route = createRouter(g, {
    ...common,
    validators: { custom: { '~standard': { version: 1, vendor: 'demo', validate: (value) => ({ value }) } } },
    rules: { check, external: () => [] },
    validationReuse: {
      cache: createRuleCache(),
      deterministic: { check: { version: 'v', mode: 'reuse' } },
      context: () => ({ scope: 'a', source: 'direct' }),
    },
  });
  for (const _ of [1, 2, 3]) expect((await route(post(g, 'f17=1'))).status).toBe(200);
  expect(calls).toBe(3);
});

test('clear fences pending success and the cache respects its capacity', async () => {
  const cache = createRuleCache(1);
  const graph = await build();
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const route = createRouter(graph, {
    ...common,
    rules: {
      check: async () => {
        started.resolve();
        await release.promise;
        return [];
      },
      external: () => [],
    },
    validationReuse: {
      cache,
      deterministic: { check: { version: '1', mode: 'reuse' } },
      context: () => ({ scope: 'one', source: 'direct' }),
    },
  });
  const pending = route(post(graph, 'f17=1'));
  await started.promise;
  cache.clear();
  release.resolve();
  expect((await pending).status).toBe(200);
  expect(cache.stats().size).toBe(0);
  for (const value of [1, 1, 2, 1]) expect((await route(post(graph, 'f17=' + value))).status).toBe(200);
  expect(cache.stats()).toMatchObject({ size: 1, hits: 0, comparisons: 1 });
});

test('a request already in validation cannot repopulate a cleared cache with subsequent rules', async () => {
  const cache = createRuleCache();
  const graph = await defineForm({
    ...base,
    actions: { save: { ...spec, rules: { first: ['f17'], second: ['f17'] } } },
  });
  let calls = 0;
  const route = createRouter(graph, {
    ...common,
    rules: {
      first: () => {
        cache.clear();
        return [];
      },
      second: () => {
        calls++;
        return [];
      },
    },
    validationReuse: {
      cache,
      deterministic: { first: { version: '1' }, second: { version: '1' } },
      context: () => ({ scope: 'one', source: 'direct' }),
    },
  });
  expect((await route(post(graph, 'f17=2'))).status).toBe(200);
  expect(calls).toBe(1);
  expect(cache.stats().size).toBe(0);
});

test('a late rule exception invalidates matching passes recorded during the check', async () => {
  const cache = createRuleCache();
  const graph = await build();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let calls = 0;
  let writes = 0;
  const route = createRouter(graph, {
    ...common,
    execute: () => {
      writes++;
      return {};
    },
    rules: {
      check: async () => {
        if (++calls === 1) {
          started.resolve();
          await finish.promise;
          throw new Error('rule failed');
        }
        return calls > 3 ? [issue] : [];
      },
      external: () => [],
    },
    validationReuse: {
      cache,
      deterministic: { check: { version: '1', mode: 'reuse' } },
      context: () => ({ scope: 'one', source: 'direct' }),
    },
  });
  const send = () => route(post(graph, 'f17=1'));
  const pending = send();
  await started.promise;
  try {
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    expect(cache.stats()).toMatchObject({ comparisons: 1, size: 1 });
  } finally {
    finish.resolve();
  }
  expect((await pending).status).toBe(500);
  expect(cache.stats()).toMatchObject({ size: 0, disabled: ['check'] });
  expect((await send()).status).toBe(422);
  expect(calls).toBe(4);
  expect(writes).toBe(2);
});
