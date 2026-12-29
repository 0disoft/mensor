import { test, expect } from 'bun:test';
import { defineForm, inspectPatch } from '../../src/v2/index.ts';
import { base } from './core.test.ts';
test('exact and minimum transport diagnostics do not expose tokens', async () => {
  const plan = (
    await defineForm({
      ...base,
      actions: { save: { ...base.actions.save, patch: true, limits: { maxValueBytes: 80 } } },
    })
  ).plans.save!;
  const a = { revision: '1', entries: [] },
    b = { revision: '1', entries: [{ key: 'qty', value: '2' }] };
  expect(inspectPatch(plan, a, b)).toMatchObject({ ok: true, exact: false });
  expect(inspectPatch(plan, a, b, { csrfToken: 'hello' })).toMatchObject({ ok: true, exact: true });
  expect(inspectPatch(plan, a, b, { csrfToken: 'x'.repeat(81) })).toMatchObject({
    ok: false,
    reason: 'VALUE_TOO_LARGE',
    field: '_bc_csrf',
    actual: 81,
    limit: 80,
  });
});
