import { test, expect } from 'bun:test';
import { createEditSession, defineForm } from '../../src/v2/index.ts';
import { base } from './core.test.ts';
const plan = (await defineForm({ ...base, actions: { save: { ...base.actions.save, patch: true } } })).plans.save!;
const s = (value: string, revision = '1') => ({ revision, entries: [{ key: 'qty', value }] });
test('session preserves in-flight changes and resolves against a new revision', () => {
  const e = createEditSession(plan, s('1'), { historyLimit: 1 });
  e.set('qty', '2');
  expect(e.undo()).toBe(true);
  expect(e.dirty).toBe(false);
  e.redo();
  expect(e.prepare().kind).toBe('patch');
  e.set('qty', '3');
  e.commit(s('2', '2'));
  expect(e.getSnapshot().draft).toEqual(s('3', '2'));
  e.rebase(s('4', '3'));
  expect(e.conflicts[0]?.key).toBe('qty');
  expect(() => e.undo()).toThrow();
  e.resolve('qty', 'local');
  expect(e.getSnapshot().draft).toEqual(s('3', '3'));
  e.prepare();
  e.reject();
  expect(e.dirty).toBe(true);
  e.prepare();
  e.commit(s('3', '4'));
  expect(e.dirty).toBe(false);
});

test('session ignores unrelated field order after commit, rebase and restoring a value', async () => {
  const graph = await defineForm({
    ...base,
    fields: { ...base.fields, note: { type: 'string' } },
    actions: { save: { ...base.actions.save, patch: true } },
  });
  const saved = (value: string, revision: string) => ({
    revision,
    entries: [{ key: 'qty', value }, { key: 'note', value: 'n' }],
  });
  const editor = createEditSession(graph.plans.save!, saved('1', '1'));
  function expectClean() {
    expect(editor.dirty).toBe(false);
    expect(editor.getSnapshot().status).toBe('clean');
    expect(editor.prepare().kind).toBe('unchanged');
  }
  editor.unset('qty');
  editor.set('qty', '1');
  expectClean();
  editor.set('qty', '2');
  expect(editor.prepare().kind).toBe('patch');
  editor.commit(saved('2', '2'));
  expectClean();
  editor.rebase(saved('2', '3'));
  expectClean();
});

test('a row move still makes the session dirty', async () => {
  const graph = await defineForm({
    ...base,
    fields: {
      rows: { type: 'collection', key: 'id', maxItems: 2, fields: { id: { type: 'string', required: true } } },
    },
    actions: { save: { ...base.actions.save, patch: true } },
  });
  const editor = createEditSession(graph.plans.save!, {
    revision: '1',
    entries: [{ key: 'rows{QQ}.id', value: 'A' }, { key: 'rows{Qg}.id', value: 'B' }],
  });
  editor.move('rows', 'A');
  expect(editor.dirty).toBe(true);
  expect(editor.prepare().kind).toBe('patch');
});
