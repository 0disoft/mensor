import { test, expect } from 'bun:test';
import { createRouter, runScenario, mergeEdits, decode, defineForm, diffSnapshots, reconcileSnapshots, applyPatch, rowProps } from '../../src/v2/index.ts';
import { base, hooks, post } from './core.test.ts';
export const rowsPlan = async () =>
  (
    await defineForm({
      ...base,
      fields: {
        items: {
          type: 'collection',
          key: 'id',
          maxItems: 5000,
          fields: { id: { type: 'string', required: true }, ...base.fields },
        },
      },
      actions: { save: { ...base.actions.save, patch: true, limits: { maxEntries: 11000 } } },
    })
  ).plans.save!;
test('row deltas round trip and delete/edit conflicts require resolution', async () => {
  const p = await rowsPlan();
  const state = (ids: string, qty = '2', revision = '1') => ({
    revision,
    entries: [...ids].flatMap((id) => {
      const f = rowProps(p.fields, [], 'items', id);
      return [
        { key: f.identity.name, value: id },
        { key: f.name('qty'), value: qty },
      ];
    }),
  });
  const a = state('abc');
  for (const ids of ['', 'acb', 'bacd', 'dab', 'ade', 'cab', 'cbax']) {
    const b = state(ids, '3');
    const patch = diffSnapshots(p, a, b);
    if (patch.kind !== 'patch') throw Error(patch.kind);
    expect(applyPatch(p, a, '1', patch.changes)).toEqual(b.entries);
  }
  const server = state('bc', '2', '2');
  const conflict = reconcileSnapshots(p, a, state('abc', '3'), server);
  if (conflict.kind !== 'conflict') throw Error(conflict.kind);
  expect(conflict.conflicts).toEqual(['items{YQ}']);
  const done = reconcileSnapshots(p, a, state('abc', '3'), server, { 'items{YQ}': 'remote' });
  if (done.kind !== 'resolved') throw Error(done.kind);
  expect(done.preview).toEqual(state('bc', '3', '2'));
});

test('independent row additions and deletions keep shared anchors and server moves', async () => {
  const plan = await rowsPlan();
  const state = (ids: string, revision = '1') => ({
    revision,
    entries: [...ids].flatMap((id) => {
      const row = rowProps(plan.fields, [], 'items', id);
      return [{ key: row.identity.name, value: id }, { key: row.name('qty'), value: '1' }];
    }),
  });
  for (const [local, remote, expected] of [
    ['BC', 'ABXC', 'BXC'],
    ['AYBC', 'ABXC', 'AYBXC'],
    ['AC', 'CBA', 'CA'],
    ['BAC', 'XABC', 'XBAC'],
  ] as const) {
    const merged = mergeEdits(state('ABC'), state(local), state(remote, '2'));
    expect(merged).toEqual({ ...state(expected, '2'), conflicts: [] });
  }
});

test('order choices include rows inserted by both sides and survive patch application', async () => {
  const plan = await rowsPlan();
  const state = (ids: string, revision: string) => ({
    revision,
    entries: [...ids].flatMap((id) => {
      const row = rowProps(plan.fields, [], 'items', id);
      return [{ key: row.identity.name, value: id }, { key: row.name('qty'), value: '1' }];
    }),
  });
  for (const [left, right] of [['bac', 'bac'], ['bac', 'abc'], ['abc', 'bca']] as const) {
    expect(mergeEdits(state('abc', '1'), state(left, '1'), state(right, '2')).conflicts).toEqual([]);
  }
  for (const [before, left, right] of [['abc', 'bac', 'bca'], ['abc', 'bxac', 'cxba'], ['ab', 'xab', 'abx']] as const) {
    const base = state(before, '1'), local = state(left, '1'), remote = state(right, '2');
    expect(mergeEdits(base, local, remote)).toEqual({
      entries: local.entries, revision: '2', conflicts: ['items#order'],
    });
    expect(reconcileSnapshots(plan, base, local, remote)).toMatchObject({
      kind: 'conflict', conflicts: ['items#order'],
    });
    const chosen = reconcileSnapshots(plan, base, local, remote, { 'items#order': 'local' });
    if (chosen.kind !== 'resolved' || chosen.patch.kind !== 'patch') throw Error('missing local patch');
    expect(chosen.preview).toEqual(state(left, '2'));
    expect(applyPatch(plan, remote, '2', chosen.patch.changes)).toEqual(local.entries);
    expect(reconcileSnapshots(plan, base, local, remote, { 'items#order': 'remote' })).toMatchObject({
      kind: 'resolved', preview: remote, patch: { kind: 'unchanged' },
    });
  }
});

test('unsetting the first interleaved member preserves row order without a move', async () => {
  const graph = await defineForm({
    ...base,
    fields: {
      items: {
        type: 'collection', key: 'id', maxItems: 3,
        fields: { id: { type: 'string', required: true }, note: { type: 'string' } },
      },
    },
    actions: { save: { ...base.actions.save, patch: true } },
  });
  const plan = graph.plans.save!;
  const a = rowProps(plan.fields, [], 'items', 'A');
  const b = rowProps(plan.fields, [], 'items', 'B');
  const note = { key: a.name('note'), value: 'x' };
  const idA = { key: a.identity.name, value: 'A' };
  const idB = { key: b.identity.name, value: 'B' };
  const before = { revision: '1', entries: [note, idB, idA] };
  const after = { revision: '1', entries: [idA, idB] };
  const changes = [{ op: 'unset', name: note.key }] as const;
  const entries = applyPatch(plan, before, '1', changes);
  expect(decode(plan, entries).value.items).toEqual([{ id: 'A' }, { id: 'B' }]);
  expect(diffSnapshots(plan, before, after)).toEqual({ kind: 'patch', revision: '1', changes: [...changes] });
  const moved = applyPatch(plan, before, '1', [...changes, { op: 'move', name: 'items', row: 'A' }]);
  expect(moved).toEqual([idB, idA]);
});

test('field replacement at the entry limit releases capacity before adding entries', async () => {
  const text = { type: 'string' } as const;
  const graph = await defineForm({
    ...base,
    fields: { a: text, b: text, c: text, d: text, e: text },
    actions: { save: { ...base.actions.save, patch: true, limits: { maxEntries: 4 } } },
  });
  const plan = graph.plans.save!;
  const state = (keys: string) => ({ revision: '1', entries: [...keys].map((key) => ({ key, value: key })) });
  const before = state('bcde');
  const patch = diffSnapshots(plan, before, state('abcd'));
  if (patch.kind !== 'patch') throw Error(patch.kind);
  expect(applyPatch(plan, before, '1', patch.changes)).toEqual(state('bcda').entries);
  expect(diffSnapshots(plan, before, state('abcde')).kind).toBe('invalid');
  expect(diffSnapshots(plan, state('bce'), state('abc'))).toMatchObject({
    changes: [{ op: 'set', name: 'a', values: ['a'] }, { op: 'unset', name: 'e' }],
  });
});

test('patch preview rejects row and node overflow at the same boundaries as the router', async () => {
  for (const [width, count, maxItems, status] of [
    [1, 1, 1, 200],
    [1, 2, 1, 400],
    [256, 127, 128, 200],
    [256, 128, 128, 413],
  ] as const) {
    const fields = {
      id: { type: 'string', required: true },
      ...Object.fromEntries(Array.from({ length: width - 1 }, (_, i) => ['f' + i, { type: 'string' }] as const)),
    } as const;
    const graph = await defineForm({
      ...base,
      fields: { items: { type: 'collection', key: 'id', maxItems, fields } },
      actions: { save: { ...base.actions.save, patch: true } },
    });
    const plan = graph.plans.save!;
    const entries = Array.from({ length: count }, (_, i) => {
      const { name, value } = rowProps(plan.fields, [], 'items', String(i)).identity;
      return { key: name, value };
    });
    const snapshot = { revision: '1', entries: entries.slice(0, -1) };
    const changes = [{ op: 'insert' as const, name: 'items', row: String(count - 1), values: {} }];
    const result = diffSnapshots(plan, snapshot, { revision: '1', entries });
    if (status === 200) expect(result).toEqual({ kind: 'patch', revision: '1', changes });
    else expect(result.kind).toBe('invalid');
    const report = await runScenario(graph, {
      action: 'save', revision: '1', snapshot, changes,
      expect: { status, executions: status === 200 ? 1 : 0 },
    });
    expect(report.status).toBe('passed');
  }
});

test('patch preview rejects incomplete surrogate pairs just like the router JSON parser', async () => {
  const graph = await defineForm({
    ...base,
    fields: { note: { type: 'string' } },
    actions: { save: { ...base.actions.save, patch: true } },
  });
  const snapshot = { revision: '1', entries: [] };
  const emoji = '😀';
  for (const value of [emoji, emoji.slice(0, 1), emoji.slice(1)]) {
    const edited = { revision: '1', entries: [{ key: 'note', value }] };
    const result = diffSnapshots(graph.plans.save!, snapshot, edited);
    expect(result.kind).toBe(value === emoji ? 'patch' : 'invalid');
    const report = await runScenario(graph, {
      action: 'save', revision: '1', snapshot,
      changes: [{ op: 'set', name: 'note', values: [value] }],
      expect: { status: value === emoji ? 200 : 400, executions: value === emoji ? 1 : 0 },
    });
    expect(report.status).toBe('passed');
  }
});

test('patch revisions must survive URL encoding and wire decoding unchanged', async () => {
  const graph = await defineForm({
    ...base,
    actions: { save: { ...base.actions.save, patch: true } },
  });
  for (const [revision, status] of [['a\0b', 400], ['\ud800', 409], ['😀', 200], ['\ufffd', 200]] as const) {
    const snapshot = { revision, entries: [] };
    const edited = { revision, entries: [{ key: 'qty', value: '2' }] };
    expect(diffSnapshots(graph.plans.save!, snapshot, edited).kind).toBe(status === 200 ? 'patch' : 'invalid');
    const report = await runScenario(graph, {
      action: 'save', revision, snapshot,
      changes: [{ op: 'set', name: 'qty', values: ['2'] }],
      expect: { status, executions: status === 200 ? 1 : 0 },
    });
    expect(report.status).toBe('passed');
  }
});

test('mandatory patch entries fit the router entry count and UTF-8 key and value limits', async () => {
  for (const [requestKey, maxEntries, maxKeyBytes, revision, status] of [
    [false, 3, 12, '한'.repeat(20), 200],
    [false, 2, 12, '1', 413],
    [true, 3, 12, '1', 413],
    [true, 4, 12, '1', 200],
    [false, 3, 11, '1', 413],
    [false, 3, 12, '한'.repeat(20) + 'x', 413],
  ] as const) {
    const limits = { maxEntries, maxKeyBytes, maxValueBytes: 60 };
    const graph = await defineForm({
      ...base,
      actions: { save: { ...base.actions.save, patch: true, requestKey, limits } },
    });
    const snapshot = { revision, entries: [] };
    const edited = { revision, entries: [{ key: 'qty', value: '2' }] };
    const result = diffSnapshots(graph.plans.save!, snapshot, edited);
    expect(result.kind).toBe(status === 200 ? 'patch' : 'invalid');
    const report = await runScenario(graph, {
      action: 'save', revision, snapshot,
      changes: [{ op: 'set', name: 'qty', values: ['2'] }],
      expect: { status, executions: status === 200 ? 1 : 0 },
    });
    expect(report.status).toBe('passed');
  }
});

test('URL-encoded patch bodies respect the exact request byte limit', async () => {
  const snapshot = { revision: '1', entries: [] };
  const value = '한'.repeat(30);
  const changes = [{ op: 'set' as const, name: 'note', values: [value] }];
  const body = new URLSearchParams({ _bc_csrf: 'x', _bc_revision: '1', _bc_patch: JSON.stringify(changes) });
  const size = body.toString().length;
  for (const maxBytes of [size, size - 1]) {
    const graph = await defineForm({
      ...base,
      fields: { note: { type: 'string' } },
      actions: { save: { ...base.actions.save, patch: true, limits: { maxBytes } } },
    });
    const plan = graph.plans.save!;
    const result = diffSnapshots(plan, snapshot, { revision: '1', entries: [{ key: 'note', value }] });
    if (maxBytes === size) expect(result).toEqual({ kind: 'patch', revision: '1', changes });
    else expect(result.kind).toBe('invalid');
    const handler = createRouter(graph, { ...hooks, csrfToken: () => 'x', snapshot: () => snapshot });
    expect((await handler(post(plan.url, body))).status).toBe(maxBytes === size ? 200 : 413);
  }
});

test('the serialized patch must fit one UTF-8 form value, including JSON escaping', async () => {
  const graph = await defineForm({
    ...base,
    fields: { note: { type: 'string' } },
    actions: { save: { ...base.actions.save, patch: true, limits: { maxValueBytes: 80 } } },
  });
  const plan = graph.plans.save!;
  const snapshot = { revision: '1', entries: [] };
  const changes = (value: string) => [{ op: 'set', name: 'note', values: [value] }] as const;
  const bytes = (value: string) => new TextEncoder().encode(JSON.stringify(changes(value))).length;
  const prefix = '한"';
  const exact = prefix + 'x'.repeat(plan.limits.maxValueBytes - bytes(prefix));
  for (const value of [exact, exact + 'x']) {
    const edited = { revision: '1', entries: [{ key: 'note', value }] };
    const fits = value === exact;
    const result = diffSnapshots(plan, snapshot, edited);
    expect(result.kind).toBe(fits ? 'patch' : 'invalid');
    const report = await runScenario(graph, {
      action: 'save', snapshot, revision: '1', changes: changes(value),
      expect: { status: fits ? 200 : 413, executions: fits ? 1 : 0 },
    });
    expect(report.status).toBe('passed');
  }
});

test('empty values, missing fields and oversized batches remain distinct', async () => {
  const p = await rowsPlan();
  const key = rowProps(p.fields, [], 'items', '1').identity.name;
  const original = { revision: '1', entries: [{ key, value: '1' }] };
  const edited = { ...original, entries: [...original.entries, { key: 'items{MQ}.qty', value: '' }] };
  expect(diffSnapshots(p, original, edited)).toMatchObject({
    kind: 'patch',
    changes: [{ op: 'set', name: 'items{MQ}.qty', values: [''] }],
  });
  expect(diffSnapshots(p, edited, original)).toMatchObject({
    kind: 'patch',
    changes: [{ op: 'unset', name: 'items{MQ}.qty' }],
  });
  const entries = Array.from({ length: 257 }, (_, i) => {
    const { name: key, value } = rowProps(p.fields, [], 'items', String(i)).identity;
    return { key, value };
  });
  expect(diffSnapshots(p, { revision: '1', entries: [] }, { revision: '1', entries })).toEqual({
    kind: 'too-many-changes',
    count: 257,
  });
});

test('unsetting the last nested field preserves parent order for full and incremental validation', async () => {
  const id = { type: 'string', required: true } as const;
  const graph = await defineForm({
    ...base,
    fields: {
      orders: {
        type: 'collection', key: 'id', maxItems: 2,
        fields: { id, lines: { type: 'collection', key: 'id', maxItems: 2, fields: { id } } },
      },
    },
    actions: { save: { ...base.actions.save, patch: true, rules: { first: ['orders#order'] } } },
  });
  const plan = graph.plans.save!;
  const key = 'orders{QQ}.lines{WA}.id';
  const snapshot = {
    revision: '1',
    entries: [
      { key, value: 'X' },
      { key: 'orders{Qg}.id', value: 'B' },
      { key: 'orders{QQ}.id', value: 'A' },
    ],
  };
  const changes = [{ op: 'unset', name: key }] as const;
  const expected = { orders: [{ id: 'A', lines: [] }, { id: 'B', lines: [] }] };
  expect(decode(plan, applyPatch(plan, snapshot, '1', changes))).toEqual({ value: expected, issues: [] });
  for (const validatedDigest of [undefined, plan.digest]) {
    const report = await runScenario(graph, {
      action: 'save', revision: '1', snapshot: { ...snapshot, validatedDigest }, changes,
      expect: { status: 200, executions: 1 },
    }, {
      rules: {
        first: (input) => {
          expect(input).toEqual(expected);
          return [];
        },
      },
    });
    expect(report.status).toBe('passed');
  }
});

test('value-only edits keep the position of a row deleted on the server', async () => {
  const plan = await rowsPlan();
  const state = (ids: string, qty: string, revision = '1') => ({
    revision,
    entries: [...ids].flatMap((id) => {
      const row = rowProps(plan.fields, [], 'items', id);
      return [
        { key: row.identity.name, value: id },
        { key: row.name('qty'), value: id === 'A' ? qty : '1' },
      ];
    }),
  });
  const saved = state('BAC', '1');
  const local = state('BAC', '2');
  for (const [server, expected] of [['BC', 'BAC'], ['CB', 'CBA']] as const) {
    const remote = state(server, '1', '2');
    const merged = mergeEdits(saved, local, remote);
    expect(merged.conflicts).toContain('items{QQ}');
    expect(merged.entries).toEqual(state(expected, '2').entries);
    expect(mergeEdits(saved, saved, remote)).toEqual({ ...remote, conflicts: [] });
  }
});
