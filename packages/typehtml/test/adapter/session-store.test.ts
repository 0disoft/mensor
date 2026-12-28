import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBoundaryContract } from '../../src/contract/load.ts';
import { SqliteOrderStore } from '../../src/adapter/sqlite/order-store.ts';
import { SqliteIdempotencyStore } from '../../src/adapter/sqlite/idempotency-store.ts';
import { SqliteCredentialStore, SqliteSessionStore } from '../../src/adapter/sqlite/session-store.ts';
import { createOrderApp } from '../../src/adapter/hono/order-app.ts';
import { createOrderBindings } from '../../src/runtime/order-bindings.ts';
import { OrderCoordinator } from '../../src/runtime/order-coordinator.ts';
import type { Principal, Product } from '../../src/runtime/order.ts';

const CONTRACT = join(import.meta.dir, '../../docs/design/v0.5/examples/order.boundary.json');
const principal: Principal = { tenantId: 'tenant_1', subjectId: 'subject_1', sessionId: '' };
const product: Product = {
  id: 'p_100',
  tenantId: 'tenant_1',
  name: 'Session product',
  revision: 7,
  active: true,
  priceMinor: 12000,
  currency: 'KRW',
};
const temporary: string[] = [];

afterEach(async () => {
  for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function databasePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-session-'));
  temporary.push(directory);
  return join(directory, 'app.sqlite');
}

describe('SQLite sessions and credentials', () => {
  it.each([
    ['sessions', SqliteSessionStore], ['credentials', SqliteCredentialStore],
    ['orders', SqliteOrderStore], ['idempotency', SqliteIdempotencyStore],
  ] as const)('creates the %s file and its WAL sidecars with private POSIX permissions', async (_name, Store) => {
    const filename = await databasePath();
    const store = new Store(filename);
    try {
      const modes = await Promise.all(['', '-wal', '-shm'].map(async suffix => (await stat(filename + suffix)).mode));
      if (process.platform !== 'win32') expect(modes.map(mode => mode & 0o077)).toEqual([0, 0, 0]);
      else expect(modes).toHaveLength(3);
    } finally { store.close(); }
  });

  it('preserves explicitly provisioned POSIX permissions on an existing database', async () => {
    const filename = await databasePath();
    const initial = new SqliteSessionStore(filename);
    initial.close();
    if (process.platform !== 'win32') await chmod(filename, 0o640);
    const mode = (await stat(filename)).mode;
    const reopened = new SqliteSessionStore(filename);
    try { expect((await stat(filename)).mode).toBe(mode); }
    finally { reopened.close(); }
  });

  it.each([
    ['sessions', SqliteSessionStore],
    ['credentials', SqliteCredentialStore],
  ] as const)('closes unowned %s connections when startup is blocked by another connection', async (_name, Store) => {
    const filename = await databasePath();
    const blocker = new Database(filename, { strict: true });
    const opened: Database[] = [];
    let healthy: SqliteSessionStore | SqliteCredentialStore | undefined;
    const originalExec = Database.prototype.exec;
    try {
      blocker.exec('BEGIN EXCLUSIVE');
      const observed = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, sql: string) {
        if (this !== blocker && !opened.includes(this)) opened.push(this);
        return originalExec.call(this, sql);
      });
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          expect(() => new Store(filename)).toThrow('database is locked');
        }
      } finally { observed.mockRestore(); }
      blocker.exec('ROLLBACK');
      expect(opened).toHaveLength(2);
      for (const connection of opened) expect(() => connection.query('SELECT 1').get()).toThrow('closed');
      healthy = new Store(filename);
      if (healthy instanceof SqliteSessionStore) {
        const session = healthy.create(principal);
        expect(healthy.get(session.id)?.csrfToken).toBe(session.csrfToken);
      } else {
        await healthy.seed('tenant_1', 'subject_1', 'correct horse');
        expect((await healthy.verify('tenant_1', 'subject_1', 'correct horse'))?.subjectId).toBe('subject_1');
      }
    } finally {
      healthy?.close();
      for (const connection of opened) connection.close(true);
      if (blocker.inTransaction) blocker.exec('ROLLBACK');
      blocker.close();
    }
  }, 10_000);

  it('closes the session connection after schema initialization fails', async () => {
    const filename = await databasePath();
    const schema = new Database(filename, { strict: true });
    try { schema.exec('CREATE TABLE auth_sessions (token_hash TEXT PRIMARY KEY)'); }
    finally { schema.close(); }
    const opened: Database[] = [];
    const originalExec = Database.prototype.exec;
    const observed = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, sql: string) {
      if (!opened.includes(this)) opened.push(this);
      return originalExec.call(this, sql);
    });
    try {
      expect(() => new SqliteSessionStore(filename)).toThrow('no such column');
      expect(opened).toHaveLength(1);
      expect(() => opened[0]!.query('SELECT 1').get()).toThrow('closed');
    } finally {
      observed.mockRestore();
      for (const connection of opened) connection.close(true);
    }
  });

  it('rolls back session rotation if issuing the replacement fails', async () => {
    const sessions = new SqliteSessionStore(await databasePath());
    const original = sessions.create(principal);
    const failure = spyOn(sessions, 'create').mockImplementation(() => { throw new Error('session write failed'); });
    try {
      expect(() => sessions.rotate(original.id)).toThrow('session write failed');
      expect(sessions.get(original.id)?.csrfToken).toBe(original.csrfToken);
    } finally {
      failure.mockRestore();
      sessions.close();
    }
  });

  it.each(['GET', 'POST'] as const)('rolls back failed %s login replacement before issuing a cookie', async (method) => {
    const filename = await databasePath();
    const loaded = await loadBoundaryContract(CONTRACT);
    const order = new SqliteOrderStore(':memory:');
    const sessions = new SqliteSessionStore(filename);
    const database = new Database(filename, { strict: true });
    try {
      const old = sessions.create(principal);
      const authenticated = { ...principal, subjectId: 'new-subject' };
      const app = createOrderApp({ loaded, sessions, allowedOrigins: ['http://app.test'],
        coordinator: new OrderCoordinator({ loaded, bindings: createOrderBindings(), storage: order }),
        demo: { principal, productId: 'p_100' },
        credentials: method === 'POST' ? { verify: async () => authenticated } : undefined,
      });
      const login = () => app.request('/login', { method,
        headers: { cookie: `bc_session=${old.id}`, accept: 'text/html', origin: 'http://app.test',
          'content-type': 'application/x-www-form-urlencoded' },
        ...(method === 'POST' ? { body: new URLSearchParams({ tenantId: 'tenant_1', subjectId: 'new-subject', password: 'fixture' }) } : {}),
      });
      const count = database.query('SELECT count(*) AS total FROM auth_sessions');
      for (const operation of ['DELETE', 'INSERT'] as const) {
        database.exec(`CREATE TRIGGER fail_session_write BEFORE ${operation} ON auth_sessions
          BEGIN SELECT RAISE(ABORT, 'session write failed'); END`);
        const failure = await login();
        expect(failure.status).toBe(500);
        expect(failure.headers.get('set-cookie')).toBeNull();
        expect(count.get()).toEqual({ total: 1 });
        expect(sessions.get(old.id)).toEqual(old);
        database.exec('DROP TRIGGER fail_session_write');
      }
      const success = await login();
      expect(success.status).toBe(303);
      const id = success.headers.get('set-cookie')?.match(/^bc_session=([^;]+)/)?.[1];
      expect(id).toBeDefined();
      expect(sessions.get(id!)?.principal.subjectId).toBe(method === 'POST' ? authenticated.subjectId : principal.subjectId);
      expect(sessions.get(old.id)).toBeNull();
      expect(count.get()).toEqual({ total: 1 });
    } finally {
      database.close();
      sessions.close();
      order.close();
    }
  });

  it('rejects credentials revoked while password verification is in flight', async () => {
    const credentials = new SqliteCredentialStore(await databasePath());
    await credentials.seed('tenant_1', 'subject_1', 'correct horse');
    let finish!: (matches: boolean) => void;
    const verification = new Promise<boolean>((resolve) => { finish = resolve; });
    const password = spyOn(Bun.password, 'verify').mockImplementation(() => verification);
    try {
      const pending = credentials.verify('tenant_1', 'subject_1', 'correct horse');
      await credentials.seed('tenant_1', 'subject_1', 'correct horse', false);
      finish(true);
      await expect(pending).resolves.toBeNull();
    } finally {
      password.mockRestore();
      credentials.close();
    }
  });

  it('verifies missing and inactive credentials with the same Argon2id work parameters and rejects them', async () => {
    const credentials = new SqliteCredentialStore(':memory:');
    const password = spyOn(Bun.password, 'verify');
    try {
      await credentials.seed('tenant_1', 'active', 'example-password');
      await credentials.seed('tenant_1', 'inactive', 'example-password', false);
      expect(await credentials.verify('tenant_1', 'active', 'incorrect')).toBeNull();
      expect(await credentials.verify('tenant_1', 'missing', 'incorrect')).toBeNull();
      expect(await credentials.verify('tenant_1', 'inactive', 'incorrect')).toBeNull();
      expect(password).toHaveBeenCalledTimes(3);
      const hashes = password.mock.calls.map(([, hash]) => String(hash));
      expect(hashes[1]).toBe(hashes[2]);
      expect(hashes[1]).not.toBe(hashes[0]);
      expect(hashes.map(hash => hash.split('$').slice(1, 4))).toEqual(
        Array.from({ length: 3 }, () => ['argon2id', 'v=19', 'm=65536,t=2,p=1']),
      );

      password.mockResolvedValueOnce(true);
      expect(await credentials.verify('tenant_1', 'missing', 'example-password')).toBeNull();
    } finally {
      password.mockRestore();
      credentials.close();
    }
  });

  it('shares a session and CSRF token across two instances', async () => {
    const path = await databasePath();
    const a = new SqliteSessionStore(path);
    const b = new SqliteSessionStore(path);
    const created = a.create(principal);
    const seen = b.get(created.id);
    expect(seen?.principal).toEqual({ ...principal, sessionId: created.id });
    expect(seen?.csrfToken).toBe(created.csrfToken);

    const rotated = a.rotate(created.id);
    expect(rotated).not.toBeNull();
    expect(b.get(created.id)).toBeNull();
    expect(b.get(rotated!.id)?.principal.subjectId).toBe('subject_1');
    a.close();
    b.close();
  });

  it('expires sessions and verifies password hashes', async () => {
    const path = await databasePath();
    let now = 1_000_000;
    const sessions = new SqliteSessionStore(path, { ttlSeconds: 60, now: () => now });
    const created = sessions.create(principal);
    now += 61_000;
    expect(sessions.get(created.id)).toBeNull();
    sessions.close();

    const credentials = new SqliteCredentialStore(path);
    await credentials.seed('tenant_1', 'subject_1', 'correct horse');
    expect(await credentials.verify('tenant_1', 'subject_1', 'wrong')).toBeNull();
    expect((await credentials.verify('tenant_1', 'subject_1', 'correct horse'))?.subjectId).toBe('subject_1');
    await credentials.seed('tenant_1', 'subject_1', 'correct horse', false);
    expect(await credentials.verify('tenant_1', 'subject_1', 'correct horse')).toBeNull();
    credentials.close();
  });

  it('logs in on one app instance and submits through another', async () => {
    const path = await databasePath();
    const order = new SqliteOrderStore(path);
    order.seedMembership('tenant_1', 'subject_1', true);
    order.seedProduct(product);
    const loaded = await loadBoundaryContract(CONTRACT);
    const coordinator = new OrderCoordinator({
      loaded,
      bindings: createOrderBindings(),
      storage: order,
      now: () => 1_000_000,
    });
    const sessionsA = new SqliteSessionStore(path);
    const sessionsB = new SqliteSessionStore(path);
    const credentialsA = new SqliteCredentialStore(path);
    await credentialsA.seed('tenant_1', 'subject_1', 'correct horse');
    credentialsA.close();
    const credentialsB = new SqliteCredentialStore(path);

    const appA = createOrderApp({
      loaded,
      coordinator,
      sessions: sessionsA,
      credentials: credentialsB,
      allowedOrigins: ['http://a.test'],
      demo: { principal, productId: 'p_100' },
    });
    const appB = createOrderApp({
      loaded,
      coordinator,
      sessions: sessionsB,
      credentials: credentialsB,
      allowedOrigins: ['http://b.test'],
      demo: { principal, productId: 'p_100' },
    });

    const loginPage = await appA.request('/login', { headers: { accept: 'text/html' } });
    expect(loginPage.status).toBe(200);
    expect(await loginPage.text()).toContain('name="password"');

    const login = await appA.request('/login', {
      method: 'POST',
      headers: { origin: 'http://a.test', accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ tenantId: 'tenant_1', subjectId: 'subject_1', password: 'correct horse' }).toString(),
    });
    expect(login.status).toBe(303);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;

    const start = await appB.request('/orders/new?productId=p_100', { headers: { cookie, accept: 'text/html' } });
    expect(start.status).toBe(200);
    const csrf = (await start.text()).match(/name="_bc_csrf" value="([^"]+)"/)?.[1];
    expect(csrf).toBeTruthy();

    const begin = await appB.request('/actions/orders/begin-draft', {
      method: 'POST',
      headers: {
        cookie,
        origin: 'http://b.test',
        accept: 'text/html',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ _bc_csrf: csrf!, productId: 'p_100' }).toString(),
    });
    expect(begin.status).toBe(303);

    const logout = await appA.request('/logout', {
      method: 'POST',
      headers: { cookie, origin: 'http://a.test', accept: 'text/html' },
    });
    expect(logout.status).toBe(303);
    const after = await appB.request('/orders/new?productId=p_100', { headers: { cookie, accept: 'text/html' } });
    expect(after.status).toBe(401);

    sessionsA.close();
    sessionsB.close();
    credentialsB.close();
    order.close();
  });
});
