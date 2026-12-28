import { expect, test } from 'bun:test';
import { applyRename, previewRename, compareForms, defineForm, decode, bindFields, snapshot, createEditSession,
  validationAddress } from '../../src/v3/index.ts';
import { base } from './graph.test.ts';

const fields = {
  ...base.fields,
  f2: { name: 'count', type: 'integer', required: true },
  f3: { name: 'items', type: 'collection', key: 'f4', maxItems: 3, fields: {
    f4: { name: 'id', type: 'string', required: true },
    f5: { name: 'qty', type: 'integer', required: true },
  } },
} as const;
const definition = { ...base, fields, actions: {
  save: { ...base.actions.save, patch: true, validationVersion: '1', rules: { check: ['f3[].f5', 'f3#order'] } },
  draft: { ...base.actions.save, path: '/draft', fields: { f6: fields.f17 } },
} } as const;
const changes = [
  { id: 'f17', from: 'qty', to: 'count' }, { id: 'f2', from: 'count', to: 'qty' },
  { id: 'f3', from: 'items', to: 'rows' }, { id: 'f4', from: 'id', to: 'qty' },
  { id: 'f5', from: 'qty', to: 'id' }, { id: 'f6', from: 'qty', to: 'count' },
];
test('reviewed ID swaps preserve existing controls, drafts, rules and error addresses', async () => {
  const graph = await defineForm(definition);
  const preview = await previewRename(graph, changes);
  expect(preview).toMatchObject({ htmlChanges: 0, urlChanges: 0, dynamicReferences: 'unverified' });
  const history = JSON.parse(JSON.stringify(preview.history));
  const next = await applyRename(graph, history);
  expect(next.plans.save!.url).toBe(graph.plans.save!.url);
  expect(next.plans.draft!.digest).toBe(graph.plans.draft!.digest);
  expect(next.wire.definition).toEqual(graph.wire.definition);
  const b = bindFields(graph, 'save');
  const entries = [
    { key: b.qty.props().name, value: '4' }, { key: b.count.props().name, value: '6' },
    { key: b.items.identity('A').name, value: 'A' }, { key: b.items.row('A').qty.props().name, value: '2' },
  ];
  const draft = snapshot(graph.plans.save!, 'rev', entries);
  const plan = next.plans.save!;
  expect(createEditSession(plan, draft).getSnapshot().draft.entries).toEqual(entries);
  expect(decode(plan, entries).value).toEqual({ count: 4, qty: 6, rows: [{ qty: 'A', id: 2 }] });
  expect(decode(next.plans.draft!, [{ key: 'f6', value: '3' }]).value).toEqual({ count: 3 });
  expect(validationAddress(plan, { f3: [{ f4: 'A' }] }, ['rows', 0, 'id'])).toEqual([
    { field: 'f3' }, { row: 'A' }, { field: 'f5' },
  ]);
  expect((await applyRename(next, history, true)).definition).toEqual(graph.definition);
  await expect(applyRename(next, history)).rejects.toThrow();
  await expect(applyRename(graph, { ...history, after: graph.digest })).rejects.toThrow();
});
test('rejects stale or ambiguous aliases and identifies retired IDs with reused names', async () => {
  const g = await defineForm(definition);
  for (const list of [[], [changes[0]!], [...changes, changes[0]!],
    [{ id: 'f17', from: 'other', to: 'x' }], [{ id: 'missing', from: 'qty', to: 'x' }]])
    await expect(previewRename(g, list)).rejects.toThrow();
  const a = await defineForm(base);
  const b = await defineForm({ ...base, retired: ['f17'], fields: { f18: base.fields.f17 } }, a);
  expect(compareForms(a,b).replaced).toEqual([{ owner: 'shared', name: 'qty', previousId: 'f17', id: 'f18' }]);
});
