import { test, expect } from 'bun:test';
import { compileRules, runScenario, defineForm, createRouter, MEDIA, decode, fieldName } from '../../src/v2/index.ts';
import { collectFormEntries, parseHtmlDocument } from '../../src/doctor/html.ts';
import { inspectHtml } from '../../src/v2/doctor.ts';
import { migrate } from '../../src/v2/cli.ts';
export const base = {
  format: 'typehtml-form/3',
  id: 'purchase',
  fields: { qty: { type: 'integer', required: true, minimum: 1 } },
  actions: { save: { path: '/save', output: 'opaque' } },
} as const;
export const hooks = {
  allowedOrigins: ['https://a.test'],
  authenticate: () => ({ id: 1 }),
  csrfToken: () => 'csrf',
  authorize: () => true,
  execute: () => ({}),
  success: () => ({ location: '/done' }),
};
export const post = (url: string, body: BodyInit) =>
  new Request('https://a.test' + url, { method: 'POST', headers: { origin: 'https://a.test', accept: MEDIA }, body });
test('graph snapshot, version selection before read, guards, structured 422 and HTML evidence', async () => {
  const graph = await defineForm(base);
  const plan = graph.plans.save!;
  expect(Object.isFrozen(plan.fields.qty)).toBe(true);
  let calls = 0;
  const handler = createRouter(graph, {
    ...hooks,
    execute: (ctx) => {
      calls++;
      expect(ctx.input).toEqual({ qty: 2 });
    },
  });
  const stale = post('/save', new URLSearchParams('qty=1'));
  expect((await handler(stale)).status).toBe(404);
  expect(stale.bodyUsed).toBe(false);
  for (const [query, status] of [
    ['qty=2', 403],
    ['_bc_csrf=csrf&x=1', 400],
    ['_bc_csrf=csrf&qty=0', 422],
    ['_bc_csrf=csrf&qty=2', 200],
  ] as const) {
    const res = await handler(post(plan.url, new URLSearchParams(query)));
    expect(res.status).toBe(status);
    if (status === 422)
      expect(await res.json()).toMatchObject({
        contractDigest: plan.digest,
        issues: [{ address: [{ field: 'qty' }] }],
      });
  }
  expect(calls).toBe(1);
  const html = '<form method="post" action="' + plan.url + '"><input name="_bc_csrf"><input name="qty"></form>';
  expect((await inspectHtml(graph, html)).problems).toEqual([]);
  expect((await inspectHtml(graph, html.replace('qty', 'extra'))).problems.length).toBeGreaterThan(0);
});
test('v1 migration preserves effective validators and keyed names', async () => {
  const graph = await migrate({
    format: 'typehtml-form/2',
    formId: 'items',
    primaryActionId: 'save',
    fields: { name: { type: 'string' } },
    collections: {
      items: {
        maxItems: 2,
        rowKey: 'id',
        fields: { id: { type: 'string', required: true, minLength: 1, maxLength: 10 } },
      },
    },
    actions: { save: { path: '/save', label: 'Save', output: 'opaque' } },
  });
  const key = fieldName([{ field: 'items' }, { row: 'A' }, { field: 'id' }]);
  expect(decode(graph.plans.save!, [{ key, value: 'A' }]).value.items).toEqual([{ id: 'A' }]);
  expect(() => decode(graph.plans.save!, [{ key, value: 'B' }])).toThrow();
});
import { InMemoryIdempotencyStore } from '../../src/v2/index.ts';
test('one operation survives retries and blocks a changed contract', async () => {
  const receipts = { store: new InMemoryIdempotencyStore(), principalScope: () => 'user' };
  let calls = 0;
  for (const minimum of [1, 1, 2]) {
    const graph = await defineForm({
      ...base,
      fields: { qty: { type: 'integer', minimum } },
      actions: { save: { ...base.actions.save, requestKey: true } },
    });
    const handler = createRouter(graph, { ...hooks, receipts, execute: () => ++calls });
    const response = await handler(
      post(graph.plans.save!.url, new URLSearchParams('_bc_csrf=csrf&_bc_request=abcdefghijklmnop&qty=3')),
    );
    expect(response.status).toBe(minimum === 1 ? 200 : 409);
  }
  expect(calls).toBe(1);
});
test('separate input sets and server step gates', async () => {
  const graph = await defineForm({
    ...base,
    fields: { ...base.fields, title: { type: 'string' } },
    actions: {
      draft: { path: '/p', output: 'opaque', input: ['title'] },
      send: { path: '/p', output: 'opaque', input: ['qty'], from: ['draft'] },
    },
  });
  let stage: string | null = null;
  const handle = createRouter(graph, { ...hooks, previous: () => stage });
  const send = (id: string, query: string) =>
    handle(post(graph.plans[id]!.url, new URLSearchParams('_bc_csrf=csrf&' + query)));
  expect((await send('draft', 'qty=1')).status).toBe(400);
  expect((await send('draft', 'title=x')).status).toBe(200);
  expect((await send('send', 'qty=2')).status).toBe(409);
  stage = 'draft';
  expect((await send('send', 'qty=2')).status).toBe(200);
});
import { rowProps } from '../../src/v2/index.ts';
const id = { type: 'string', required: true } as const;
const nested = {
  orders: {
    type: 'collection',
    key: 'id',
    maxItems: 100000,
    fields: { id, lines: { type: 'collection', key: 'id', maxItems: 100000, fields: { id, ...base.fields } } },
  },
} as const;
test('rules can report nested collection and row issues without accepting unknown paths', async () => {
  const graph = await defineForm({
    ...base,
    fields: nested,
    actions: { save: { ...base.actions.save, rules: { check: ['orders'] } } },
  });
  const plan = graph.plans.save!;
  const order = rowProps(plan.fields, [], 'orders', 'B');
  const line = rowProps(order.fields, order.address, 'lines', 'C');
  const issues = [
    { code: 'LINES', address: [...order.address, { field: 'lines' }] },
    { code: 'LINE', address: line.address },
  ];
  const result = await runScenario(graph, {
    action: 'save',
    entries: [
      { key: order.identity.name, value: 'B' },
      { key: line.identity.name, value: 'C' },
      { key: line.name('qty'), value: '2' },
    ],
    expect: { status: 422, issues, executions: 0 },
  }, { rules: { check: () => issues } });
  expect(result.status).toBe('passed');
  for (const address of [[...line.address, { field: 'missing' }], [{ field: 'orders' }, { field: 'lines' }]]) {
    const evaluate = compileRules(plan, { check: () => [{ code: 'BAD', address }] });
    await expect(evaluate({}, new AbortController().signal)).rejects.toThrow('unknown rule address');
  }
});

test('nested keys are local to each parent and issues retain full paths', async () => {
  const graph = await defineForm({ ...base, fields: nested });
  const plan = graph.plans.save!;
  const entries = ['B', 'A'].flatMap((order) => {
    const p = rowProps(plan.fields, [], 'orders', order);
    const c = rowProps(p.fields, p.address, 'lines', 'x');
    return [
      { key: p.identity.name, value: order },
      { key: c.identity.name, value: 'x' },
      { key: c.name('qty'), value: order === 'B' ? '2' : '0' },
    ];
  });
  const result = decode(plan, entries);
  expect(result.issues).toHaveLength(1);
  expect(fieldName(result.issues[0]!.address)).toBe(entries[5]!.key);
  expect(result.value.orders).toMatchObject([{ id: 'B', lines: [{ id: 'x', qty: 2 }] }, { id: 'A' }]);
  expect(() => decode(plan, entries.slice(1))).toThrow('ROW_KEY_MISMATCH');
});
import { createTemporaryUploadStore } from '../../src/form/upload-storage.ts';
test('row files stream under a per-row budget and expire after dispatch', async () => {
  const graph = await defineForm({
    ...base,
    fields: {
      items: {
        type: 'collection',
        key: 'id',
        maxItems: 5,
        rowBytes: 3,
        fields: { id, file: { type: 'file', required: true } },
      },
    },
    actions: { save: { ...base.actions.save, multipart: {} } },
  });
  const plan = graph.plans.save!;
  let calls = 0;
  const handle = createRouter(graph, {
    ...hooks,
    uploadStore: createTemporaryUploadStore(),
    execute: (ctx) => {
      expect(ctx.input).toMatchObject({ items: [{ id: 'X', file: { name: 'a.txt', size: 3 } }] });
      calls++;
    },
  });
  const row = rowProps(plan.fields, [], 'items', 'X');
  for (const data of ['abc', 'abcd']) {
    const body = new FormData();
    body.set('_bc_csrf', 'csrf');
    body.set(row.identity.name, 'X');
    body.set(row.name('file'), new File([data], 'a.txt'));
    expect((await handle(post(plan.url, body))).status).toBe(data.length === 3 ? 200 : 413);
  }
  expect(calls).toBe(1);
});
import { applyPatch, mergeEdits } from '../../src/v2/index.ts';
test('patch operations keep nested identity, reject stale submissions and preserve new local edits', async () => {
  const graph = await defineForm({ ...base, fields: nested, actions: { save: { ...base.actions.save, patch: true } } });
  const plan = graph.plans.save!;
  const a = rowProps(plan.fields, [], 'orders', 'a');
  const state = { revision: '1', entries: [{ key: a.identity.name, value: 'a' }] };
  const result = applyPatch(plan, state, '1', [
    { op: 'insert', name: 'orders', row: 'b', values: {} },
    { op: 'move', name: 'orders', row: 'b', before: 'a' },
  ]);
  expect(result.map((e) => e.value)).toEqual(['b', 'a']);
  expect(applyPatch(plan, { ...state, entries: result }, '1', [{ op: 'remove', name: 'orders', row: 'b' }])).toEqual(
    state.entries,
  );
  const snap = (value: string) => ({ revision: 'r', entries: [{ key: 'qty', value }] });
  expect(mergeEdits(snap('1'), snap('2'), snap('3'))).toMatchObject({ entries: snap('2').entries, conflicts: ['qty'] });
  const simple = await defineForm({ ...base, actions: { save: { ...base.actions.save, patch: true } } });
  const handler = createRouter(simple, {
    ...hooks,
    snapshot: () => snap('1'),
    execute: (ctx) => {
      expect(ctx.input).toEqual({ qty: 4 });
    },
  });
  for (const revision of ['s', 'r']) {
    const body = new URLSearchParams({
      _bc_csrf: 'csrf',
      _bc_revision: revision,
      _bc_patch: JSON.stringify([{ op: 'set', name: 'qty', values: ['4'] }]),
    });
    expect((await handler(post(simple.plans.save!.url, body))).status).toBe(revision === 's' ? 409 : 200);
  }
});
test('only trusted validated snapshots skip unrelated rules; opaque rules always run', async () => {
  const graph = await defineForm({
    ...base,
    fields: { ...base.fields, note: { type: 'string' } },
    actions: { save: { ...base.actions.save, patch: true, rules: { count: ['qty'], notes: ['note'], opaque: [] } } },
  });
  const calls: string[] = [];
  const rules = Object.fromEntries(
    ['count', 'notes', 'opaque'].map((k) => [
      k,
      () => {
        calls.push(k);
        return [];
      },
    ]),
  );
  for (const validatedDigest of ['old', graph.plans.save!.digest]) {
    const handler = createRouter(graph, {
      ...hooks,
      rules,
      snapshot: () => ({ revision: '1', validatedDigest, entries: [{ key: 'qty', value: '2' }] }),
    });
    const res = await handler(
      post(
        graph.plans.save!.url,
        new URLSearchParams({ _bc_csrf: 'csrf', _bc_revision: '1', _bc_patch: '[{"op":"unset","name":"note"}]' }),
      ),
    );
    expect(res.status).toBe(200);
  }
  expect(calls).toEqual(['count', 'notes', 'opaque', 'notes', 'opaque']);
});
test('cross-contract results require approval, convert without re-executing, and authorize again', async () => {
  const store = new InMemoryIdempotencyStore();
  let calls = 0,
    auth = 0;
  const one = await defineForm({ ...base, actions: { save: { ...base.actions.save, requestKey: true } } });
  const two = await defineForm({ ...base, actions: { save: { ...base.actions.save, path: '/v2', requestKey: true } } });
  for (const graph of [one, two]) {
    const handler = createRouter(graph, {
      ...hooks,
      authorize: () => {
        auth++;
        return true;
      },
      execute: () => ++calls,
      receipts: { store, principalScope: () => 'p', compatibility: { [one.plans.save!.digest]: (_value) => 42 } },
      success: (out) => ({ location: '/ok/' + out }),
    });
    const res = await handler(
      post(graph.plans.save!.url, new URLSearchParams('_bc_csrf=csrf&_bc_request=abcdefghijklmnop&qty=3')),
    );
    expect(await res.json()).toMatchObject({ location: graph === one ? '/ok/1' : '/ok/42' });
  }
  expect([calls, auth]).toEqual([1, 2]);
});
test('distinct ordered patches producing the same final state cannot share a receipt', async () => {
  const graph = await defineForm({
    ...base,
    actions: { save: { ...base.actions.save, requestKey: true, patch: true } },
  });
  const handle = createRouter(graph, {
    ...hooks,
    receipts: { store: new InMemoryIdempotencyStore(), principalScope: () => 'p' },
    snapshot: () => ({ entries: [], revision: 'a' }),
  });
  const op = { op: 'set', name: 'qty', values: ['2'] };
  for (const changes of [[op], [op, op]]) {
    const body = new URLSearchParams({
      _bc_csrf: 'csrf',
      _bc_request: 'abcdefghijklmnop',
      _bc_revision: 'a',
      _bc_patch: JSON.stringify(changes),
    });
    expect((await handle(post(graph.plans.save!.url, body))).status).toBe(changes.length === 1 ? 200 : 409);
  }
});
import { impact } from '../../src/v2/index.ts';
test('impact separates input compatibility from versioned route changes', async () => {
  const before = await defineForm(base);
  const after = await defineForm({
    ...base,
    fields: { ...base.fields, note: { type: 'string' }, code: { type: 'string', required: true } },
  });
  const report = impact(before, after, [{ kind: 'template', id: 'form', action: 'save', nodes: ['code'] }]);
  expect(report.routes).toEqual(['save']);
  expect(report.changes.find((c) => c.node === 'note')).toMatchObject({ risk: 'compatible', affected: [] });
  expect(report.changes.find((c) => c.node === 'code')).toMatchObject({ risk: 'breaking', affected: ['form'] });
});
import { createCompiler, verify } from '../../src/v2/index.ts';
test('workspace shares immutable fields and invalidates only affected declared checks', async () => {
  const compile = createCompiler();
  const graph = await compile(base);
  expect((await compile({ ...base, id: 'other' })).plans.save!.fields).toBe(graph.plans.save!.fields);
  const after = await compile({ ...base, fields: { ...base.fields, note: { type: 'string' } } });
  const checks = [
    { id: 'qty', action: 'save', nodes: ['qty'], source: 'qty check', kind: 'evidence', local: true },
    { id: 'all', action: 'save', source: 'html', kind: 'template' },
  ] as const;
  const first = await verify(graph, checks, 'node', async () => true);
  const second = await verify(after, checks, 'node', async () => true, first.checkpoint);
  expect(second.reused).toEqual(['qty']);
  expect(second.executed).toEqual(['all']);
  expect((await verify(after, checks, 'bun', async () => false, second.checkpoint)).failed).toEqual(['qty', 'all']);
});
import { release } from '../../src/v2/index.ts';
test('release gates require observed submissions and retain directional rollout/rollback decisions', async () => {
  const old = await defineForm(base);
  const next = await defineForm({ ...base, fields: { ...base.fields, x: { type: 'integer' } } });
  const checks = [old, next].map(
    (g) =>
      ({
        client: g.digest,
        server: g.digest,
        action: 'save',
        digest: g.plans.save!.digest,
        status: 'pass',
        source: 'ci',
      }) as const,
  );
  expect(release(old, next).decision).toBe('insufficient-evidence');
  expect(release(old, next, checks)).toMatchObject({ decision: 'staged-rollout-required', rollback: 'block' });
  expect(release(old, old, checks).decision).toBe('ready');
  expect(release(old, old, [...checks, { ...checks[0]!, status: 'fail' }]).decision).toBe('block');
});
import { v2 as browser } from '../../src/browser.ts';
test('browser rejects an unrelated response and translates stable issue addresses', async () => {
  const graph = await defineForm(base);
  const handler = createRouter(graph, hooks);
  const target = browser.browserTarget(graph, 'save');
  const send = (request: Request) => {
    request.headers.set('origin', 'https://a.test');
    return handler(request);
  };
  const result = await browser.submit(target, new URLSearchParams('_bc_csrf=csrf&qty=0'), {
    origin: 'https://a.test',
    send,
  });
  expect(result.status === 'invalid' && browser.controlName(result.issues[0]!.address)).toBe('qty');
  await expect(
    browser.submit({ ...target, digest: 'other' }, new URLSearchParams('_bc_csrf=csrf&qty=1'), {
      origin: 'https://a.test',
      send,
    }),
  ).rejects.toThrow('stale');
});
import { inspectWorkspace, type Workspace } from '../../src/v2/workspace.ts';
test('Doctor flags multiple file selection only for single-file contracts', async () => {
  for (const multiple of [false, true]) {
    const graph = await defineForm({
      ...base,
      fields: { doc: { type: 'file', multiple } },
      actions: { save: { ...base.actions.save, multipart: {} } },
    });
    for (const attr of ['', 'multiple']) {
      const html = '<form method=post enctype=multipart/form-data action="' + graph.plans.save!.url +
        '"><input name=_bc_csrf><input type=FILE name=doc ' + attr + '></form>';
      const report = await inspectHtml(graph, html);
      expect(report.problems).toEqual([]);
      expect(report.findings.map((item) => item.code)).toEqual(attr && !multiple ? ['FILE_MULTIPLE:doc'] : []);
    }
  }
});

test('direction entries use their own contract field and respect disabled controls', async () => {
  const definition = { ...base, fields: { ...base.fields, memo: { type: 'string' as const } } };
  const graph = await defineForm(definition);
  const form = (url: string, control: string) =>
    '<form method=post action="' + url + '"><input name=_bc_csrf><input name=qty>' + control + '</form>';
  const textarea = '<textarea name=memo dirname=dir>Hi</textarea>';
  for (const control of [textarea, '<input name=memo dirname=dir>']) {
    const html = form(graph.plans.save!.url, control);
    expect((await inspectHtml(graph, html)).problems).toEqual(['CONTROL:dir']);
    const report = await inspectWorkspace({
      format: 'typehtml-verify/6',
      projects: [{ id: 'p', definition, checks: [{ id: 't', kind: 'template', html, action: 'save' }] }],
    }, 'dev');
    expect(report.passed).toBe(false);
  }
  const skipped = form(graph.plans.save!.url, '<textarea disabled name=memo dirname=dir></textarea>');
  expect((await inspectHtml(graph, skipped)).problems).toEqual([]);
  const declared = await defineForm({
    ...definition, fields: { ...definition.fields, dir: { type: 'string', required: true } },
  });
  expect((await inspectHtml(declared, form(declared.plans.save!.url, textarea))).problems).toEqual([]);
});

test('image submitters supply coordinates only for the active submitter', async () => {
  const graph = await defineForm({ ...base, fields: { ...base.fields, memo: { type: 'string' } } });
  const inspect = (attrs: string) => inspectHtml(graph,
    '<form method=post action="' + graph.plans.save!.url + '"><input name=_bc_csrf><input name=qty>' +
    '<input type=image ' + attrs + '><button>save</button></form>');
  expect((await inspect('name=memo')).problems).toEqual(['CONTROL:memo.x', 'CONTROL:memo.y']);
  expect((await inspect('')).problems).toEqual(['CONTROL:x', 'CONTROL:y']);
  expect((await inspect('name=memo disabled')).problems).toEqual([]);
  const coords = await defineForm({ ...base, fields: { x: { type: 'integer' }, y: { type: 'integer' } } });
  const html = '<form method=post action="' + coords.plans.save!.url + '"><input name=_bc_csrf><input type=image></form>';
  expect((await inspectHtml(coords, html)).problems).toEqual([]);
});

test('reset and ordinary buttons neither satisfy required fields nor supply unknown inputs', async () => {
  const graph = await defineForm(base);
  const form = (controls: string) =>
    '<form method="post" action="' + graph.plans.save!.url + '"><input name="_bc_csrf">' + controls + '</form>';
  const workspace = (html: string): Workspace => ({
    format: 'typehtml-verify/6',
    projects: [{ id: 'p', definition: base, checks: [{ id: 't', action: 'save', kind: 'template', html }] }],
  });
  for (const type of ['button', 'reset']) {
    for (const tag of ['input', 'button']) {
      const control = '<' + tag + ' type="' + type + '" name="qty">' + (tag === 'button' ? '</button>' : '');
      const html = form(control);
      expect((await inspectHtml(graph, html)).problems).toContain('MISSING:qty');
      expect((await inspectWorkspace(workspace(html), 'test')).passed).toBe(false);
      const valid = form('<input name="qty">' + control.replace('qty', 'unused'));
      expect((await inspectWorkspace(workspace(valid), 'test')).passed).toBe(true);
    }
  }
});
test('verify/6 reuses offline node evidence independently of changed scenario expectations', async () => {
  const config = {
    format: 'typehtml-verify/6',
    projects: [
      {
        id: 'a',
        definition: base,
        checks: [
          { kind: 'evidence', id: 'qty', node: 'qty', action: 'save', expected: base.fields.qty },
          { kind: 'scenario', id: 'invalid', action: 'save', entries: [], issues: ['REQUIRED'] },
        ],
      },
    ],
  } satisfies import('../../src/v2/workspace.ts').Workspace;
  const first = await inspectWorkspace(config, 'test');
  expect(first.passed).toBe(true);
  config.projects[0]!.checks[1]!.issues = [];
  const second = await inspectWorkspace(config, 'test', first.checkpoints);
  expect(second.projects[0]).toMatchObject({ reused: ['qty'], failed: ['invalid'] });
});
import { actionInput, issueAddress, resolveField } from '../../src/v2/index.ts';
test('scalar aliases are rejected and external validation paths map back to nested keys', async () => {
  expect(resolveField(base.fields, 'qty{QQ}')).toBeUndefined();
  const address = issueAddress(nested, { orders: [{ id: 'B', lines: [{ id: 'C' }] }] }, [
    'orders',
    0,
    'lines',
    { key: 0 },
    'qty',
  ]);
  expect(address).toEqual([{ field: 'orders' }, { row: 'B' }, { field: 'lines' }, { row: 'C' }, { field: 'qty' }]);
  const graph = await defineForm(base);
  const handler = createRouter(graph, {
    ...hooks,
    execute: (ctx) => {
      const quantity: number = actionInput(graph, 'save', ctx).qty;
      expect(quantity).toBe(3);
    },
  });
  expect((await handler(post(graph.plans.save!.url, new URLSearchParams('_bc_csrf=csrf&qty=3')))).status).toBe(200);
});
test('Standard Schema string indices locate the submitted nested row without coercing other keys', () => {
  const input = { orders: [{ id: 'B' }, { id: 'A', lines: [{ id: 'C' }] }] };
  expect(issueAddress(nested, input, ['orders', '1', 'lines', { key: '0' }, 'qty'])).toEqual([
    { field: 'orders' }, { row: 'A' }, { field: 'lines' }, { row: 'C' }, { field: 'qty' },
  ]);
  for (const key of ['', '01', ' 1', '+1', '1.0', '1e0', '-1', '2'])
    expect(issueAddress(nested, input, ['orders', key])).toEqual([]);
});
test('removing an interleaved leading field on the server preserves the chosen row order', async () => {
  const graph = await defineForm({
    ...base,
    fields: {
      note: { type: 'string' },
      items: { type: 'collection', key: 'id', maxItems: 3, fields: { id, qty: { type: 'integer' } } },
    },
  });
  const a = { key: 'items{QQ}.id', value: 'A' };
  const b = { key: 'items{Qg}.id', value: 'B' };
  const qty = { key: 'items{QQ}.qty', value: '2' };
  const local = { revision: '1', entries: [qty, b, a, { key: 'note', value: 'edited' }] };
  for (const reordered of [false, true]) {
    const saved = { revision: '1', entries: reordered ? [b, qty, a] : [qty, b, a] };
    const remote = { revision: '2', entries: reordered ? [b, a] : [a, b] };
    const result = mergeEdits(saved, local, remote);
    expect(result.conflicts).toEqual([]);
    expect(decode(graph.plans.save!, result.entries)).toEqual({
      issues: [],
      value: { items: [{ id: 'A' }, { id: 'B' }], note: 'edited' },
    });
  }
});

test('independent local edits preserve server insertion order in each nested collection', async () => {
  const graph = await defineForm({ ...base, fields: { ...nested, note: { type: 'string' } } });
  const plan = graph.plans.save!;
  function order(id: string, ids: string) {
    const parent = rowProps(plan.fields, [], 'orders', id);
    return [
      { key: parent.identity.name, value: id },
      ...[...ids].flatMap((line) => {
        const child = rowProps(parent.fields, parent.address, 'lines', line);
        return [{ key: child.identity.name, value: line }, { key: child.name('qty'), value: '2' }];
      }),
    ];
  }
  const original = { revision: '1', entries: [...order('A', 'ab'), ...order('B', 'ab')] };
  const remote = { revision: '2', entries: [...order('A', 'axb'), ...order('X', 'x'), ...order('B', 'ab')] };
  const note = { key: 'note', value: 'edited' };
  for (const ids of ['ab', 'ba']) {
    const local = { revision: '1', entries: [...order('A', 'ab'), ...order('B', ids), note] };
    const result = mergeEdits(original, local, remote);
    expect(result.conflicts).toEqual([]);
    expect(result.revision).toBe('2');
    const expected = [...order('A', 'axb'), ...order('X', 'x'), ...order('B', ids), note];
    expect(decode(plan, result.entries)).toEqual(decode(plan, expected));
  }
});

test('concurrent inserts under the same new row key keep one complete local row for review', async () => {
  const plan = (await defineForm({
    ...base,
    fields: {
      orders: {
        type: 'collection', key: 'id', maxItems: 1,
        fields: { id, lines: { type: 'collection', key: 'id', maxItems: 1, fields: { id } } },
      },
    },
  })).plans.save!;
  const order = rowProps(plan.fields, [], 'orders', 'A');
  const state = (value: string, revision: string) => ({
    revision,
    entries: [
      { key: order.identity.name, value: 'A' },
      { key: rowProps(order.fields, order.address, 'lines', value).identity.name, value },
    ],
  });
  const saved = { revision: '1', entries: [] };
  const local = state('X', '1');
  const result = mergeEdits(saved, local, state('Y', '2'));
  expect(result).toEqual({ revision: '2', entries: local.entries, conflicts: ['orders{QQ}'] });
  expect(decode(plan, result.entries).issues).toEqual([]);
  expect(mergeEdits(saved, local, state('X', '2'))).toEqual({ ...state('X', '2'), conflicts: [] });
});

test('a nested reorder conflicts with deleting its parent on either side', async () => {
  const plan = (await defineForm({ ...base, fields: nested })).plans.save!;
  const order = rowProps(plan.fields, [], 'orders', 'A');
  const state = (ids: string, revision = '1') => ({
    revision,
    entries: ids ? [
      { key: order.identity.name, value: 'A' },
      ...[...ids].flatMap((value) => {
        const line = rowProps(order.fields, order.address, 'lines', value);
        return [{ key: line.identity.name, value }, { key: line.name('qty'), value: '1' }];
      }),
    ] : [],
  });
  const saved = state('XY');
  for (const [left, right] of [['YX', ''], ['', 'YX']] as const) {
    const local = state(left);
    const result = mergeEdits(saved, local, state(right, '2'));
    expect(result.conflicts).toContain('orders{QQ}');
    expect(result.entries).toEqual(local.entries);
  }
  expect(mergeEdits(saved, saved, state('', '2'))).toEqual({ revision: '2', entries: [], conflicts: [] });
  expect(mergeEdits(saved, state(''), state('XY', '2')).conflicts).toEqual([]);
});

test('deleting a row locally cannot leave newly added server fields without their key', async () => {
  const graph = await defineForm({
    ...base,
    fields: { items: { type: 'collection', key: 'id', maxItems: 3, fields: { id, note: { type: 'string' } } } },
  });
  const original = { key: 'items{QQ}.id', value: 'A' };
  const other = { key: 'items{Qg}.id', value: 'B' };
  const saved = { revision: '1', entries: [original] };
  const local = { revision: '1', entries: [] };
  const remote = { revision: '2', entries: [original, { key: 'items{QQ}.note', value: 'new' }, other] };
  const result = mergeEdits(saved, local, remote);
  expect(result.conflicts).toContain('items{QQ}');
  expect(result.entries).toEqual([other]);
  expect(decode(graph.plans.save!, result.entries).value.items).toEqual([{ id: 'B' }]);
  expect(mergeEdits(saved, local, saved).conflicts).toEqual([]);
  expect(mergeEdits(local, local, remote).entries).toEqual(remote.entries);
});

test('an edited row survives a server deletion as a conflict including its key', () => {
  const entries = [
    { key: 'items{QQ}.id', value: 'A' },
    { key: 'items{QQ}.name', value: 'x' },
  ];
  const edited = [entries[0]!, { ...entries[1]!, value: 'y' }];
  const result = mergeEdits(
    { revision: '1', entries },
    { revision: '1', entries: edited },
    { revision: '2', entries: [] },
  );
  expect(result.conflicts).toContain('items{QQ}');
  expect(result.entries).toEqual(edited);
});
test('migration keeps native submitter options and prevents scalar protocol aliases', async () => {
  const migrated = await migrate({
    format: 'typehtml-form/2',
    formId: 'f',
    primaryActionId: 'publish',
    fields: { name: { type: 'string' } },
    actions: {
      draft: { label: 'Draft', formNoValidate: true, path: '/p', output: 'opaque' },
      publish: { label: 'Save', path: '/p', output: 'opaque' },
    },
  });
  expect(migrated.plans.draft!.action.formNoValidate).toBe(true);
  expect(migrated.plans.publish!.action.label).toBe('Save');
  await expect(defineForm({ ...base, actions: { constructor: base.actions.save } })).rejects.toThrow();
});
import { extractDeclaration } from '../../src/v2/typescript-migration.ts';
test('TypeScript migration preserves constraints after every line comment terminator', async () => {
  for (const end of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    const source = "export const f=defineWireForm({id:'p',path:'/p',fields:{qty:{type:'integer',// units" +
      end + "minimum:1,\nrequired:true}}});";
    const plan = (await migrate(extractDeclaration(source))).plans.submit!;
    expect(plan.fields.qty).toEqual({ type: 'integer', minimum: 1, required: true });
    expect(decode(plan, [{ key: 'qty', value: '0' }]).issues.map((issue) => issue.code)).toEqual(['MINIMUM']);
    expect(decode(plan, [{ key: 'qty', value: '1' }]).issues).toEqual([]);
  }
});

test('static TypeScript conversion accepts literal data without evaluating module code', async () => {
  const graph = await migrate(
    extractDeclaration(
      "export const f=defineWireForm({id:'p',path:'/p',fields:{qty:{type:'integer',minimum:-1}}} as const);",
    ),
  );
  expect(graph.plans.submit!.fields.qty).toMatchObject({ minimum: -1 });
  expect(() => extractDeclaration('const f=defineWireForm({...other});')).toThrow('manual migration');
});
import { purchaseExample } from '../../examples/purchase-v2.ts';
test('release evidence can be generated by real handler checks with a replay in an isolated store', async () => {
  expect(await purchaseExample()).toMatchObject({
    writes: 1,
    sample: { receipts: 'verified' },
    report: { decision: 'ready' },
  });
});
import { projectV2 } from '../../src/v2/doctor.ts';
test('action projections include native targets and distinguish runtime bindings', async () => {
  const graph = await defineForm({ ...base, actions: { send: { ...base.actions.save, binding: 'custom.1' } } });
  expect(projectV2(graph).actions[0]).toMatchObject({
    digest: graph.plans.send!.digest, url: graph.plans.send!.url, runtime: 'not-statically-analyzed',
  });
});

test('template coverage requires controls for positive array and file minima', async () => {
  for (const file of [false, true]) {
    for (const min of [0, 1]) {
      const definition = {
        ...base,
        fields: {
          data: file
            ? { type: 'file' as const, minFiles: min }
            : { type: 'array' as const, items: { type: 'string' as const }, minItems: min },
        },
        actions: { save: { ...base.actions.save, ...(file && { multipart: {} }) } },
      };
      const graph = await defineForm(definition);
      const form = (control: string) =>
        '<form method=post action="' + graph.plans.save!.url + '"' + (file ? ' enctype=multipart/form-data' : '') +
        '><input name=_bc_csrf>' + control + '</form>';
      const html = form('');
      const check = { kind: 'template', action: 'save', id: 't', html } as const;
      const workspace = {
        format: 'typehtml-verify/6', projects: [{ id: 'app', definition, checks: [check] }],
      } as const;
      expect((await inspectHtml(graph, html)).problems).toEqual(min ? ['MISSING:data'] : []);
      expect((await inspectWorkspace(workspace, 'dev')).passed).toBe(min === 0);
      const present = form(file ? '<input type=file name=data required>' : '<input name=data>');
      expect((await inspectHtml(graph, present)).problems).toEqual([]);
      const result = await runScenario(graph, {
        action: 'save',
        expect: {
          status: min ? 422 : 200,
          issues: min ? [{ address: [{ field: 'data' }], code: file ? 'MIN_FILES' : 'MIN_ITEMS' }] : [],
        },
      });
      expect(result.status).toBe('passed');
    }
  }
});

test('Doctor rejects simultaneous duplicate text scalars but allows arrays and alternative controls', async () => {
  for (const multipart of [false, true]) {
    for (const mode of ['scalar', 'protocol', 'array']) {
      const definition = {
        ...base,
        fields: { data: mode === 'array'
          ? { type: 'array' as const, items: { type: 'string' as const } }
          : { type: 'string' as const } },
        actions: { save: { ...base.actions.save, ...(multipart && { multipart: {} }) } },
      };
      const graph = await defineForm(definition);
      const key = mode === 'protocol' ? '_bc_csrf' : 'data';
      const form = (controls: string) => '<form method=post action="' + graph.plans.save!.url + '"' +
        (multipart ? ' enctype=multipart/form-data' : '') + '><input name=_bc_csrf value=fixture>' + controls + '</form>';
      const html = form('<input name=data value=a><textarea name=' + key + '>b</textarea>');
      const repeated = mode === 'array';
      expect((await inspectHtml(graph, html)).problems).toEqual(repeated ? [] : ['DUPLICATE_KEY:' + key]);
      const report = await inspectWorkspace({
        format: 'typehtml-verify/6',
        projects: [{ id: 'app', definition, checks: [{ id: 't', action: 'save', kind: 'template', html }] }],
      }, 'dev');
      expect(report.passed).toBe(repeated);
      const result = await runScenario(graph, {
        action: 'save', entries: [{ key: 'data', value: 'a' }, { key, value: 'b' }],
        expect: { status: repeated ? 200 : 400, executions: repeated ? 1 : 0 },
      });
      expect(result.status).toBe('passed');
      for (const controls of [
        '<input name=data><input disabled name=data>',
        '<input type=radio name=data><input type=radio name=data>',
        '<button name=data>A</button><button name=data>B</button>',
      ]) expect((await inspectHtml(graph, form(controls))).problems).toEqual([]);
    }
  }
});

test('multipart protocol fields must be text entries, not uploads', async () => {
  const definition = {
    ...base,
    actions: { save: { ...base.actions.save, multipart: {} } },
  };
  const graph = await defineForm(definition);
  const form = (control: string) =>
    '<form method=post enctype=multipart/form-data action="' + graph.plans.save!.url +
    '"><input name=_bc_csrf value=fixture><input name=qty value=1>' + control + '</form>';
  const html = form('<input type=file name=_bc_revision>');
  expect((await inspectHtml(graph, html)).problems).toEqual(['CONTROL:_bc_revision']);
  const report = await inspectWorkspace({
    format: 'typehtml-verify/6',
    projects: [{ id: 'app', definition, checks: [{ id: 't', action: 'save', kind: 'template', html }] }],
  }, 'dev');
  expect(report.passed).toBe(false);
  const entries = [{ key: 'qty', value: '1' }];
  const rejected = await runScenario(graph, {
    action: 'save', entries, files: [{ field: '_bc_revision', name: 'rev.txt', text: '1' }],
    expect: { status: 400, executions: 0 },
  });
  expect(rejected.status).toBe('passed');
  const valid = form('<input type=hidden name=_bc_revision value=1>');
  expect((await inspectHtml(graph, valid)).problems).toEqual([]);
  const accepted = await runScenario(graph, {
    action: 'save', entries, revision: '1', expect: { status: 200, executions: 1 },
  });
  expect(accepted.status).toBe('passed');
});

test('Doctor counts a select toward required coverage only when it has an enabled option', async () => {
  const graph = await defineForm(base);
  for (const [options, supplied] of [
    ['', false],
    ['<option disabled selected>1</option>', false],
    ['<optgroup disabled><option>2</option></optgroup>', false],
    ['<option disabled>1</option><option>3</option>', true],
  ] as const) {
    const html = '<form method=post action="' + graph.plans.save!.url + '"><input name=_bc_csrf value=fixture>' +
      '<select name=qty>' + options + '</select></form>';
    const form = parseHtmlDocument(html, 'https://fixture.invalid/').forms[0]!;
    const entries = collectFormEntries(form, null).entries
      .filter((entry) => entry.name === 'qty')
      .map(({ name, value }) => ({ key: name, value }));
    expect(entries).toEqual(supplied ? [{ key: 'qty', value: '3' }] : []);
    expect((await inspectHtml(graph, html)).problems).toEqual(supplied ? [] : ['MISSING:qty']);
    const report = await inspectWorkspace({
      format: 'typehtml-verify/6',
      projects: [{ id: 'app', definition: base, checks: [{ id: 't', action: 'save', kind: 'template', html }] }],
    }, 'dev');
    expect(report.passed).toBe(supplied);
    const result = await runScenario(graph, {
      action: 'save', entries,
      expect: {
        status: supplied ? 200 : 422,
        issues: supplied ? [] : [{ address: [{ field: 'qty' }], code: 'REQUIRED' }],
      },
    });
    expect(result.status).toBe('passed');
  }
});

test('a single-select dropdown contributes an unconditional entry to scalar duplicate checks', async () => {
  for (const multipart of [false, true]) {
    for (const array of [false, true]) {
      const definition = {
        ...base,
        fields: { data: array
          ? { type: 'array' as const, items: { type: 'string' as const } }
          : { type: 'string' as const } },
        actions: { save: { ...base.actions.save, ...(multipart && { multipart: {} }) } },
      };
      const graph = await defineForm(definition);
      const form = (attrs: string, extra = '') =>
        '<form method=post action="' + graph.plans.save!.url + '"' + (multipart ? ' enctype=multipart/form-data' : '') +
        '><input name=_bc_csrf value=fixture><input name=data value=a><select name=data ' + attrs + '>' +
        extra + '<option>b</option></select></form>';
      const html = form('');
      const native = parseHtmlDocument(html, 'https://fixture.invalid/').forms[0]!;
      const entries = collectFormEntries(native, null).entries
        .filter((entry) => entry.name === 'data')
        .map(({ name, value }) => ({ key: name, value }));
      expect(entries.map((entry) => entry.value)).toEqual(['a', 'b']);
      const result = await runScenario(graph, {
        action: 'save', entries, expect: { status: array ? 200 : 400, executions: array ? 1 : 0 },
      });
      expect(result.status).toBe('passed');
      const report = await inspectWorkspace({
        format: 'typehtml-verify/6',
        projects: [{ id: 'app', definition, checks: [{ id: 't', action: 'save', kind: 'template', html }] }],
      }, 'dev');
      expect(report.passed).toBe(array);
      expect((await inspectHtml(graph, form('size=1'))).problems).toEqual(array ? [] : ['DUPLICATE_KEY:data']);
      for (const conditional of [form('multiple'), form('size=2'), form('', '<option disabled selected>a</option>')])
        expect((await inspectHtml(graph, conditional)).problems).toEqual([]);
    }
  }
});
