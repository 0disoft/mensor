import { test, expect } from 'bun:test';
import { mergeEdits, reconcileDetailed, rowProps } from '../../src/v2/index.ts';
import { rowsPlan } from './v24.test.ts';
test('order decisions are shared while defaults differ', async () => {
  const p = await rowsPlan();
  const state = (s: string) => ({
    revision: '1',
    entries: [...s].map((value) => ({ key: rowProps(p.fields, [], 'items', value).identity.name, value })),
  });
  const a = state('ABC'),
    b = state('BAC'),
    c = state('BCA');
  expect(mergeEdits(a, b, c).entries).toEqual(b.entries);
  const r = reconcileDetailed(p, a, b, c);
  if (r.kind !== 'conflict') throw Error(r.kind);
  expect(r.preview.entries).toEqual(c.entries);
  expect(r.details).toEqual([
    { key: 'items#order', address: [{ field: 'items' }], kind: 'row-order', choices: ['local', 'remote'] },
  ]);
});

test('object prototype names cannot implicitly resolve a conflict', async () => {
  const plan = (
    await defineForm({
      ...base,
      fields: { toString: { type: 'string' } },
      actions: { save: { ...base.actions.save, patch: true } },
    })
  ).plans.save!;
  const s = (value: string) => ({ revision: '1', entries: [{ key: 'toString', value }] });
  expect(reconcileDetailed(plan, s('a'), s('b'), s('c'))).toMatchObject({ kind: 'conflict', conflicts: ['toString'] });
});
import { base } from './core.test.ts';
import { defineForm } from '../../src/v2/index.ts';
