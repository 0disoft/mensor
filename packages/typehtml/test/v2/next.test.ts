import { test, expect } from 'bun:test';
import { starter } from '../../src/v2/starter.ts';
import { defineForm } from '../../src/v2/index.ts';
const base = {
  format: 'typehtml-form/3',
  id: 'purchase',
  fields: { qty: { type: 'integer', required: true, minimum: 1 } },
  actions: { save: { path: '/save', output: 'opaque' } },
} as const;
test('v2 starter has a portable source of truth and optional request fixtures', async () => {
  for (const runtime of ['bun', 'node'] as const) {
    const files = starter(runtime, true, true);
    expect(JSON.parse(files['package.json']).scripts.dev).toBe(runtime + ' server.mjs');
    expect((await defineForm(JSON.parse(files['form.json']))).plans.send).toBeDefined();
    expect(files['app.mjs']).not.toContain('typehtml/v1');
    expect(starter(runtime, false, false)).not.toHaveProperty('submit.mjs');
  }
});

import { applyPatch, mergeEdits } from '../../src/v2/index.ts';
test('interleaved repeats survive edits and row deletion conflicts preserve identity', async () => {
  const g = await defineForm({
    ...base,
    fields: { ...base.fields, notes: { type: 'array', items: { type: 'string' } } },
  });
  const entries = [
    { key: 'notes', value: 'a' },
    { key: 'qty', value: '2' },
    { key: 'notes', value: 'b' },
  ];
  expect(
    applyPatch(g.plans.save!, { revision: '1', entries }, '1', [{ op: 'set', name: 'notes', values: ['c', 'c'] }]).map(
      (e) => e.value,
    ),
  ).toEqual(['c', 'c', '2']);
  const a = {
    revision: '1',
    entries: [
      { key: 'items{QQ}.id', value: 'A' },
      { key: 'items{QQ}.qty', value: '1' },
    ],
  };
  const b = { ...a, entries: [a.entries[0]!, { key: 'items{QQ}.qty', value: '2' }] };
  expect(mergeEdits(a, b, { revision: '2', entries: [] }).entries).toEqual(b.entries);
});

import { defineActions } from '../../src/v2/index.ts';
const origin = 'https://demo.test';
const guards = { allowedOrigins: [origin], authenticate: () => ({ id: 'me' }), csrfToken: () => 'token' };
const post = (url: string, body: BodyInit) => new Request(origin + url, { method: 'POST', headers: { origin }, body });
test('action handlers infer projected inputs and typed outputs', async () => {
  const graph = await defineForm({
    ...base,
    actions: {
      save: {
        path: '/save',
        output: {
          type: 'object',
          additionalProperties: false,
          properties: { total: { type: 'integer' } },
          required: ['total'],
        },
      },
    },
  });
  const handler = defineActions(graph, guards, {
    save: {
      authorize: (ctx) => ctx.principal.id === 'me',
      execute: ({ input }) => ({ total: input.qty * 2 }),
      success: (out) => ({ location: '/ok/' + out.total.toFixed() }),
    },
  });
  const response = await handler(post(graph.plans.save!.url, new URLSearchParams('_bc_csrf=token&qty=3')));
  expect(response.headers.get('Location')).toBe('/ok/6');
});

import { decode, feedback } from '../../src/v2/index.ts';
test('minimum row feedback follows the count of distinct rows in the addressed collection', async () => {
  const graph = await defineForm({
    ...base,
    fields: {
      items: {
        type: 'collection', key: 'id', minItems: 2, maxItems: 3,
        fields: { id: { type: 'string', required: true }, note: { type: 'string' } },
      },
    },
  });
  const submitted = new FormData();
  submitted.set('items{QQ}.id', 'A');
  const current = new FormData();
  current.set('items{QQ}.id', 'A');
  current.set('items{QQ}.note', 'edited');
  const issues = decode(graph.plans.save!, [{ key: 'items{QQ}.id', value: 'A' }]).issues;
  expect(issues).toEqual([{ code: 'MIN_ROWS', address: [{ field: 'items' }] }]);
  expect(feedback(submitted, current, issues)).toEqual(issues);
  current.set('items{Qg}.id', 'B');
  expect(feedback(submitted, current, issues)).toEqual([]);

  const nested = { code: 'MIN_ROWS', address: [{ field: 'items' }, { row: 'A' }, { field: 'parts' }] };
  current.set('items{Qg}.parts{WA}.id', 'X');
  expect(feedback(submitted, current, [nested])).toEqual([nested]);
  current.set('items{QQ}.parts{WA}.id', 'X');
  expect(feedback(submitted, current, [nested])).toEqual([]);
});
test('feedback drops missing-field errors only for the removed nested row', async () => {
  const graph = await defineForm({
    ...base,
    fields: {
      orders: {
        type: 'collection', key: 'id', maxItems: 2,
        fields: {
          id: { type: 'string', required: true },
          items: {
            type: 'collection', key: 'id', maxItems: 2,
            fields: { id: { type: 'string', required: true }, agree: { type: 'boolean', required: true } },
          },
        },
      },
    },
  });
  const submitted = new FormData();
  const current = new FormData();
  const entries = [
    { key: 'orders{QQ}.id', value: 'A' },
    { key: 'orders{QQ}.items{WA}.id', value: 'X' },
    { key: 'orders{Qg}.id', value: 'B' },
    { key: 'orders{Qg}.items{WA}.id', value: 'X' },
  ];
  for (const { key, value } of entries) submitted.append(key, value);
  for (const { key, value } of entries.slice().reverse()) current.append(key, value);
  const { issues } = decode(graph.plans.save!, entries);
  expect(issues.map((issue) => issue.code)).toEqual(['REQUIRED', 'REQUIRED']);
  expect(feedback(submitted, current, issues)).toEqual(issues);
  current.delete('orders{QQ}.items{WA}.id');
  const global = { address: [], code: 'FORM' };
  expect(feedback(submitted, current, [...issues, global])).toEqual([issues[1]!, global]);
});

test('feedback treats only unnamed zero-byte files as interchangeable placeholders', () => {
  const files = (name: string, text = '') => {
    const data = new FormData();
    data.set('doc', new File([text], name));
    return data;
  };
  const issues = [{ code: 'REQUIRED', address: [{ field: 'doc' }] }];
  expect(feedback(files(''), files(''), issues)).toEqual(issues);
  expect(feedback(files(''), files('selected.txt'), issues)).toEqual([]);
  expect(feedback(files('same.txt'), files('same.txt'), issues)).toEqual([]);
  expect(feedback(files(''), files('', 'content'), issues)).toEqual([]);
});

test('feedback keeps repeated choices in order and protects newer edits', () => {
  const a = new FormData(),
    b = new FormData();
  for (const v of ['a', 'b']) a.append('tags', v);
  for (const v of ['b', 'a']) b.append('tags', v);
  const issues = [
    { code: 'x', address: [{ field: 'tags' }] },
    { code: 'form', address: [] },
  ];
  expect(feedback(a, b, issues)).toEqual([issues[1]!]);
  expect(feedback(a, a, issues)).toEqual(issues);
});

import { inspectHtml, projectV2 } from '../../src/v2/doctor.ts';
import { editorGraph } from '../../src/v2/editor.ts';
test('v2 projection shares constraint analysis and nested row-key diagnostics', async () => {
  const graph = await defineForm({
    ...base,
    fields: {
      ...base.fields,
      items: {
        type: 'collection',
        key: 'id',
        maxItems: 3,
        fields: { id: { type: 'string', required: true }, ...base.fields },
      },
    },
  });
  const html =
    '<form method="post" action="' +
    graph.plans.save!.url +
    '"><input name="_bc_csrf"><input type="number" name="qty"><input name="items{QQ}.qty"></form>';
  const report = await inspectHtml(graph, html);
  expect(report.findings.map((f) => f.code)).toContain('INTEGER_MIN:qty');
  expect(report.findings.map((f) => f.code)).toContain('ROW_KEY:items{QQ}.id');
  expect((await inspectHtml(await editorGraph(JSON.stringify(projectV2(graph))), html)).findings).toEqual(
    report.findings,
  );
});

import { runScenario } from '../../src/v2/index.ts';
test('router fixtures verify cleanup, patch issues and transformed bindings without production effects', async () => {
  const upload = await defineForm({
    ...base,
    fields: { doc: { type: 'file', required: true } },
    actions: { save: { ...base.actions.save, multipart: {} } },
  });
  const report = await runScenario(upload, {
    action: 'save',
    files: [{ field: 'doc', name: 'a.txt', text: 'ok' }],
    expect: { status: 200, executions: 1, cleanup: true, kind: 'json' },
  });
  expect(report.status).toBe('passed');
  const patch = await defineForm({
    ...base,
    actions: { save: { ...base.actions.save, patch: true, rules: { qty: ['qty'] } } },
  });
  const s = {
    action: 'save',
    revision: '1',
    changes: [{ op: 'set', name: 'qty', values: ['2'] }],
    snapshot: { revision: '1', entries: [] },
    expect: { status: 422, executions: 0, issues: [{ code: 'CUSTOM', address: [{ field: 'qty' }] }] },
  } as const;
  expect((await runScenario(patch, s)).status).toBe('incomplete');
  const rules = { qty: () => [{ code: 'CUSTOM', address: [{ field: 'qty' }] }] };
  expect((await runScenario(patch, s, { rules })).status).toBe('passed');
  expect((await runScenario(patch, { ...s, expect: { ...s.expect, issues: [] } }, { rules })).status).toBe('failed');
});

import { verify } from '../../src/v2/index.ts';
test('bounded workers keep declaration order and versioned deterministic checks invalidate', async () => {
  const graph = await defineForm({ ...base, actions: { save: { ...base.actions.save, binding: 'input' } } });
  const checks = ['a', 'b', 'c'].map((id) => ({ id, source: 'fixture', action: 'save', kind: 'scenario' as const }));
  let release!: () => void;
  const first = new Promise<void>((done) => (release = done));
  const opts = { concurrency: 2, deterministic: { input: 'v1' } };
  const a = await verify(
    graph,
    checks,
    'env',
    async (c) => {
      if (c.id === 'a') await first;
      else release();
      return true;
    },
    undefined,
    opts,
  );
  expect(a.executed).toEqual(['a', 'b', 'c']);
  expect((await verify(graph, checks, 'env', async () => false, a.checkpoint, opts)).reused).toEqual(a.executed);
  expect(
    (await verify(graph, checks, 'env', async () => false, a.checkpoint, { deterministic: { input: 'v2' } })).failed,
  ).toEqual(a.executed);
});

import { inspectReceipts, verifyReceiptStore, hash, InMemoryIdempotencyStore } from '../../src/v2/index.ts';
import { SqliteIdempotencyStore, readReceiptMetadata } from '../../src/adapter/sqlite/idempotency-store.ts';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('disposable store conformance and read-only SQLite metadata inspection', async () => {
  expect((await verifyReceiptStore(new InMemoryIdempotencyStore())).status).toBe('passed');
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-inspect-'));
  try {
    const path = join(dir, 'receipts.sqlite'),
      store = new SqliteIdempotencyStore(path);
    try {
      expect((await verifyReceiptStore(store)).status).toBe('passed');
    } finally {
      store.close();
    }
    const before = await readFile(path);
    const rows = [...readReceiptMetadata(path)];
    expect(rows.some((row) => row.formId === 'probe' && row.state === 'complete')).toBe(true);
    expect(await readFile(path)).toEqual(before);
    const graph = await defineForm({ ...base, actions: { save: { ...base.actions.save, requestKey: true } } });
    const row = {
      formId: 'purchase',
      action: 'save',
      state: 'complete',
      contract: graph.plans.save!.digest,
      outputDigest: await hash('opaque'),
      expiresAt: 100,
    } as const;
    expect(
      (
        await inspectReceipts(
          graph,
          [row, { ...row, state: 'pending' }, { ...row, contract: 'old' }, { ...row, conflict: true }],
          { now: 1 },
        )
      ).counts,
    ).toEqual({ reusable: 1, conversion: 1, conflict: 1, unresolved: 1, expired: 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

import { directionalImpact } from '../../src/v2/index.ts';
import { discoverConsumers, inspectWorkspace } from '../../src/v2/workspace.ts';
test('route impact includes a removed endpoint and its restoration without touching unchanged actions', async () => {
  const original = await defineForm({
    ...base,
    actions: { ...base.actions, archive: { ...base.actions.save, path: '/archive' } },
  });
  const reduced = await defineForm(base);
  const consumers = [
    { id: 'archive-button', action: 'archive', kind: 'template' },
    { id: 'save-button', action: 'save', kind: 'template' },
  ] as const;
  const removal = directionalImpact(original, reduced, consumers);
  const restoration = directionalImpact(reduced, original, consumers);
  for (const report of [removal, restoration]) {
    expect(report.routes).toEqual(['archive']);
    expect(report.affectedRoutes).toEqual(['archive-button']);
  }
  expect(removal.directions[0]?.forward).toBe('breaking');
  expect(restoration.directions[0]?.rollback).toBe('breaking');
  expect(directionalImpact(original, original, consumers).routes).toEqual([]);
});

test('input widening is directional and consumer links remain independent from digest routes', async () => {
  const after = await defineForm({ ...base, fields: { qty: { ...base.fields.qty, minimum: 0 } } });
  const consumers = discoverConsumers(
    {
      format: 'typehtml-verify/6',
      projects: [
        {
          id: 'app',
          definition: base,
          checks: [{ kind: 'template', id: 'p', action: 'save', html: '<form><input name="qty"></form>' }],
        },
      ],
    },
    base.id,
  );
  const report = directionalImpact(await defineForm(base), after, consumers);
  expect(report.directions[0]).toMatchObject({ forward: 'compatible', rollback: 'conditional' });
  expect(report.changes[0]!.affected).toEqual(['app/p']);
  expect(report.routes).toEqual(['save']);
});

import { release, collectObservations, formatRelease, createRouter, MEDIA } from '../../src/v2/index.ts';
test('deployment requires exact environment, client and server builds, routes and every scenario', async () => {
  const a = await defineForm(base),
    b = await defineForm({ ...base, actions: { save: { ...base.actions.save, path: '/new' } } });
  const urls = [a.plans.save!.url, b.plans.save!.url];
  const deployment = {
    environment: '<test>',
    baseline: { build: 'a', routes: urls },
    candidate: { build: 'b', routes: urls },
    scenarios: { save: ['valid', 'invalid'] },
  };
  const records = await collectObservations(a, b, deployment, ({ client, scenario }) => {
    const router = createRouter(client, {
      ...guards,
      authorize: () => true,
      execute: () => ({}),
      success: () => ({ location: '/ok' }),
    });
    return {
      origin,
      send: (target) =>
        router(
          new Request(origin + target.url, {
            method: 'POST',
            headers: { origin, accept: MEDIA },
            body: new URLSearchParams('_bc_csrf=token&qty=' + (scenario === 'valid' ? 1 : 0)),
          }),
        ),
      check: (r) => r.status === (scenario === 'valid' ? 'success' : 'invalid'),
    };
  });
  expect(records).toHaveLength(8);
  const report = release(a, b, records, deployment);
  expect(report.decision).toBe('ready');
  const html = formatRelease(report, 'html');
  expect(html).toContain('&lt;test&gt;');
  expect(html).toContain('<table id="matrix"');
  for (const index of [0, 1, 2, 3]) {
    expect(html).toContain(`href="#pair-${index}" data-state="pass"`);
    expect(html).toContain(`id="pair-${index}"`);
  }
  const mixed = formatRelease(release(a, b, [], {
    ...deployment,
    candidate: { build: 'b', routes: [urls[1]!] },
  }), 'html');
  expect(mixed.match(/<section [^>]*id="pair-\d"/g)?.map(tag => tag.slice(-2, -1))).toEqual(['1', '0', '2', '3']);
  expect(mixed).toContain('id="pair-1" class="initial"');
  expect(mixed).toContain('<a href="#pair-0">Next</a>');
  expect(mixed).toContain('Keep this route available');
  expect(mixed).toContain('Blocked: <a href="#pair-1">Forward</a>');
  expect(release(a, b, records.slice(1), deployment).decision).toBe('insufficient-evidence');
  expect(release(a, b, records, { ...deployment, environment: 'other' }).decision).toBe('insufficient-evidence');
  expect(release(a, b, records, { ...deployment, candidate: { build: 'b', routes: urls.slice(1) } }).decision).toBe(
    'staged-rollout-required',
  );
});

import { runV2Editor } from '../../src/v2/editor.ts';
import { writeFile } from 'node:fs/promises';
test('v2 LSP references include only actions accepting the shared field', async () => {
  const graph = await defineForm({
    ...base,
    fields: { ...base.fields, memo: { type: 'string' } },
    actions: {
      ...base.actions,
      note: { ...base.actions.save, path: '/note', input: ['memo'] },
      order: { ...base.actions.save, path: '/order', input: ['qty'] },
    },
  });
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-refs-'));
  try {
    const file = join(dir, 'form.v2.json');
    await writeFile(file, JSON.stringify(graph.definition));
    const docs = ['save', 'note', 'order'].map((id) => ({
      uri: 'file:///' + id + '.html',
      text: '<form method="post" action="' + graph.plans[id]!.url + '"><input name="qty"></form>',
    }));
    const messages = [
      { id: 1, method: 'initialize' },
      ...docs.map((textDocument) => ({ method: 'textDocument/didOpen', params: { textDocument } })),
      {
        id: 2,
        method: 'textDocument/references',
        params: {
          textDocument: { uri: docs[0]!.uri },
          position: { line: 0, character: docs[0]!.text.indexOf('qty') + 1 },
          context: { includeDeclaration: false },
        },
      },
      { method: 'exit' },
    ];
    async function* input() {
      for (const message of messages) {
        const body = JSON.stringify({ jsonrpc: '2.0', ...message });
        yield 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body;
      }
    }
    const replies: { id?: number; result?: { uri: string }[] }[] = [];
    await runV2Editor(file, input(), {
      write(chunk, cb) {
        replies.push(JSON.parse(Buffer.from(chunk).toString().split('\r\n\r\n')[1]!));
        cb();
      },
    });
    expect(replies.find((r) => r.id === 2)?.result?.map((hit) => hit.uri)).toEqual([docs[0]!.uri, docs[2]!.uri]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('live v2 LSP returns diagnostics, completion, definition and a case-only quickfix', async () => {
  const g = await defineForm(base),
    projection = projectV2(g);
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-editor-'));
  try {
    const file = join(dir, 'check.v2.json');
    await writeFile(file, JSON.stringify(projection, null, 2));
    const text =
      '<form method="post" action="' + g.plans.save!.url + '">\n<input name="QTY"><input name="_bc_csrf">\n</form>';
    const textDocument = { uri: 'file:///test.html' };
    const messages = [
      { method: 'initialize', id: 1 },
      { method: 'textDocument/didOpen', params: { textDocument: { ...textDocument, text } } },
      { method: 'textDocument/completion', id: 2, params: { textDocument } },
      {
        method: 'textDocument/codeAction',
        id: 3,
        params: { textDocument, context: { diagnostics: [{ code: 12, source: 'other' }, { code: 'CONTROL:QTY' }] } },
      },
      {
        method: 'textDocument/didChange',
        params: { textDocument, contentChanges: [{ text: text.replace('QTY', 'qty') }] },
      },
      { method: 'textDocument/definition', id: 4, params: { textDocument, position: { line: 1, character: 14 } } },
      { method: 'exit' },
    ];
    async function* input() {
      for (const message of messages) {
        const body = JSON.stringify(message);
        yield 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body;
      }
    }
    const replies: string[] = [];
    await runV2Editor(file, input(), {
      write(chunk, cb) {
        replies.push(Buffer.from(chunk).toString());
        cb();
      },
    });
    expect(replies[1]).toContain('CONTROL:QTY');
    expect(replies[2]).toContain('"label":"qty"');
    expect(replies[3]).toContain('"newText":"qty"');
    expect(replies[5]).toContain('check.v2.json');
    projection.actions[0]!.url = '/wrong';
    await expect(editorGraph(JSON.stringify(projection))).rejects.toThrow('inconsistent');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('feedback compares row and collection issues against their submitted descendants', async () => {
  const { issueAddress } = await import('../../src/v2/decode.ts');
  const graph = await defineForm({
    ...base,
    fields: {
      items: {
        type: 'collection', key: 'id', maxItems: 3,
        fields: { id: { type: 'string', required: true }, note: { type: 'string' } },
      },
    },
  });
  const plan = graph.plans.save!;
  const submitted = new FormData();
  submitted.set('items{QQ}.id', 'A');
  submitted.set('items{QQ}.note', 'bad');
  submitted.set('items{Qg}.id', 'B');
  const { value } = decode(plan, Array.from(submitted, ([key, value]) => ({ key, value: String(value) })));
  const issues = [['items'], ['items', 0], ['items', 1], []].map((path) => ({
    code: 'INVALID_INPUT', address: issueAddress(plan.fields, value, path),
  }));
  const current = new FormData();
  for (const [key, value] of submitted) current.append(key, value);
  expect(feedback(submitted, current, issues)).toEqual(issues);
  current.set('items{QQ}.note', 'fixed');
  expect(feedback(submitted, current, issues)).toEqual(issues.slice(2));
  current.delete('items{QQ}.note');
  expect(feedback(submitted, current, issues)).toEqual(issues.slice(2));
  current.set('items{QQ}.note', 'bad');
  expect(feedback(submitted, current, issues)).toEqual(issues);
  current.delete('items{QQ}.id');
  current.set('items{QQ}.id', 'A');
  expect(feedback(submitted, current, issues)).toEqual(issues.slice(1));
});

test('patch impact includes fields read from the fixture snapshot', async () => {
  const definition = {
    ...base,
    fields: { ...base.fields, memo: { type: 'string' } },
    actions: { save: { ...base.actions.save, patch: true } },
  } as const;
  const reduced = { ...definition, fields: { memo: definition.fields.memo } };
  const checks = [{
    kind: 'request', id: 'edit', action: 'save', revision: '1',
    snapshot: { revision: '1', entries: [{ key: 'qty', value: '2' }] },
    changes: [{ op: 'set', name: 'memo', values: ['edited'] }],
    expect: { status: 200 },
  }] as const;
  const workspace = (form: typeof definition | typeof reduced) => ({
    format: 'typehtml-verify/6', projects: [{ id: 'app', definition: form, checks }],
  } as const);
  expect((await inspectWorkspace(workspace(definition), 'dev')).passed).toBe(true);
  expect((await inspectWorkspace(workspace(reduced), 'dev')).passed).toBe(false);
  const consumers = discoverConsumers(workspace(definition), base.id);
  const report = directionalImpact(await defineForm(definition), await defineForm(reduced), consumers);
  expect(report.changes.find((change) => change.node === 'qty')?.affected).toEqual(['app/edit']);
});

test('template impact includes direction and image coordinate fields supplied by native controls', async () => {
  const definition = {
    ...base,
    fields: {
      ...base.fields, memo: { type: 'string' }, dir: { type: 'string' },
      x: { type: 'integer' }, y: { type: 'integer' },
    },
  } as const;
  const graph = await defineForm(definition);
  const workspace = {
    format: 'typehtml-verify/6',
    projects: [{
      id: 'app', definition,
      checks: [{
        kind: 'template', action: 'save', id: 'form',
        html: '<form method=post action="' + graph.plans.save!.url + '"><input name=_bc_csrf><input name=qty>' +
          '<textarea name=memo dirname=dir></textarea><input type=image>' +
          '<input name=memo dirname=ignored disabled></form>',
      }],
    }],
  } as const;
  expect((await inspectWorkspace(workspace, 'dev')).passed).toBe(true);
  const consumers = discoverConsumers(workspace, base.id);
  expect(consumers[0]?.nodes).not.toContain('ignored');
  const report = directionalImpact(graph, await defineForm(base), consumers);
  for (const name of ['dir', 'x', 'y', 'memo'])
    expect(report.changes.find((change) => change.node === name)?.affected).toEqual(['app/form']);
});

test('directional impact intersects const and enum just like input decoding', async () => {
  for (const [field, excluded, raw] of [
    [{ type: 'integer', const: 0, enum: [0] }, { type: 'integer', const: 0, enum: [1] }, '0'],
    [{ type: 'string', const: '', enum: [''] }, { type: 'string', const: '', enum: ['x'] }, ''],
  ] as const) {
    const before = await defineForm({ ...base, fields: { code: { ...field, required: true } } });
    const after = await defineForm({ ...base, fields: { code: { ...excluded, required: true } } });
    const entries = [{ key: 'code', value: raw }];
    expect(decode(before.plans.save!, entries).issues).toEqual([]);
    expect(decode(after.plans.save!, entries).issues).toEqual([{ address: [{ field: 'code' }], code: 'ENUM' }]);
    expect(directionalImpact(before, after).directions).toEqual([
      { action: 'save', node: 'code', forward: 'conditional', rollback: 'compatible' },
    ]);
    expect(directionalImpact(after, before).directions[0]?.rollback).toBe('conditional');
  }
});
