import { test, expect } from 'bun:test';
import { rowsPlan } from './v24.test.ts';
import { rowProps, reconcileSnapshots, applyPatch } from '../../src/v2/index.ts';
test('large rotated reconciliations retain row identity and ordering', async () => {
  const plan = await rowsPlan();
  const entries = Array.from({ length: 2000 }, (_, i) => ({
    key: rowProps(plan.fields, [], 'items', String(i)).identity.name,
    value: String(i),
  }));
  const base = { revision: '1', entries },
    remote = { ...base, revision: '2' },
    local = { ...base, entries: [...entries.slice(1), entries[0]!] };
  const r = reconcileSnapshots(plan, base, local, remote);
  if (r.kind !== 'resolved' || r.patch.kind !== 'patch') throw Error('expected patch');
  expect(r.patch.changes).toHaveLength(1);
  expect(applyPatch(plan, remote, '2', r.patch.changes)).toEqual(local.entries);
});
