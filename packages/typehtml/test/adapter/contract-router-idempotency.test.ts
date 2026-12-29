import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { registerSqliteAtomicAction, SqliteIdempotencyStore } from '../../src/adapter/sqlite/idempotency-store.ts';
import { bindContractAction, createContractFormRouter, createTemporaryUploadStore, defineFormContract, type FormContext, type UploadedFile } from '../../src/index.ts';

const origin = 'https://purchases.invalid';
const key = 'checkout-request-001';
const token = 'csrf-token';
const action = { path: '/purchase', label: 'Save', output: {
  type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'integer' } },
} } as const;
const definition = {
  format: 'typehtml-form/2', primaryActionId: 'save', formId: 'purchase',
  fields: { product: { type: 'string', required: true } },
  protocol: { requestKey: 'required' },
  actions: { save: action, preview: action },
} as const;

function postRequest(name = 'paper', actionId = 'save', user = 'buyer', requestKey: string | null = key) {
  const body = new URLSearchParams({ product: name, _bc_action: actionId, _bc_csrf: token });
  if (requestKey !== null) body.set('_bc_request', requestKey);
  return new Request(origin + action.path, { method: 'POST', body, headers: { Origin: origin, 'x-user': user } });
}

const common = {
  allowedOrigins: [origin], csrfToken: () => token,
  authenticate: (request: Request) => ({ id: request.headers.get('x-user')! }),
};
type Context = FormContext<{ product: string }, { id: string }>;

function router(store: SqliteIdempotencyStore, execute: (context: Context) => Promise<{ receipt: number }>,
  authorized: () => boolean, formId: string = definition.formId) {
  const form = defineFormContract({ ...definition, formId });
  const validators = {
    validateDecoded: ({ product }: { readonly product: string }) => ({ value: { product: product.trim() } }),
  };
  return createContractFormRouter(form, common, bind => {
    const register = (id: 'save' | 'preview') => bind(bindContractAction(form, id, validators), {
      authorize: authorized, execute, project: result => result,
      success: ({ receipt }) => ({ location: '/receipt/' + receipt }),
      idempotency: { store, principalScope: principal => principal.id },
    });
    return { save: register('save'), preview: register('preview') };
  });
}

test('SQLite router replays a dropped response across instances and prevents concurrent duplicate effects', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-router-idempotency-'));
  const file = join(directory, 'purchases.sqlite');
  const database = new Database(file, { strict: true });
  const writer = new SqliteIdempotencyStore(file);
  const peer = new SqliteIdempotencyStore(file);
  const started = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  let permitted = true;
  let first: Promise<Response> | undefined;
  let reconnected: SqliteIdempotencyStore | undefined;
  try {
    database.exec('CREATE TABLE purchases (id INTEGER PRIMARY KEY, product TEXT NOT NULL) STRICT');
    const execute = async ({ input, signal }: Context) => {
      signal?.throwIfAborted();
      started.resolve();
      await unblock.promise;
      signal?.throwIfAborted();
      const result = database.query<{ id: number }, [string]>('INSERT INTO purchases (product) VALUES (?) RETURNING id').get(input.product);
      if (result === null) throw new Error('no purchase receipt was created');
      return { receipt: result.id };
    };
    const initial = router(writer, execute, () => permitted);
    const concurrent = router(peer, execute, () => permitted);
    first = initial(postRequest(' paper '));
    await Promise.race([started.promise, first.then(response => { throw new Error('action did not start: ' + response.status); })]);
    const pending = await concurrent(postRequest());
    expect(pending.status).toBe(409);
    expect(await pending.text()).toContain('IDEMPOTENCY_BUSY');
    unblock.resolve();
    // Simulate a caller that never receives the first response.
    expect((await first).status).toBe(303);

    reconnected = new SqliteIdempotencyStore(file);
    const replay = router(reconnected, execute, () => permitted);
    const repeated = await replay(postRequest());
    expect(repeated.status).toBe(303);
    expect(repeated.headers.get('location')).toBe('/receipt/1');
    const conflict = await replay(postRequest('stapler'));
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).toContain('IDEMPOTENCY_CONFLICT');
    permitted = false;
    expect((await replay(postRequest())).status).toBe(404);
    permitted = true;
    expect((await replay(postRequest())).headers.get('location')).toBe('/receipt/1');
    expect(database.query('SELECT product FROM purchases').all()).toEqual([{ product: 'paper' }]);

    expect((await replay(postRequest('stapler', 'preview'))).headers.get('location')).toBe('/receipt/2');
    expect((await replay(postRequest('stapler', 'save', 'another-buyer'))).headers.get('location')).toBe('/receipt/3');
    expect((await router(reconnected, execute, () => permitted, 'another.form')(postRequest('stapler'))).headers.get('location')).toBe('/receipt/4');
    expect((await replay(postRequest('stapler', 'save', 'buyer', null))).status).toBe(400);
    expect(database.query('SELECT product FROM purchases ORDER BY id').all()).toEqual([
      { product: 'paper' }, { product: 'stapler' }, { product: 'stapler' }, { product: 'stapler' },
    ]);
  } finally {
    unblock.resolve();
    await first?.catch(() => {});
    reconnected?.close();
    peer.close();
    writer.close();
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('an action with durable replay requires request keys in its canonical declaration', () => {
  const { protocol: _protocol, ...unkeyed } = definition;
  const form = defineFormContract(unkeyed);
  const bound = bindContractAction(form, 'save', { validateDecoded: input => ({ value: input }) });
  const store = new SqliteIdempotencyStore(':memory:');
  try {
    expect(() => createContractFormRouter(form, common, bind => {
      const save = bind(bound, {
        authorize: () => true, execute: () => ({ receipt: 1 }), project: result => result,
        success: () => ({ location: '/done' }), idempotency: { store, principalScope: principal => principal.id },
      });
      return { save, preview: save };
    })).toThrow('require a declared request key');
  } finally {
    store.close();
  }
});

test('replays identical uploaded bytes across connections and conflicts on changed bytes with the same metadata', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-router-upload-key-'));
  const filename = join(directory, 'purchases.sqlite');
  const uploadDirectory = join(directory, 'uploads');
  const database = new Database(filename, { strict: true });
  const first = new SqliteIdempotencyStore(filename);
  let reopened: SqliteIdempotencyStore | undefined;
  try {
    database.exec('CREATE TABLE purchases (id INTEGER PRIMARY KEY, invoice BLOB NOT NULL) STRICT');
    const contract = defineFormContract({ ...definition, actions: { save: action }, multipart: {}, uploads: { invoice: { required: true } } });
    const bound = bindContractAction(contract, 'save', { input: z.object({ product: z.string(),
      invoice: z.custom<UploadedFile>(value => typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'typehtml-upload/1'),
    }).transform(async ({ product, invoice }) => {
      const bytes = await new Response(invoice.stream()).arrayBuffer();
      return { product, invoice, digest: createHash('sha256').update(Buffer.from(bytes)).digest('hex') };
    }) });
    const observed: UploadedFile[] = [];
    const uploadStore = createTemporaryUploadStore({ directory: uploadDirectory });
    const createRoute = (store: SqliteIdempotencyStore) => createContractFormRouter(contract, { ...common, uploadStore }, register => ({
      save: register<typeof bound.input, typeof bound.output, { receipt: number }>(bound, {
        authorize({ input }) { observed.push(input.invoice); return true; },
        async execute({ input }) {
          const bytes = new Uint8Array(await new Response(input.invoice.stream()).arrayBuffer());
          const row = database.query<{ receipt: number }, [Uint8Array]>('INSERT INTO purchases (invoice) VALUES (?) RETURNING id AS receipt').get(bytes);
          if (row === null) throw new Error('no upload receipt was created');
          return { receipt: row.receipt };
        },
        project: result => result, success: ({ receipt }) => ({ location: '/receipt/' + receipt }),
        idempotency: { store, principalScope: principal => principal.id, identifyInput: ({ product, digest }) => ({ product, digest }) },
      }),
    }));
    const post = (bytes: number[]) => {
      const body = new FormData();
      body.set('_bc_csrf', token);
      body.set('_bc_request', key);
      body.set('product', 'paper');
      body.set('invoice', new Blob([Uint8Array.from(bytes)], { type: 'application/octet-stream' }), 'invoice.bin');
      return new Request(origin + action.path, { method: 'POST', body, headers: { Origin: origin, 'x-user': 'buyer' } });
    };
    const bytes = [0, 255, 8];
    const original = await createRoute(first)(post(bytes));
    expect(original.status).toBe(303);
    expect(original.headers.get('location')).toBe('/receipt/1');
    expect(await readdir(uploadDirectory)).toEqual([]);
    first.close();

    reopened = new SqliteIdempotencyStore(filename);
    const route = createRoute(reopened);
    const replay = await route(post(bytes));
    expect(replay.status).toBe(303);
    expect(replay.headers.get('location')).toBe('/receipt/1');
    expect(await readdir(uploadDirectory)).toEqual([]);

    const conflict = await route(post([0, 254, 8]));
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).toContain('IDEMPOTENCY_CONFLICT');
    expect(database.query('SELECT id, hex(invoice) AS bytes FROM purchases').all()).toEqual([{ id: 1, bytes: '00FF08' }]);
    expect(observed.map(({ name, type, size }) => [name, type, size])).toEqual(Array.from({ length: 3 }, () => ['invoice.bin', 'application/octet-stream', 3]));
    for (const file of observed) expect(() => file.stream()).toThrow('lifetime');
    expect(await readdir(uploadDirectory)).toEqual([]);
  } finally {
    first.close();
    reopened?.close();
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

function insertPurchase(db: Database, product: string) {
  const row = db.query<{ id: number }, [string]>('INSERT INTO purchases (product) VALUES (?) RETURNING id').get(product);
  if (row === null) throw new Error('no purchase receipt was created');
  return { receipt: row.id };
}

function atomicRouter(store: SqliteIdempotencyStore, onExecute?: (context: Context) => void) {
  const contract = defineFormContract(definition);
  return createContractFormRouter(contract, common, bind => {
    const register = (id: 'save' | 'preview') => registerSqliteAtomicAction(bind, bindContractAction(contract, id, {
      validateDecoded: ({ product }) => ({ value: { product: product.trim() } }),
    }), {
      idempotency: { store, principalScope: principal => principal.id },
      authorize({ principal }, db) {
        expect(db.inTransaction).toBe(true);
        return db.query('SELECT 1 FROM buyers WHERE id = ?').get(principal.id) !== null;
      },
      execute(context, db) {
        expect(db.inTransaction).toBe(true);
        expect(context.signal).toBe(context.request.signal);
        const receipt = insertPurchase(db, context.input.product);
        onExecute?.(context);
        return receipt;
      },
      project: result => result,
      success: ({ receipt }) => ({ location: '/receipt/' + receipt }),
    });
    return { save: register('save'), preview: register('preview') };
  });
}

test('atomic router rolls back failed receipt completion and reauthorizes after reconnect', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-router-atomic-'));
  const file = join(directory, 'purchases.sqlite');
  const store = new SqliteIdempotencyStore(file);
  const reader = new Database(file, { strict: true });
  let reopened: SqliteIdempotencyStore | undefined;
  let effects = 0;
  try {
    reader.exec(`CREATE TABLE purchases (id INTEGER PRIMARY KEY, product TEXT NOT NULL) STRICT;
      CREATE TABLE buyers (id TEXT PRIMARY KEY) STRICT;
      INSERT INTO buyers VALUES ('buyer');
      CREATE TRIGGER refuse_completion BEFORE UPDATE OF state ON typehtml_idempotency
      WHEN NEW.state = 'complete' BEGIN SELECT RAISE(IGNORE); END;`);
    const post = atomicRouter(store, () => { effects++; });
    const failed = await post(postRequest(' paper '));
    expect(failed.status).toBe(503);
    expect(await failed.text()).toContain('IDEMPOTENCY_COMPLETION_UNCERTAIN');
    expect(reader.query('SELECT product FROM purchases').all()).toEqual([]);
    expect(reader.query('SELECT state FROM typehtml_idempotency').all()).toEqual([]);

    reader.exec('DROP TRIGGER refuse_completion');
    const first = await post(postRequest(' paper '));
    expect(first.status).toBe(303);
    expect(first.headers.get('typehtml-action')).toBe('save');
    expect(first.headers.get('location')).toBe('/receipt/1');
    expect(effects).toBe(2);
    reopened = new SqliteIdempotencyStore(file);
    const replay = atomicRouter(reopened, () => { throw new Error('the replay must not execute'); });
    reader.exec("DELETE FROM buyers WHERE id = 'buyer'");
    expect((await replay(postRequest())).status).toBe(404);
    reader.exec("INSERT INTO buyers VALUES ('buyer')");
    expect((await replay(postRequest())).headers.get('location')).toBe('/receipt/1');
    const conflict = await replay(postRequest('stapler'));
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).toContain('IDEMPOTENCY_CONFLICT');
    expect((await replay(postRequest('paper', 'save', 'buyer', null))).status).toBe(400);
    expect(reader.query('SELECT product FROM purchases').all()).toEqual([{ product: 'paper' }]);
    expect(reader.query('SELECT state, outcome_json FROM typehtml_idempotency').all())
      .toEqual([{ state: 'complete', outcome_json: '{"receipt":1}' }]);
  } finally {
    reopened?.close(); reader.close(); store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('atomic and generic router registrations share completed receipts and uncertain keys', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-router-atomic-migration-'));
  const file = join(directory, 'purchases.sqlite');
  const genericStore = new SqliteIdempotencyStore(file);
  const atomicStore = new SqliteIdempotencyStore(file);
  const reader = new Database(file, { strict: true });
  const secondKey = 'checkout-request-002';
  const uncertainKey = 'checkout-request-003';
  try {
    reader.exec(`CREATE TABLE purchases (id INTEGER PRIMARY KEY, product TEXT NOT NULL) STRICT;
      CREATE TABLE buyers (id TEXT PRIMARY KEY) STRICT;
      INSERT INTO buyers VALUES ('buyer');`);
    const generic = router(genericStore, async ({ input }) => {
      if (input.product === 'uncertain') throw new Error('generic operation could not confirm its result');
      return insertPurchase(reader, input.product);
    }, () => true);
    const atomic = atomicRouter(atomicStore);
    expect((await generic(postRequest(' paper '))).headers.get('location')).toBe('/receipt/1');
    expect((await atomic(postRequest())).headers.get('location')).toBe('/receipt/1');
    expect((await atomic(postRequest(' pen ', 'save', 'buyer', secondKey))).headers.get('location')).toBe('/receipt/2');
    expect((await generic(postRequest('pen', 'save', 'buyer', secondKey))).headers.get('location')).toBe('/receipt/2');
    expect((await generic(postRequest('uncertain', 'save', 'buyer', uncertainKey))).status).toBe(500);
    const blocked = await atomic(postRequest('uncertain', 'save', 'buyer', uncertainKey));
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toContain('IDEMPOTENCY_UNKNOWN');
    expect(reader.query('SELECT product FROM purchases ORDER BY id').all()).toEqual([{ product: 'paper' }, { product: 'pen' }]);
  } finally {
    reader.close(); atomicStore.close(); genericStore.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('atomic router rejects unkeyed contracts and asynchronous callbacks at registration', () => {
  const { protocol: _protocol, ...unkeyed } = definition;
  const store = new SqliteIdempotencyStore(':memory:');
  const options = {
    authorize: () => true, execute: () => ({ receipt: 1 }), project: (receipt: { receipt: number }) => receipt,
    success: () => ({ location: '/done' }), idempotency: { store, principalScope: () => 'buyer' },
  };
  const register = (form: ReturnType<typeof defineFormContract<typeof definition | typeof unkeyed>>, callbacks: object) => {
    const bound = bindContractAction(form, 'save', { validateDecoded: input => ({ value: input }) });
    return createContractFormRouter(form, common, bind => {
      const save = Reflect.apply(registerSqliteAtomicAction, undefined, [bind, bound, callbacks]);
      return { save, preview: save };
    });
  };
  try {
    expect(() => register(defineFormContract(unkeyed), options)).toThrow('require a declared request key');
    expect(() => register(defineFormContract(definition), { ...options, authorize: async () => true })).toThrow('must be synchronous');
    expect(() => register(defineFormContract(definition), { ...options, execute: (async () => ({ receipt: 1 })).bind(null) })).toThrow('must be synchronous');
  } finally { store.close(); }
});
