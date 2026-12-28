import { expect, test } from 'bun:test';
import {
  captureDraft,
  createEditSession,
  reconcileVersions,
  resumeDraft,
  renameDraft,
  previewRename,
  snapshot,
  defineForm,
  decode,
  type Graph,
  type DraftSource,
  type Fields,
  type Snapshot,
  applyPatch,
} from '../../src/v3/index.ts';

const qty = { name: 'qty', type: 'integer', required: true } as const;
const key = { name: 'id', type: 'string', required: true } as const;
const action = { path: '/save', executionVersion: '1', output: 'opaque', patch: true } as const;
const form = (fields: Fields, retired: string[] = []) =>
  defineForm({ format: 'typehtml-form/4', id: 'p', retired, fields, actions: { save: action } });
function source(graph: Graph, entries: Snapshot['entries'], revision = '1'): DraftSource {
  return { graph, draft: captureDraft(graph, snapshot(graph.plans.save!, revision, entries)) };
}
function one(graph: Graph, value: string, revision = '1') {
  return source(graph, [{ key: 'f17', value }], revision);
}
test('rename and reuse of qty keeps the old edit on amount and resumes at the remote revision', async () => {
  const original = await form({ f17: qty });
  const base = one(original, '1');
  const { history } = await previewRename(original, [{ id: 'f17', from: 'qty', to: 'amount' }]);
  const local = await renameDraft(one(original, '2'), history);
  const current = await form({ f17: { ...qty, name: 'amount' }, f18: qty });
  const remote = source(
    current,
    [
      { key: 'f17', value: '1' },
      { key: 'f18', value: '7' },
    ],
    '3',
  );
  const result = reconcileVersions(base, local, remote);
  if (result.kind !== 'resolved') throw Error(result.kind);
  expect(result.originals.base).toEqual(base.draft);
  expect(result.draft.definitionDigest).toBe(current.digest);
  const plan = current.plans.save!;
  expect(decode(plan, result.preview.entries).value).toEqual({ amount: 2, qty: 7 });
  const session = resumeDraft(current, result);
  expect(session.dirty).toBe(true);
  const patch = session.prepare();
  if (patch.kind !== 'patch') throw Error(patch.kind);
  expect(patch.patch.revision).toBe('3');
  expect(patch.patch.changes).toEqual([{ op: 'set', name: 'f17', values: ['2'] }]);
  expect(applyPatch(plan, remote.draft.snapshot, patch.patch)).toEqual(result.preview);
  expect(() => resumeDraft(original, result)).toThrow();
  session.commit(snapshot(plan, '4', result.preview.entries));
  expect(session.dirty).toBe(false);
  expect(() => reconcileVersions(base, { graph: original, draft: local.draft }, remote)).toThrow();
  expect(() => reconcileVersions(base, one(original, '2', '2'), remote)).toThrow();
  expect(() => one(original, 'bad')).toThrow();
});
test('removal with local edits needs consent, retains originals and never copies to a replacement', async () => {
  const old = await form({ f17: qty });
  const current = await form({ f18: qty }, ['f17']);
  const base = one(old, '2'),
    local = one(old, '5'),
    remote = source(current, [{ key: 'f18', value: '9' }], '2');
  expect(reconcileVersions(base, base, remote).kind).toBe('resolved');
  const conflict = reconcileVersions(base, local, remote);
  expect(conflict).toMatchObject({ kind: 'conflict', details: [{ kind: 'removed-edit', id: 'f17' }] });
  expect(reconcileVersions(base, local, remote, { 'schema:f17': 'local' }).kind).toBe('conflict');
  const accepted = reconcileVersions(base, local, remote, { 'schema:f17': 'remote' });
  expect(accepted).toMatchObject({
    kind: 'resolved',
    preview: remote.draft.snapshot,
    originals: { local: local.draft },
  });
});
test('codec changes require review and tightened limits are checked on the merged draft', async () => {
  const old = await form({ f17: qty });
  const base = one(old, '2'),
    local = one(old, '9');
  const changed = await form({ f17: { ...qty, type: 'string' } });
  expect(reconcileVersions(base, local, one(changed, '2', '2'))).toMatchObject({
    kind: 'conflict',
    details: [{ kind: 'codec' }],
  });
  const limited = await form({ f17: { ...qty, maximum: 5 } });
  const invalid = reconcileVersions(base, local, one(limited, '2', '2'));
  expect(invalid).toMatchObject({ kind: 'invalid', reason: 'validation', preview: { revision: '2' } });
  expect('patch' in invalid).toBe(false);
});

const collection = (name: string, identity = 'id') =>
  form({
    items: {
      name,
      type: 'collection',
      maxItems: 10,
      key: identity,
      fields: { id: key, other: { ...key, name: 'other' }, q: qty },
    },
  });
const tokens: Record<string, string> = { A: 'QQ', B: 'Qg', C: 'Qw', D: 'RA', E: 'RQ', F: 'Rg' };
function rows(graph: Graph, order: string, revision = '1', amounts: Record<string, string> = {}) {
  return source(
    graph,
    [...order].flatMap((id) =>
      ['id', 'other', 'q'].map((k) => ({
        key: 'items{' + tokens[id] + '}.' + k,
        value: k === 'q' ? (amounts[id] ?? '1') : id,
      })),
    ),
    revision,
  );
}
test('disjoint moves and unique concurrent inserts survive across versions, overlapping moves require a choice', async () => {
  const old = await collection('lines'),
    next = await collection('rows');
  const base = rows(old, 'ABCD'),
    local = rows(old, 'BAECD'),
    remote = rows(next, 'ABDCF', '2');
  const result = reconcileVersions(base, local, remote);
  if (result.kind !== 'resolved') throw Error(result.kind);
  expect(
    result.preview.entries
      .filter((e) => e.key.endsWith('.id'))
      .map((e) => e.value)
      .join(''),
  ).toBe('BAEDCF');
  expect(reconcileVersions(base, rows(old, 'BACD'), rows(next, 'ACBD', '2'))).toMatchObject({
    kind: 'conflict',
    details: [{ kind: 'row-order' }],
  });
});
test('row deletion, same-key insertion and changes to identity do not silently drop values', async () => {
  const old = await collection('lines'),
    next = await collection('rows');
  const base = rows(old, 'A'),
    local = rows(old, 'A', '1', { A: '3' }),
    remote = rows(next, '', '2');
  expect(reconcileVersions(base, local, remote)).toMatchObject({
    kind: 'conflict',
    details: [{ kind: 'delete-edit' }],
  });
  expect(reconcileVersions(base, local, remote, { 'items{QQ}': 'local' })).toMatchObject({
    kind: 'resolved',
    preview: { entries: local.draft.snapshot.entries },
  });
  expect(reconcileVersions(rows(old, ''), local, rows(next, 'A', '2'))).toMatchObject({
    kind: 'conflict',
    details: [{ kind: 'concurrent-insert' }],
  });
  const changed = await collection('rows', 'other');
  expect(reconcileVersions(base, local, rows(changed, 'A', '2'))).toMatchObject({
    kind: 'conflict',
    details: [{ kind: 'row-key' }],
  });
});

test('v3 session rebase preserves move versus deletion conflicts in either direction', async () => {
  const graph = await collection('lines');
  const plan = graph.plans.save!;
  const base = rows(graph, 'ABC').draft.snapshot;
  for (const movedLocally of [true, false]) {
    const session = createEditSession(plan, base);
    if (movedLocally) session.move('items', 'B', 'A');
    else session.remove('items', 'B');
    const remote = rows(graph, movedLocally ? 'AC' : 'BAC', '2').draft.snapshot;
    session.rebase(remote);
    expect(session.getSnapshot().status).toBe('conflicted');
    expect(session.conflicts).toMatchObject([{ key: 'items{Qg}', kind: 'delete-edit' }]);
    expect(() => session.prepare()).toThrow('resolve conflicts first');
    session.resolve('items{Qg}', 'local');
    const patch = session.prepare();
    if (patch.kind !== 'patch') throw Error(patch.kind);
    expect(applyPatch(plan, remote, patch.patch)).toEqual(rows(graph, movedLocally ? 'BAC' : 'AC', '2').draft.snapshot);
  }
});

test('deleting a reordered row conflicts even if the cells stayed identical', async () => {
  const graph = await collection('lines');
  const base = rows(graph, 'ABC'),
    local = rows(graph, 'BAC'),
    remote = rows(graph, 'AC', '2');
  expect(reconcileVersions(base, local, remote)).toMatchObject({
    kind: 'conflict',
    details: [{ kind: 'delete-edit', key: 'items{Qg}' }],
  });
  expect(reconcileVersions(base, local, remote, { 'items{Qg}': 'local' })).toMatchObject({
    kind: 'resolved',
    preview: { entries: local.draft.snapshot.entries },
  });
});
test('repeated values and parent changes are checked by ID even for identical labels', async () => {
  const tags = { type: 'array', name: 'tags', items: { type: 'string' } } as const;
  const prior = await form({ t: tags, f17: qty });
  const server = await form({ f17: qty }, ['t']);
  const list = (values: string[]) =>
    source(prior, [{ key: 'f17', value: '1' }, ...values.map((value) => ({ key: 't', value }))]);
  const base = list(['a', 'b', 'a']),
    local = list(['a', 'a', 'b']);
  expect(reconcileVersions(base, local, one(server, '1', '2'))).toMatchObject({
    kind: 'conflict',
    details: [{ kind: 'removed-edit', id: 't' }],
  });
  const moved = await form({
    f17: qty,
    items: { name: 'items', type: 'collection', maxItems: 5, key: 'id', fields: { id: key, t: tags } },
  });
  expect(reconcileVersions(base, local, one(moved, '1', '2'))).toMatchObject({
    kind: 'conflict',
    details: [{ kind: 'parent', id: 't' }],
  });
});

test('commit merges against the submitted rows and retains each choice across conflict resolutions', async () => {
  const graph = await collection('lines');
  const plan = graph.plans.save!;
  const session = createEditSession(plan, rows(graph, 'ABC').draft.snapshot);
  for (const field of ['items{QQ}.q', 'items{Qg}.q', 'items{Qw}.q']) session.set(field, '2');
  expect(session.prepare().kind).toBe('patch');

  // Reverting A to its original value is still an edit relative to the submitted value.
  session.set('items{QQ}.q', '1');
  session.set('items{Qg}.q', '4');
  const saved = rows(graph, 'CBA', '2', { A: '3', B: '5', C: '6' }).draft.snapshot;
  session.commit(saved);
  expect(session.getSnapshot().status).toBe('conflicted');
  expect(session.conflicts.map(c => c.key).sort()).toEqual(['items{QQ}.q', 'items{Qg}.q']);
  session.resolve('items{QQ}.q', 'local');
  expect(session.conflicts.map(c => c.key)).toEqual(['items{Qg}.q']);
  expect(() => session.prepare()).toThrow('resolve conflicts first');
  session.resolve('items{Qg}.q', 'remote');

  const expected = rows(graph, 'CBA', '2', { A: '1', B: '5', C: '6' }).draft.snapshot;
  expect(session.getSnapshot()).toMatchObject({ status: 'dirty', conflicts: [], draft: expected });
  const next = session.prepare();
  if (next.kind !== 'patch') throw Error(next.kind);
  expect(next.patch.revision).toBe('2');
  expect(next.patch.changes).toEqual([{ op: 'set', name: 'items{QQ}.q', values: ['1'] }]);
  expect(applyPatch(plan, saved, next.patch)).toEqual(expected);
  session.commit(snapshot(plan, '3', expected.entries));
  expect(session.getSnapshot().status).toBe('clean');
  expect(session.prepare().kind).toBe('unchanged');
});

test('schema consent and a value choice survive draft resumption without overwriting a reused name', async () => {
  const price = { ...qty, name: 'price' };
  const old = await form({ f17: qty, cost: price });
  const current = await form({ f18: qty, cost: price }, ['f17']);
  const base = source(old, [{ key: 'f17', value: '1' }, { key: 'cost', value: '10' }]);
  const local = source(old, [{ key: 'f17', value: '5' }, { key: 'cost', value: '12' }]);
  const remote = source(current, [{ key: 'cost', value: '15' }, { key: 'f18', value: '9' }], '7');
  const consent = { 'schema:f17': 'remote' } as const;
  const removed = { key: 'schema:f17', kind: 'removed-edit', choices: ['remote'] };
  expect(reconcileVersions(base, local, remote, { cost: 'local' })).toMatchObject({
    kind: 'conflict', details: [removed],
  });
  const pending = reconcileVersions(base, local, remote, consent);
  expect(pending).toMatchObject({
    kind: 'conflict', decisions: [removed], details: [{ key: 'cost', kind: 'value' }],
    preview: remote.draft.snapshot,
  });
  expect('patch' in pending).toBe(false);

  const resolved = reconcileVersions(base, local, remote, { ...consent, cost: 'local' });
  if (resolved.kind !== 'resolved') throw Error(resolved.kind);
  expect(resolved.decisions).toMatchObject([removed]);
  expect(resolved.omittedIds).toEqual(['f17']);
  expect(resolved.originals.local.snapshot.entries).toEqual([{ key: 'f17', value: '5' }, { key: 'cost', value: '12' }]);
  const session = resumeDraft(current, resolved);
  const next = session.prepare();
  if (next.kind !== 'patch') throw Error(next.kind);
  expect(next.patch.revision).toBe('7');
  expect(next.patch.changes).toEqual([{ op: 'set', name: 'cost', values: ['12'] }]);
  const plan = current.plans.save!;
  const applied = applyPatch(plan, remote.draft.snapshot, next.patch);
  expect(applied).toEqual(resolved.preview);
  expect(decode(plan, applied.entries).value).toEqual({ qty: 9, price: 12 });
  session.commit(snapshot(plan, '8', applied.entries));
  expect(session.prepare().kind).toBe('unchanged');
});

test('scalar edits share only owned frozen entries and replay the same row patch through history', async () => {
  const graph = await collection('lines');
  const plan = graph.plans.save!;
  const initial = rows(graph, 'ABC').draft.snapshot;
  const supplied = initial.entries.map(entry => ({ ...entry }));
  const session = createEditSession(plan, { ...initial, entries: supplied });
  const before = session.getSnapshot().draft;
  supplied[0]!.value = 'external';
  supplied.pop();
  expect(before).toEqual(initial);
  const name = 'items{Qg}.q';
  const index = before.entries.findIndex(e => e.key === name);
  const values = ['7'];
  session.set(name, values);
  values[0] = '8';
  const after = session.getSnapshot().draft;
  expect(after.entries).not.toBe(before.entries);
  expect(Object.isFrozen(after.entries)).toBe(true);
  for (const [i, entry] of after.entries.entries()) {
    expect(Object.isFrozen(entry)).toBe(true);
    if (i !== index) expect(before.entries[i]).toBe(entry);
  }
  expect(after.entries[index]).toEqual({ key: name, value: '7' });
  expect(before.entries[index]?.value).toBe('1');
  expect(session.undo()).toBe(true);
  expect(session.getSnapshot().draft).toEqual(initial);
  expect(session.redo()).toBe(true);
  expect(session.getSnapshot().draft).toEqual(after);
  const result = session.prepare();
  if (result.kind !== 'patch') throw new Error(result.kind);
  expect(result.changes).toEqual([{ op: 'set', name, values: ['7'] }]);
  expect(applyPatch(plan, initial, result.patch)).toEqual(after);
  expect(session.getSnapshot().draft.entries).toBe(after.entries);
  session.set(name, '9');
  const saved = after.entries.map(entry => ({ ...entry }));
  session.commit({ ...after, entries: saved, revision: '2' });
  saved[index]!.value = 'external';
  expect(session.getSnapshot().draft.entries[index]?.value).toBe('9');
  expect(after.entries[index]?.value).toBe('7');
  expect(session.prepare()).toMatchObject({ kind: 'patch', revision: '2', changes: [{ op: 'set', name, values: ['9'] }] });
});

test('scalar replacement enforces limits atomically and keeps the general path for duplicate and repeated keys', async () => {
  const graph = await form({ f: qty, tags: { name: 'tags', type: 'array', items: { type: 'string' } } });
  const plan = graph.plans.save!;
  const q = { key: 'f', value: '1' };
  const start = snapshot(plan, '1', [q, { key: 'tags', value: 'a' }, q, { key: 'tags', value: 'b' }]);
  q.value = 'external';
  expect(start.entries[0]?.value).toBe('1');
  const session = createEditSession(plan, start);
  session.set('f', '2');
  expect(session.getSnapshot().draft.entries).toEqual([
    { key: 'f', value: '2' }, { key: 'tags', value: 'a' }, { key: 'tags', value: 'b' },
  ]);
  session.set('tags', ['c', 'd']);
  const prior = session.getSnapshot();
  expect(prior.draft.entries.slice(1).map(e => e.value)).toEqual(['c', 'd']);
  const extra = { op: 'set', name: 'f', values: ['4'], unexpected: true } as const;
  expect(() => session.change(extra)).toThrow();
  expect(() => session.set('f', 'a\0b')).toThrow();
  expect(() => session.set('f', '한'.repeat(Math.ceil((plan.limits.maxValueBytes + 1) / 3)))).toThrow();
  expect(() => session.set('f', ['2', '3'])).toThrow();
  expect(session.getSnapshot()).toBe(prior);
  const tooMany = snapshot(plan, '1', [{ key: 'f', value: '1' }, ...Array.from(
    { length: plan.limits.maxEntries }, () => ({ key: 'tags', value: 'x' }),
  )]);
  expect(() => createEditSession(plan, tooMany).set('f', '3')).toThrow();
});
