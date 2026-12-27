import { expect, test } from 'bun:test';
import * as api from '../../src/public.ts';
import * as browser from '../../src/v4/browser.ts';

const id = { type: 'string', name: 'id', required: true } as const;
const graph = await api.defineForm({
  format: 'typehtml-form/5',
  id: 'sheet',
  retired: [],
  fields: {
    lines: {
      type: 'collection',
      name: 'items',
      key: 'parentId',
      maxItems: 8,
      fields: {
        parentId: id,
        inner: {
          type: 'collection',
          name: 'units',
          key: 'id',
          maxItems: 8,
          fields: {
            id,
            n: { type: 'integer', name: 'qty', required: true },
          },
        },
      },
    },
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
const outer = api.rowAddress('lines', 'p'),
  group = outer + '.inner';
const path = (key: string) => api.rowAddress(group, key);
const base = api.snapshot(plan, { documentId: 'd', epoch: 'e' }, [
  { key: outer + '.parentId', value: 'p' },
  ...['a', 'b', 'c'].flatMap((row) => [
    { key: path(row) + '.id', value: row },
    { key: path(row) + '.n', value: '1' },
  ]),
]);
type Op = api.Intent['change'];
const set = (row: string): Op => ({ op: 'set', name: path(row) + '.n', values: ['2'] });
const remove = (row: string): Op => ({ op: 'remove', name: group, row });
const insert = (row: string, before?: string): Op => ({
  op: 'insert',
  name: group,
  row,
  values: { n: ['1'] },
  ...(before && { before }),
});
const move: Op = { op: 'move', name: group, row: 'c', before: 'b' };
function draft(...changes: Op[]) {
  return api.captureDraft(
    plan,
    base,
    api.patchEnvelope(
      plan,
      base,
      'local',
      changes.map((change, i) => ({
        opId: 'op' + i,
        change,
        dependsOn: i ? ['op0'] : [],
        reads: [],
      })),
    ),
  );
}
function remote(...changes: Op[]) {
  const patch = api.patchEnvelope(
    plan,
    base,
    'other',
    changes.map((change, i) => ({ opId: 'r' + i, change, dependsOn: [], reads: [] })),
  );
  const head = { ...api.applyPatch(plan, base, patch), commit: 1 };
  api.checkSnapshot(plan, head);
  return head;
}
function review(local: api.Draft, head: api.Snapshot) {
  const result = browser.inspectEditConflicts(plan, local, head);
  if (result.status !== 'review') throw Error('expected review');
  return result.conflicts;
}
test('identical values and order do not hide replacement of a target or anchor', () => {
  const head = remote(remove('b'), insert('b', 'c'));
  expect(head.entries).toEqual(base.entries);
  expect(review(draft(set('b'), move, insert('d', 'b')), head)).toEqual([
    { opId: 'op0', role: 'target', kind: 'replaced', path: path('b') },
    { opId: 'op1', role: 'anchor', kind: 'replaced', path: path('b') },
    { opId: 'op2', role: 'anchor', kind: 'replaced', path: path('b') },
  ]);
  expect(review(draft(move), remote(remove('b')))).toEqual([
    { opId: 'op0', role: 'anchor', kind: 'deleted', path: path('b') },
  ]);
});
test('parent identity takes precedence over all descendants', () => {
  const local = draft(move);
  const expected: api.RowConflict[] = [{ opId: 'op0', path: outer, role: 'parent', kind: 'replaced' }];
  expect(review(local, { ...base, commit: 1, rows: { ...base.rows, [outer]: 'different' } })).toEqual(expected);
  const head = remote(
    { op: 'remove', name: 'lines', row: 'p' },
    { op: 'insert', name: 'lines', row: 'p', values: {} },
    insert('a'),
    insert('b'),
    insert('c'),
  );
  expect(review(local, head)).toEqual(expected);
});
test('relative movement excludes index shifts and unrelated replacement', () => {
  const local = draft(set('b'));
  expect(review(local, remote(move))).toEqual([{ opId: 'op0', path: path('b'), role: 'target', kind: 'moved' }]);
  for (const head of [remote(remove('a')), remote(insert('d', 'a')), remote(remove('a'), insert('a'))]) {
    expect(review(local, head)).toEqual([]);
  }
  expect(review(draft(insert('d')), remote(insert('d')))).toEqual([
    { opId: 'op0', path: path('d'), role: 'target', kind: 'occupied' },
  ]);
  expect(review(draft(insert('d'), set('d')), remote(move))).toEqual([]);
});
test('indirect reads retain their own identity', () => {
  const local = api.captureDraft(
    plan,
    base,
    api.patchEnvelope(plan, base, 'local', [
      {
        opId: 'read',
        change: set('c'),
        reads: [path('a') + '.n'],
        dependsOn: [],
      },
    ]),
  );
  expect(review(local, remote(remove('a'), insert('a', 'b')))).toEqual([
    { opId: 'read', role: 'read', kind: 'replaced', path: path('a') },
  ]);
});
test('manual choices bind the reviewed target with fresh IDs and remap dependencies', async () => {
  const local = draft(set('b'), move);
  const head = remote(remove('b'), insert('b', 'c'));
  const choices = [
    { originalOpId: 'op0', change: set('a'), reads: [path('a') + '.n'] },
    { originalOpId: 'op1', change: move, reads: [] },
  ];
  expect(() => api.rewriteEdit(plan, local, head, choices.slice(1))).toThrow();
  expect(() => api.rewriteEdit(plan, local, head, choices.slice().reverse())).toThrow();
  const patch = browser.rewriteEdit(plan, local, head, choices);
  expect(patch.batchId).not.toBe('local');
  expect(patch.baseCommit).toBe(1);
  expect(patch.changes[1]!.dependsOn).toEqual([patch.changes[0]!.opId]);
  expect(patch.changes[1]!.rows[path('b')]).toBe(head.rows[path('b')]);
  for (const op of patch.changes) expect(['op0', 'op1']).not.toContain(op.opId);
  const store = api.memoryStore();
  await api.initialize(store, plan, base);
  const origin = 'https://example.test';
  const route = api.createEditRouter(graph, {
    store,
    allowedOrigins: [origin],
    authenticate: () => ({ id: 'p' }),
    principalScope: (p) => p.id,
    csrfToken: () => 'token',
    access: () => true,
    authorize: () => true,
    location: () => '/saved',
  });
  const send = (req: Request) => {
    const headers = new Headers(req.headers);
    headers.set('origin', origin);
    return route(new Request(req, { headers }));
  };
  const submit = (p: api.Patch) => api.submitEdit(plan, p, 'token', 'commit', { origin, send });
  const other = api.patchEnvelope(
    plan,
    base,
    'other',
    [remove('b'), insert('b', 'c')].map((change, i) => ({ opId: 'r' + i, change, dependsOn: [], reads: [] })),
  );
  expect((await submit(other)).status).toBe('confirmed');
  expect((await submit(local.patch)).status).toBe('conflict');
  expect((await submit(patch)).status).toBe('confirmed');
  const saved = (await api.current(store, plan, 'd')).snapshot;
  expect(saved.commit).toBe(2);
  expect(saved.entries.find((e) => e.key === path('b') + '.n')?.value).toBe('1');
  expect(saved.entries.find((e) => e.key === path('a') + '.n')?.value).toBe('2');
});
test('legacy or unrelated evidence never silently selects a replacement', () => {
  const local = draft(set('a'));
  expect(api.inspectEditConflicts(plan, { format: 'typehtml-draft/1' }, base)).toEqual({
    status: 'manual',
    reason: 'missing-generations',
  });
  const other = { ...base, epoch: 'new' };
  expect(api.inspectEditConflicts(plan, local, other)).toEqual({ status: 'manual', reason: 'different-epoch' });
  expect(() =>
    api.rewriteEdit(plan, local, other, [{ originalOpId: 'op0', change: set('a'), reads: [] }]),
  ).toThrow();
  expect(() => review(local, { ...base, documentId: 'other' })).toThrow();
  expect(() => review({ ...local, extensions: { required: ['future'] } }, base)).toThrow();
  expect(() => review(local, { ...base, rows: { ...base.rows, [outer]: 'other' } })).toThrow();
});
