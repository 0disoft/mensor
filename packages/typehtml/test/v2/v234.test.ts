import { test, expect } from 'bun:test';
import { compileRules, defineForm } from '../../src/v2/index.ts';
import { base } from './core.test.ts';
test('nested selective rules run conservatively for structural changes', async () => {
  const g = await defineForm({
    ...base,
    fields: {
      items: {
        type: 'collection',
        key: 'id',
        maxItems: 5,
        fields: { id: { type: 'string', required: true }, ...base.fields, note: { type: 'string' } },
      },
    },
    actions: {
      save: {
        ...base.actions.save,
        patch: true,
        rules: { price: ['items[].qty'], order: ['items#order'], all: ['items'] },
      },
    },
  });
  const calls: string[] = [];
  const run = compileRules(
    g.plans.save!,
    Object.fromEntries(
      ['price', 'order', 'all'].map((k) => [
        k,
        () => {
          calls.push(k);
          return [];
        },
      ]),
    ),
  );
  const signal = new AbortController().signal;
  await run({}, signal, [{ op: 'set', name: 'items{QQ}.note', values: ['a'] }]);
  expect(calls).toEqual(['all']);
  calls.length = 0;
  await run({}, signal, [{ op: 'remove', name: 'items', row: 'A' }]);
  expect(calls).toEqual(['all', 'order', 'price']);
  calls.length = 0;
  await run({}, signal, [{ op: 'unset', name: 'items{QQ}.id' }]);
  expect(calls).toEqual(['all', 'order', 'price']);
  await expect(
    defineForm({ ...base, actions: { save: { ...base.actions.save, rules: { x: ['qty[].bad'] } } } }),
  ).rejects.toThrow();
});
test('only declared preserved paths allow reuse with binding', async () => {
  const action = {
    ...base.actions.save,
    patch: true,
    binding: 'schema',
    rules: { qty: ['qty'], other: ['other'] },
  } as const;
  const form = { ...base, fields: { ...base.fields, other: { type: 'string' } } } as const;
  const a = await defineForm({ ...form, actions: { save: action } }),
    b = await defineForm({
      ...form,
      actions: { save: { ...action, ruleReuse: { version: 'v1', preserved: ['qty'] } } },
    });
  expect(a.plans.save!.digest).not.toBe(b.plans.save!.digest);
  for (const g of [a, b]) {
    const calls: string[] = [];
    await compileRules(g.plans.save!, {
      qty: () => {
        calls.push('qty');
        return [];
      },
      other: () => {
        calls.push('other');
        return [];
      },
    })({}, new AbortController().signal, [{ op: 'unset', name: 'other' }]);
    expect(calls).toEqual(g === a ? ['other', 'qty'] : ['other']);
  }
});
