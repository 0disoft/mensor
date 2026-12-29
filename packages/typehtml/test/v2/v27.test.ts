import { test, expect } from 'bun:test';
import { createRouter, defineForm } from '../../src/v2/index.ts';
import { SqliteIdempotencyStore, sqliteReceipts } from '../../src/adapter/sqlite/idempotency-store.ts';
import { base, hooks, post } from './core.test.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('same database rollback, reconnect, replay and locked authorization', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'th-v2-'));
  const filename = join(dir, 'store.db');
  const graph = await defineForm({ ...base, actions: { save: { ...base.actions.save, requestKey: true } } });
  let count = 0,
    fail = true,
    allowed = true;
  async function attempt(key = 'abcdefghijklmnop') {
    const store = new SqliteIdempotencyStore(filename);
    try {
      const handler = createRouter(graph, {
        ...hooks,
        execute() {
          throw Error('unexpected fallback');
        },
        receipts: sqliteReceipts<{ id: number }>({
          store,
          principalScope: (p) => String(p.id),
          authorize: () => allowed,
          execute(ctx, db) {
            db.exec('CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY); INSERT INTO orders DEFAULT VALUES');
            count = Number(db.query('SELECT count(*) AS n FROM orders').values()[0]![0]);
            if (fail) throw Error('interrupt');
            return { count };
          },
        }),
      });
      return (await handler(post(graph.plans.save!.url, new URLSearchParams('_bc_csrf=csrf&qty=1&_bc_request=' + key))))
        .status;
    } finally {
      store.close();
    }
  }
  try {
    const child = Bun.spawnSync([
      process.execPath,
      '-e',
      `
import {SqliteIdempotencyStore} from './src/adapter/sqlite/idempotency-store.ts'
const db=new SqliteIdempotencyStore(${JSON.stringify(filename)})
db.executeAtomic({scope:'crash',key:'abcdefghijklmnop',inputDigest:'a'.repeat(64),authorize:()=>true,execute(tx){
tx.exec('CREATE TABLE orders(id INTEGER PRIMARY KEY); INSERT INTO orders DEFAULT VALUES')
process.exit(72)
}})
`,
    ]);
    expect(child.exitCode).toBe(72);
    expect(await attempt()).toBe(500);
    fail = false;
    expect(await attempt()).toBe(200);
    expect(count).toBe(1);
    expect(await attempt()).toBe(200);
    expect(count).toBe(1);
    allowed = false;
    expect(await attempt()).toBe(404);
    allowed = true;
    expect(await attempt('qrstuvwxyz123456')).toBe(200);
    expect(count).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('atomic patches compare the locked revision before writing and replay a completed key', async () => {
  const graph = await defineForm({
    ...base,
    actions: { save: { ...base.actions.save, requestKey: true, patch: true } },
  });
  const store = new SqliteIdempotencyStore(':memory:');
  try {
    let revision = '2',
      executions = 0;
    const handler = createRouter(graph, {
      ...hooks,
      snapshot: () => ({ revision: '1', entries: [] }),
      receipts: sqliteReceipts<{ id: number }>({
        store,
        principalScope: (p) => String(p.id),
        authorize: () => true,
        revision: () => revision,
        execute() {
          executions++;
          return { ok: true };
        },
      }),
    });
    const attempt = () =>
      handler(
        post(
          graph.plans.save!.url,
          new URLSearchParams({
            _bc_csrf: 'csrf',
            _bc_revision: '1',
            _bc_request: 'abcdefghijklmnop',
            _bc_patch: JSON.stringify([{ op: 'set', name: 'qty', values: ['2'] }]),
          }),
        ),
      );
    const denied = await attempt();
    expect(denied.status).toBe(409);
    expect(denied.headers.get('TypeHTML-Conflict')).toBe('REVISION_CONFLICT');
    expect(executions).toBe(0);
    revision = '1';
    expect((await attempt()).status).toBe(200);
    revision = '2';
    expect((await attempt()).status).toBe(200);
    expect(executions).toBe(1);
  } finally {
    store.close();
  }
});
