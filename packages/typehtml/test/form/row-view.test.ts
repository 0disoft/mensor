import { expect, test } from 'bun:test';
import { createFormState, defineNativeFormView, defineSchemaForm, collectionFieldId, formFieldId,
  getSchemaFieldProps, prepareNativeCollectionRows, renderAttributes, renderNativeErrorSummary, renderNativeForm } from '../../src/index.ts';

const identity = { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value }) } };
const form = defineSchemaForm({
  id: 'orders.edit', path: '/orders', input: identity, output: identity, fields: {},
  collections: { items: { maxItems: 3, rowKey: 'key', fields: {
    key: { type: 'string', required: true, minLength: 1, maxLength: 16 },
    quantity: { type: 'string', required: true },
    notes: { type: 'array', items: { type: 'string' } },
    marked: { type: 'boolean' },
  } } }, multipart: {}, uploads: { attachment: {} },
});
const order = [{ key: 'b', value: { quantity: 'default', marked: 'on' } }, { key: 'a', value: { quantity: 'other' } }];
const view = defineNativeFormView(form, { collectionRows: () => ({ items: order }), fileReselectHint: 'Choose the attachment again.' });
const errorId = collectionFieldId('items', 'a', 'quantity');
const issue = { field: 'items[0].quantity', code: 'fixture', message: 'Fix this row' };

test('collection view uses host order and restores values and errors by submitted row key', () => {
  const initial = view.render('test');
  expect(initial).toContain('type="hidden" name="items[0].key" value="b"');
  expect(initial).toMatch(/name="items\[0\]\.quantity"[^>]+value="default"/);
  const state = createFormState({
    'items[0].key': 'a', 'items[0].quantity': 'bad', 'items[0].notes': ['2', '1', '2'],
    'items[1].key': 'b', 'items[1].quantity': 'good',
  }, [issue]);
  const html = view.render('test', { mode: 'invalid', state });
  expect(html).toContain('type="hidden" name="items[0].key" value="b"');
  expect(html).toMatch(new RegExp(`id="${errorId}" name="items\\[1\\]\\.quantity"[^>]+value="bad"`));
  expect(html).toContain(`href="#${errorId}"`);
  expect(html).toMatch(new RegExp(`<input id="${errorId}"[^>]+autofocus`));
  expect([...html.matchAll(/name="items\[1\]\.notes"[^>]+value="([12])"/g)].map((match) => match[1])).toEqual(['2', '1', '2']);
  expect(html).not.toMatch(/name="items\[0\]\.marked"[^>]+checked/);
  expect(html).toContain('Choose the attachment again.');
  expect(html).toMatch(/<input[^>]+name="attachment"[^>]+type="file"/);
  expect(state.issues[0]).toEqual(issue);
  expect(state.rawValues['items[0].quantity']).toBe('bad');
});

test('prepares the same names, IDs, hidden attributes and localized errors for a custom renderer', () => {
  const state = createFormState({
    'items[0].key': 'a', 'items[0].quantity': 'bad', 'items[0].notes': ['2', '1', '2'],
    'items[2].key': 'b', 'items[2].quantity': 'good',
  }, [issue], { locale: 'ko', message: () => '수량을 확인하세요' });
  const prepared = prepareNativeCollectionRows(form, state, { items: order });
  const [first, second] = prepared.rows('items');
  const quantity: `items[${number}].quantity` = second!.name('quantity');
  expect([first!.index, second!.index, quantity]).toEqual([0, 1, 'items[1].quantity']);
  expect(prepared.state.rawValues[second!.name('notes')]).toEqual(['2', '1', '2']);
  expect(prepared.state.rawValues['items[2].quantity']).toBeUndefined();
  expect(prepared.state.fieldErrors[quantity]).toEqual(['수량을 확인하세요']);
  expect(prepared.state.locale).toBe('ko');
  expect(prepared.fieldId(quantity)).toBe(errorId);
  expect(getSchemaFieldProps(form, quantity, { state: prepared.state })).toMatchObject({
    value: 'bad', id: errorId, 'aria-describedby': `${errorId}-error`,
  });
  const hidden = `<input${renderAttributes(prepared.hiddenKeys[second!.keyName]!)}>`;
  const summary = renderNativeErrorSummary(prepared.state, { fieldId: prepared.fieldId });
  const builtIn = renderNativeForm(form, 'test', { state, collectionRows: { items: order }, mode: 'invalid', names: [quantity] });
  expect(builtIn).toContain(hidden);
  expect(builtIn).toContain(summary);
  expect(builtIn).toContain('name="items[0].key"');
  // @ts-expect-error The custom renderer is limited to declared member names.
  expect(() => second!.name('undeclared')).toThrow('unknown collection member');
});

test('collection view keeps ambiguous rows editable and does not attach removed row errors to another row', () => {
  const duplicate = createFormState({
    'items[0].key': 'a', 'items[0].quantity': 'bad', 'items[1].key': 'a', 'items[1].quantity': 'good',
  }, [issue, { field: 'items[1].key', code: 'DUPLICATE_ROW_KEY', message: 'Duplicate key' }]);
  const fallback = view.render('test', { mode: 'invalid', state: duplicate });
  expect(fallback).toMatch(/name="items\[0\]\.quantity"[^>]+value="bad"/);
  expect(fallback).toMatch(/name="items\[1\]\.quantity"[^>]+value="good"/);
  expect(fallback).not.toContain('type="hidden" name="items[0].key"');
  const custom = prepareNativeCollectionRows(form, duplicate, { items: order });
  expect(custom.state).toBe(duplicate);
  expect(custom.rows('items').map(({ index }) => index)).toEqual([0, 1]);
  expect(Object.keys(custom.hiddenKeys)).toEqual([]);
  expect(custom.fieldId('items[0].quantity')).toBe(formFieldId('items[0].quantity'));
  expect(custom.fieldId('items[1].quantity')).toBe(formFieldId('items[1].quantity'));
  const removed = defineNativeFormView(form, { collectionRows: () => ({ items: order.slice(0, 1) }) });
  const html = removed.render('test', { mode: 'invalid', state: createFormState({
    'items[0].key': 'a', 'items[0].quantity': 'bad', 'items[1].key': 'b', 'items[1].quantity': 'good',
  }, [issue]) });
  expect(html).toContain('<li>Fix this row</li>');
  expect(html).toMatch(/name="items\[0\]\.quantity"[^>]+value="good"/);
  expect(html).not.toContain(errorId);
  const removedState = prepareNativeCollectionRows(form, createFormState({ 'items[0].key': 'a', 'items[0].quantity': 'bad' }, [issue]),
    { items: [{ key: 'new', value: { quantity: 'default' } }] });
  expect(removedState.state.formErrors).toEqual(['Fix this row']);
  expect(removedState.state.rawValues['items[0].quantity']).toBe('default');
  expect(() => defineNativeFormView(form, { collectionRows: () => ({ items: [order[0]!, order[0]!] }) }).render('test')).toThrow('unique');
});
