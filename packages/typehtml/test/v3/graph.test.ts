import { expect, test } from 'bun:test';
import { defineForm, compareForms } from '../../src/v3/graph.ts';
import { bindFields, decode, validationAddress } from '../../src/v3/fields.ts';
export const base = {
  format: 'typehtml-form/4',
  id: 'purchase',
  retired: [],
  fields: { f17: { name: 'qty', type: 'integer', required: true } },
  actions: { save: { path: '/save', output: 'opaque', executionVersion: '1' } },
} as const;
test('app names do not determine native names, validation or routing', async () => {
  const a = await defineForm(base);
  const b = await defineForm({ ...base, fields: { f17: { ...base.fields.f17, name: 'amount' } } }, a);
  expect(a.digest).not.toBe(b.digest);
  expect(a.plans.save!.url).toBe(b.plans.save!.url);
  expect(a.plans.save!.validationDigest).toBe(b.plans.save!.validationDigest);
  expect(bindFields(b, 'save').amount.props().name).toBe('f17');
  expect(decode(b.plans.save!, [{ key: 'f17', value: '2' }]).value).toEqual({ amount: 2 });
  expect(compareForms(a, b).renamed).toEqual([{ action: 'save', path: 'f17', from: 'qty', to: 'amount' }]);
  const c = await defineForm({ ...base, fields: { f18: base.fields.f17 }, retired: ['f17'] }, a);
  expect(
    compareForms(a, c)
      .changes.map((c) => c.reason)
      .sort(),
  ).toEqual(['added', 'removed']);
  await expect(defineForm(base, c)).rejects.toThrow();
  await expect(defineForm({ ...base, retired: ['f17'] })).rejects.toThrow();
  await expect(defineForm({ ...base, fields: { ...base.fields, f18: base.fields.f17 } })).rejects.toThrow();
  await expect(defineForm({ ...base, actions: { save: { ...base.actions.save, input: ['qty'] } } })).rejects.toThrow();
  await expect(
    defineForm({ ...base, actions: { save: { ...base.actions.save, fields: base.fields } } }),
  ).rejects.toThrow();
});
test('nested row addresses survive alias changes and independent scopes', async () => {
  const fields = {
    f1: {
      name: 'items',
      type: 'collection',
      maxItems: 2,
      key: 'f2',
      fields: {
        f2: { name: 'id', type: 'string', required: true },
        ...base.fields,
      },
    },
  } as const;
  const g = await defineForm({ ...base, fields });
  const items = bindFields(g, 'save').items;
  expect(items.identity('A').name).toBe('f1{QQ}.f2');
  expect(items.row('A').qty.props().name).toBe('f1{QQ}.f17');
  expect(validationAddress(g.plans.save!, { f1: [{ f2: 'A' }] }, ['items', 0, 'qty'])).toEqual([
    { field: 'f1' },
    { row: 'A' },
    { field: 'f17' },
  ]);
  await expect(defineForm({ ...base, fields: { ...fields, ...base.fields } })).rejects.toThrow();
});

test('policy changes remain visible alongside field additions in either deployment direction', async () => {
  const before = await defineForm(base);
  const after = await defineForm({
    ...base, fields: { ...base.fields, n: { name: 'note', type: 'string' } },
    actions: { save: { ...base.actions.save, executionVersion: '2', validationVersion: '3' } },
  });
  const diff = compareForms(before, after);
  expect(diff.changes.map(change => change.reason).sort()).toEqual(['added', 'execution', 'validation']);
  expect(diff.directions.find(change => change.node === '@executionVersion')).toMatchObject({
    forward: 'breaking', rollback: 'breaking',
  });
});
