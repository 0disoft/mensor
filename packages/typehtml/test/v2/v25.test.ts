import { test, expect } from 'bun:test';
import { rowsPlan } from './v24.test.ts';
import { diffSnapshots, rowProps, applyPatch } from '../../src/v2/index.ts';
test('rotate 500 interleaved rows with one move', async () => {
  const p = await rowsPlan();
  const rows = Array.from({ length: 500 }, (_, i) => rowProps(p.fields, [], 'items', String(i)));
  const entries = [
    ...rows.map((f) => ({ key: f.identity.name, value: f.identity.value })),
    ...rows.map((f) => ({ key: f.name('qty'), value: '1' })),
  ];
  const a = { entries, revision: 'x' };
  const b = { ...a, entries: applyPatch(p, a, 'x', [{ op: 'move', name: 'items', row: '0' }]) };
  const result = diffSnapshots(p, a, b);
  if (result.kind !== 'patch') throw Error(result.kind);
  expect(result.changes).toEqual([{ op: 'move', name: 'items', row: '0' }]);
  expect(b.entries.at(-2)?.value).toBe('0');
});
