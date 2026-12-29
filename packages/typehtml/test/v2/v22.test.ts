import { test, expect } from 'bun:test';
import { defineForm, bindFields } from '../../src/v2/index.ts';
import { base } from './core.test.ts';
test('bind projected controls and collection identities', async () => {
  const g = await defineForm({
    ...base,
    fields: {
      ...base.fields,
      items: {
        type: 'collection',
        key: 'id',
        maxItems: 5,
        fields: { id: { type: 'string', required: true }, ...base.fields },
      },
    },
    actions: { ...base.actions, small: { ...base.actions.save, path: '/small', input: ['qty'] } },
  } as const);
  const f = bindFields(g, 'save');
  expect(f.qty.props()).toMatchObject({ min: 1, type: 'number', required: true });
  expect(f.items.row('a').qty.props().name).toBe('items{YQ}.qty');
  expect(f.items.identity('a').name).toBe('items{YQ}.id');
  expect(Object.keys(bindFields(g, 'small'))).toEqual(['qty']);
});
