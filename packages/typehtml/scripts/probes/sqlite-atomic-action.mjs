import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { bindContractAction, createContractFormRouter, defineFormContract } from '@0disoft/typehtml/v1';
import { registerSqliteAtomicAction, SqliteIdempotencyStore } from '@0disoft/typehtml/sqlite/idempotency';

const directory = await mkdtemp(join(process.cwd(), '.typehtml-sqlite-action-'));
const file = join(directory, 'purchases.sqlite');
const origin = 'https://purchase.invalid';
const contract = defineFormContract({
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'buy', protocol: { requestKey: 'required' },
  fields: { product: { type: 'string', required: true } },
  actions: { buy: { label: 'Buy', path: '/purchase', output: {
    type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'integer' } },
  } } },
});
const form = bindContractAction(contract, 'buy', { validateDecoded: input => ({ value: input }) });
function router(store) {
  return createContractFormRouter(contract, {
    allowedOrigins: [origin], authenticate: () => ({ id: 'buyer' }), csrfToken: () => 'synthetic-csrf',
  }, action => ({
    buy: registerSqliteAtomicAction(action, form, {
      idempotency: { store, principalScope: principal => principal.id },
      authorize: ({ principal }, tx) => tx.query('SELECT 1 FROM permissions WHERE buyer = ?').get(principal.id) !== null,
      execute({ input }, tx) {
        assert.ok(tx.inTransaction);
        return tx.query('INSERT INTO purchases (product) VALUES (?) RETURNING id AS receipt').get(input.product);
      },
      project: receipt => receipt,
      success: ({ receipt }) => ({ location: '/receipt/' + receipt }),
    }),
  }));
}
const request = () => new Request(origin + '/purchase', { method: 'POST', headers: { Origin: origin },
  body: new URLSearchParams({ product: 'paper', _bc_csrf: 'synthetic-csrf', _bc_request: 'purchase-key-001' }),
});
let writer;
let reader;
let peer;
let reopened;
try {
  writer = new SqliteIdempotencyStore(file);
  reader = new Database(file, { strict: true });
  reader.exec(`CREATE TABLE purchases (id INTEGER PRIMARY KEY, product TEXT NOT NULL) STRICT;
    CREATE TABLE permissions (buyer TEXT PRIMARY KEY) STRICT;
    INSERT INTO permissions VALUES ('buyer');
    CREATE TRIGGER reject_receipt BEFORE UPDATE OF state ON typehtml_idempotency
    WHEN NEW.state = 'complete' BEGIN SELECT RAISE(IGNORE); END;`);
  const post = router(writer);
  assert.equal((await post(request())).status, 503);
  assert.deepEqual(reader.query('SELECT id FROM purchases').all(), []);
  assert.deepEqual(reader.query('SELECT state FROM typehtml_idempotency').all(), []);
  reader.exec('DROP TRIGGER reject_receipt');
  peer = new SqliteIdempotencyStore(file);
  const responses = await Promise.all([post(request()), router(peer)(request())]);
  for (const response of responses) {
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/receipt/1');
  }
  peer.close(); peer = undefined;
  writer.close(); writer = undefined;

  reopened = new SqliteIdempotencyStore(file);
  const replay = router(reopened);
  reader.exec('DELETE FROM permissions');
  assert.equal((await replay(request())).status, 404);
  reader.exec("INSERT INTO permissions VALUES ('buyer')");
  assert.equal((await replay(request())).headers.get('location'), '/receipt/1');
  assert.deepEqual(reader.query('SELECT product FROM purchases').all(), [{ product: 'paper' }]);
  console.log(JSON.stringify({ passed: true }));
} finally {
  reopened?.close(); peer?.close(); reader?.close(); writer?.close();
  await rm(directory, { recursive: true, force: true });
}
