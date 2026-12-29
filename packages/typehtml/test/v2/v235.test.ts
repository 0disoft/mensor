import { test, expect } from 'bun:test';
import { bindIssues, issueMessages, selectEdit, defineForm, createEditSession } from '../../src/v2/index.ts';
import { editStore } from '../../src/integrations/svelte.ts';
import { base } from './core.test.ts';
test('localized row and field bindings include descendants only on request', () => {
  const row = [{ field: 'items' }, { row: 'A' }];
  const errors = bindIssues(
    [{ address: [...row, { field: 'qty' }], code: 'MIN' }],
    issueMessages({ MIN: '최소' }),
    'f',
  );
  expect(errors.at(row).errors).toEqual([]);
  expect(errors.at(row, true).props['aria-describedby']).toBe('f-0');
  expect(errors.list[0]?.message).toBe('최소');
});
test('dirty selector skips unrelated updates', async () => {
  const p = (await defineForm({ ...base, actions: { save: { ...base.actions.save, patch: true } } })).plans.save!;
  const s = createEditSession(p, { revision: '1', entries: [] });
  let calls = 0;
  const stop = selectEdit(s, (state) => state.dirty).subscribe(() => calls++);
  s.set('qty', '1');
  s.set('qty', '2');
  expect(calls).toBe(1);
  stop();
  s.undo();
  s.undo();
  expect(calls).toBe(1);
});

test('Svelte subscribers observe commits during the initial notification and detach on failure', async () => {
  const p = (await defineForm({ ...base, actions: { save: { ...base.actions.save, patch: true } } })).plans.save!;
  const session = createEditSession(p, { revision: '1', entries: [] });
  session.set('qty', '1');
  expect(session.prepare().kind).toBe('patch');
  const store = editStore(session, (state) => state.status);
  const seen: string[] = [];
  const stop = store.subscribe((status) => {
    seen.push(status);
    if (status === 'submitting') session.commit({ revision: '2', entries: [{ key: 'qty', value: '1' }] });
  });
  expect(seen).toEqual(['submitting', 'clean']);
  stop();
  let calls = 0;
  expect(() => store.subscribe(() => {
    calls++;
    throw new Error('initial callback failed');
  })).toThrow('initial callback failed');
  session.set('qty', '2');
  expect(calls).toBe(1);
  expect(seen).toEqual(['submitting', 'clean']);
});
