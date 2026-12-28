import { expect, test } from 'bun:test';
import { postgresReceipts, type PgTransaction } from '../../src/adapter/postgres-receipts.ts';
import { createRouter, defineForm } from '../../src/v2/index.ts';
import { base, hooks, post } from './core.test.ts';

test('PostgreSQL receipt cancellation stops the next operation and rejects the transaction', async () => {
  const graph = await defineForm({ ...base, actions: { save: { ...base.actions.save, requestKey: true } } });
  const steps = ['lock', 'authorize', 'read', 'execute', 'insert'];
  for (const phase of steps) {
    const controller = new AbortController();
    const reason = new Error('cancelled during ' + phase);
    const calls: string[] = [];
    const errors: unknown[] = [];
    function step(name: string) {
      calls.push(name);
      if (name === phase) controller.abort(reason);
    }
    const receipts = postgresReceipts<{ id: number }>({
      principalScope: () => 'p',
      async transaction<T>(work: (tx: PgTransaction) => Promise<T>) {
        try {
          const receipt = await work({
            async query(sql) {
              step(sql.includes('advisory') ? 'lock' : sql.startsWith('INSERT') ? 'insert' : 'read');
              return { rows: [] };
            },
          });
          step('commit');
          return receipt;
        } catch (error) {
          step('rollback');
          errors.push(error);
          throw error;
        }
      },
      authorize: () => { step('authorize'); return true; },
      execute: () => { step('execute'); return {}; },
    });
    const handler = createRouter(graph, { ...hooks, receipts });
    const request = post(graph.plans.save!.url, new URLSearchParams('_bc_csrf=csrf&_bc_request=abcdefghijklmnop&qty=3'));
    const response = await handler(new Request(request, { signal: controller.signal }));
    expect(response.status).toBe(500);
    expect(calls).toEqual([...steps.slice(0, steps.indexOf(phase) + 1), 'rollback']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBe(reason);
  }
});
