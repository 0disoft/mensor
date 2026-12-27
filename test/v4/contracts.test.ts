import { expect, test } from 'bun:test';
import * as sdk from '../../src/public.ts';
import * as v4 from '../../src/v4/index.ts';
import * as browser from '../../src/v4/browser.ts';
import { Database } from 'bun:sqlite';

const normal = {
  format: 'typehtml-form/5',
  id: 'order',
  retired: [],
  fields: { n: { name: 'quantity', type: 'integer', minimum: 1, required: true } },
  actions: { save: { path: '/order', executionVersion: '1', output: 'opaque' } },
} as const;
const origin = 'https://local.test';
const common = { allowedOrigins: [origin], authenticate: () => ({ id: 'a' }), csrfToken: () => 'token' };
test('native and enhanced submission retain aliases, HTML 303/422 and reject v3 routing', async () => {
  const graph = await sdk.defineForm(normal);
  expect(sdk.defineForm).toBe(v4.defineForm);
  expect(sdk.v3.defineForm).not.toBe(sdk.defineForm);
  const url = graph.plans.save!.url;
  expect(sdk.bindFields(graph, 'save').quantity.props().name).toBe('n');
  const target = browser.browserTarget(graph, 'save');
  let calls = 0;
  const route = sdk.defineActions(graph, common, {
    save: {
      authorize: (ctx) => ctx.input.quantity > 0,
      execute: (ctx) => {
        calls++;
        return ctx.input.quantity.toFixed();
      },
      success: () => ({ location: '/done' }),
    },
  });
  const body = (n: string) => new URLSearchParams({ _bc_csrf: 'token', n });
  const submit = (n: string, accept: string, path = url) =>
    route(new Request(origin + path, { method: 'POST', headers: { origin, accept }, body: body(n) }));
  expect((await submit('1', 'text/html')).status).toBe(303);
  expect((await submit('0', 'text/html')).status).toBe(422);
  expect((await submit('1', sdk.v3.MEDIA)).status).toBe(406);
  expect((await submit('1', sdk.MEDIA, url.replace('/v4/', '/v3/'))).status).toBe(404);
  expect((await browser.readResult(await submit('2', sdk.MEDIA), target, origin)).status).toBe('success');
  expect((await browser.readResult(await submit('0', sdk.MEDIA), target, origin)).status).toBe('invalid');
  expect(calls).toBe(2);
  const report = await sdk.doctor(
    graph,
    '<form method="post" action="' +
      url +
      '"><input type="hidden" name="_bc_csrf"><input name="n" type="number" required min="1"></form>',
  );
  expect(report.problems).toEqual([]);
});
test('multipart and required files stay on the ordinary transport', async () => {
  const graph = await sdk.defineForm({
    ...normal,
    fields: { file: { name: 'upload', type: 'file', required: true } },
    actions: { save: { ...normal.actions.save, multipart: {} } },
  });
  const target = browser.browserTarget(graph, 'save');
  expect(target.multipart).toBe(true);
  const contents: string[] = [];
  const route = sdk.defineActions(
    graph,
    { ...common, uploadStore: sdk.createTemporaryUploadStore() },
    {
      save: {
        authorize: () => true,
        execute: async ({ input }) => {
          contents.push(await new Response(input.upload.stream()).text());
          return {};
        },
        success: () => ({ location: '/done' }),
      },
    },
  );
  const body = new FormData();
  body.set('_bc_csrf', 'token');
  const post = () =>
    route(new Request(origin + target.url, { method: 'POST', headers: { origin, accept: 'text/html' }, body }));
  expect((await post()).status).toBe(422);
  body.set('file', new File(['hello'], 'test.txt', { type: 'text/plain' }));
  expect((await post()).status).toBe(303);
  expect(contents).toEqual(['hello']);
  expect(sdk.formProps(graph.plans.save!).enctype).toBe('multipart/form-data');
});
test('nested edits bind every ancestor and the target generation', async () => {
  const graph = await sdk.defineForm({
    ...normal,
    fields: {
      lines: {
        name: 'items',
        type: 'collection',
        maxItems: 3,
        key: 'id',
        fields: {
          id: { name: 'id', type: 'string', required: true },
          inner: {
            name: 'units',
            type: 'collection',
            maxItems: 5,
            key: 'sku',
            fields: { sku: { name: 'sku', type: 'string', required: true }, ...normal.fields },
          },
        },
      },
    },
    actions: { save: { ...normal.actions.save, patch: true, requestKey: true, documentScope: 'sheet' } },
  });
  const plan = graph.plans.save!;
  const outer = sdk.rowAddress('lines', 'a'),
    inner = sdk.rowAddress(outer + '.inner', 'b');
  const base = sdk.snapshot(plan, { documentId: 'd', epoch: 'e' }, [
    { key: outer + '.id', value: 'a' },
    { key: inner + '.sku', value: 'b' },
    { key: inner + '.n', value: '1' },
  ]);
  const patch = sdk.patchEnvelope(plan, base, 'p', [
    { opId: 'q', dependsOn: [], reads: [], change: { op: 'set', name: inner + '.n', values: ['2'] } },
  ]);
  expect(patch.changes[0]!.rows).toEqual(base.rows);
  for (const row of [outer, inner])
    expect(() => sdk.applyPatch(plan, { ...base, rows: { ...base.rows, [row]: 'replaced' } }, patch)).toThrow(
      'EDIT_CONFLICT',
    );
  const saved = sdk.applyPatch(plan, base, patch);
  expect(saved.entries[2]!.value).toBe('2');
  expect(saved.rows).toEqual(base.rows);
  const draft = sdk.captureDraft(plan, base, patch);
  expect(sdk.preflightDraft(graph, draft).changes).toBe(1);
  expect(() => sdk.preflightDraft(graph, { ...draft, extensions: { required: ['future'] } })).toThrow();
  const config: sdk.Verification = {
    format: 'typehtml-verify/8',
    environment: 'ci',
    build: 'dev',
    extensions: {},
    drafts: [draft],
    evidence: [
      {
        format: 'typehtml-evidence/3',
        kind: 'commit',
        action: 'save',
        actionDigest: plan.digest,
        environment: 'ci',
        build: 'dev',
        contract: graph.digest,
        floor: 0,
        extensions: {},
        base,
        saved: { ...saved, commit: 1 },
        receipt: { format: 'typehtml-receipt/4', patch, commit: 1 },
      },
    ],
  };
  const result = await sdk.verify(graph, config);
  expect((await sdk.verify(graph, config, result.checkpoint)).unchanged).toBe(true);
  const evidence = config.evidence[0]!;
  if (evidence.kind !== 'commit') throw new Error('expected commit');
  await expect(
    sdk.verify(graph, { ...config, evidence: [{ ...evidence, saved: { ...base, commit: 1 } }] }),
  ).rejects.toThrow('state mismatch');
  await expect(sdk.verify(graph, { ...config, evidence: [{ ...evidence, floor: 1 }] })).rejects.toThrow();
});
test('SQLite error rolls back the publication of the entire commit', async () => {
  const db = new Database(':memory:');
  try {
    const store = sdk.sqliteStore(db);
    const graph = await sdk.defineForm({
      ...normal,
      actions: { save: { ...normal.actions.save, patch: true, requestKey: true, documentScope: 'sheet' } },
    });
    const plan = graph.plans.save!;
    const base = sdk.snapshot(plan, { documentId: 'd', epoch: 'e' }, [{ key: 'n', value: '1' }]);
    await sdk.initialize(store, plan, base);
    db.exec(
      "CREATE TRIGGER fail AFTER UPDATE ON typehtml_documents_v4 BEGIN SELECT RAISE(ABORT,'interrupted'); END",
    );
    const route = sdk.createEditRouter(graph, {
      ...common,
      store,
      principalScope: (p) => p.id,
      access: () => true,
      authorize: () => true,
      location: () => '/done',
    });
    const patch = sdk.patchEnvelope(plan, base, 'batch', [
      { opId: 'op', change: { op: 'set', name: 'n', values: ['2'] }, reads: [], dependsOn: [] },
    ]);
    const submit = (data: URLSearchParams) =>
      route(
        new Request(origin + plan.url, { method: 'POST', headers: { origin, accept: 'text/html' }, body: data }),
      );
    const body = sdk.editBody(plan, patch, 'token', 'commit');
    expect((await submit(body)).status).toBe(500);
    const state = await sdk.current(store, plan, 'd');
    expect(state.snapshot).toEqual(base);
    expect(state.history).toEqual([]);
    db.exec('DROP TRIGGER fail');
    body.append('n', '7');
    expect((await submit(body)).status).toBe(400);
    body.delete('n');
    expect((await submit(body)).status).toBe(303);
    expect((await sdk.current(store, plan, 'd')).snapshot.commit).toBe(1);
  } finally {
    db.close();
  }
});
