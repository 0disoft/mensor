import { test, expect } from 'bun:test';
import { createSubmissionController } from '../../src/v2/browser.ts';
test('controller subscriptions end on dispose', async () => {
  const c = createSubmissionController();
  const states: string[] = [];
  c.subscribe(() => states.push(c.getSnapshot().status));
  await c.run(() => ({ status: 'success', revision: 'r', location: '/' }));
  expect(states).toEqual(['submitting', 'complete']);
  c.dispose();
  await expect(
    c.run(() => {
      throw Error();
    }),
  ).rejects.toThrow('disposed');
});
