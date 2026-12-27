import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const archive = resolve('artifacts/0disoft-typehtml-' + version + '.tgz');
const root = await mkdtemp(join(tmpdir(), 'typehtml-v3-starter-'));
function run(cwd, command, ...args) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

async function gate(cwd, runtime, cli, before, after) {
  const sdk = await import(pathToFileURL(join(cwd, 'node_modules/@0disoft/typehtml/dist/v3/index.js')).href);
  const old = await sdk.defineForm(before.definition);
  const current = await sdk.defineForm(after.definition);
  assert.notEqual(old.digest, current.digest);
  assert.equal(old.plans.save.url, current.plans.save.url);
  const baseline = { build: 'old', routes: [old.plans.save.url] };
  const candidate = { build: 'current', routes: [current.plans.save.url] };
  const scenarios = { save: ['native', 'success', 'invalid'] };
  const environment = 'isolated-' + runtime;
  const policy = { fixtureDigest: await sdk.hash([scenarios, old.digest, current.digest]), ttlMs: 600000 };
  const records = await sdk.collectEvidence(old, current, { baseline, candidate, scenarios, environment },
    async ({ clientBuild, serverBuild, scenario }) => {
      const client = clientBuild === 'old' ? before : after;
      const server = serverBuild === 'old' ? before : after;
      const { origin, handle } = server;
      const html = await (await handle(new Request(origin))).text();
      const token = html.match(/name="_bc_csrf" value="([^"]+)"/)[1];
      const body = new URLSearchParams({ _bc_csrf: token });
      for (const { identity, control } of client.lines) {
        body.append(identity.name, identity.value);
        body.append(control.name, scenario === 'invalid' && identity.value === 'paper' ? '0' : '2');
      }
      return {
        origin,
        send: target => handle(new Request(origin + target.url, {
          method: 'POST', body, headers: { origin, accept: scenario === 'native' ? 'text/html' : sdk.MEDIA },
        })),
        checkHttp: r => scenario === 'native' && r.status === 303 && r.headers.get('location') === '/received',
        check: r => scenario === 'invalid'
          ? r.status === 'invalid' && r.issues[0].code === 'MINIMUM' &&
            sdk.controlName(r.issues[0].address) === client.lines[1].control.name
          : scenario === 'success' && r.status === 'success' && r.location === '/received',
      };
    }, { ...policy, isolated: true });
  assert.equal(records.length, 12);
  assert.ok(records.every(r => r.status === 'pass'), JSON.stringify(records));
  const fleet = { environment, policy, scenarios, complete: true, clients: ['old', 'current'],
    servers: ['current'], rollback: ['old'],
    builds: [{ ...baseline, graph: before.definition }, { ...candidate, graph: 'form.v3.json' }] };
  await writeFile(join(cwd, 'fleet.json'), JSON.stringify(fleet));
  const assess = async (evidence, code) => {
    await writeFile(join(cwd, 'records.json'), JSON.stringify(evidence));
    const result = spawnSync(runtime, [cli, 'release', 'v3', '--fleet', 'fleet.json', '--evidence', 'records.json'],
      { cwd, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, code, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  };
  assert.equal((await assess(records, 0)).decision, 'READY');
  const partial = await assess(records.filter(r => r.serverBuild !== 'old'), 2);
  assert.equal(partial.rollout.decision, 'READY');
  assert.equal(partial.rollback.decision, 'INCOMPLETE');
}

async function exercise(cwd, runtime) {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const child = spawn(runtime, ['server.mjs'], {
    cwd, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  try {
    const [line] = await Promise.race([
      once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
      closed.then(() => { throw new Error('Server exited before listening'); }),
    ]);
    assert.equal(line.toString().trim(), origin);
    const get = async path => {
      const response = await fetch(origin + path, { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      return response.text();
    };
    const html = await get('/');
    assert.doesNotMatch(html, /<script/i);
    const path = html.match(/<form [^>]*action="([^"]+)"/)[1];
    const controls = markup => new URLSearchParams(Array.from(markup.matchAll(/<input [^>]*name="([^"]+)"[^>]*value="([^"]*)"/g), m => [m[1], m[2]]));
    let body = controls(html);
    const names = [...body.keys()].filter(name => name.endsWith('.q'));
    assert.equal(names.length, 2);
    assert.equal(body.size, 5);
    const post = () => fetch(origin + path, {
      method: 'POST', headers: { origin, accept: 'text/html' }, body, redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    body.set(names[0], '7');
    body.set(names[1], '0');
    const invalid = await post();
    const restored = await invalid.text();
    assert.equal(invalid.status, 422, restored);
    assert.match(restored, /role="alert"/);
    assert.ok(restored.includes('href="#quantity-paper"'));
    assert.ok(!restored.includes('href="#quantity-pens"'));
    assert.ok(restored.includes('aria-describedby="quantity-paper-error"'));
    assert.ok(restored.includes('action="' + path + '"'));
    const retry = controls(restored);
    assert.deepEqual([...retry], [...body]);
    body = retry;
    body.set(names[1], '3');
    const saved = await post();
    assert.equal(saved.status, 303, await saved.text());
    assert.equal(new URL(saved.headers.get('location'), origin).pathname, '/received');
    assert.equal(await get('/received'), 'Request saved. Pens: 7, Paper: 3');
    const receipt = await fetch(origin + '/received', { headers: { accept: 'text/html' } });
    assert.match(receipt.headers.get('content-type'), /^text\/html/);
    const confirmation = await receipt.text();
    assert.ok(confirmation.includes('<dt>Pens</dt><dd>7</dd>'));
    assert.ok(confirmation.includes('<dt>Paper</dt><dd>3</dd>'));
    assert.ok(confirmation.includes('href="/">New request</a>'));
    body.delete('_bc_csrf');
    assert.equal((await post()).status, 403);
    return names;
  } finally {
    child.kill();
    await closed;
  }
}

try {
  await writeFile(join(root, 'package.json'), '{"private":true}');
  run(root, 'bun', 'add', '--ignore-scripts', archive);
  const cli = join(root, 'node_modules/@0disoft/typehtml/dist/cli.js');
  for (const runtime of ['node', 'bun']) {
    const manager = runtime === 'node' ? 'npm' : 'bun';
    const cwd = join(root, runtime);
    const init = JSON.parse(run(root, runtime, cli, 'init', cwd, '--profile', 'v3', '--runtime', runtime,
      '--package-manager', manager, '--package-source', archive, '--with-verify'));
    const execute = ([tool, ...args]) => tool === 'npm' && process.platform === 'win32'
      ? run(cwd, process.execPath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), ...args)
      : run(cwd, tool, ...args);
    const [install, generate, check, verify, dev] = init.nextCommands;
    assert.deepEqual(dev, [manager, 'run', 'dev']);
    execute([...install, '--ignore-scripts', ...(manager === 'npm' ? ['--no-audit', '--no-fund'] : [])]);
    const contract = join(cwd, 'form.v3.json');
    const form = JSON.parse(await readFile(contract, 'utf8'));
    assert.equal(form.fields.items.fields.q.name, 'qty');
    execute(generate);
    execute(check);
    const checkAlias = async alias => {
      const fixture = await readFile(join(cwd, 'generated/index.html'), 'utf8');
      const loose = fixture.replaceAll(' min="1"', '');
      assert.notEqual(loose, fixture);
      await writeFile(join(cwd, 'loose.html'), loose);
      const args = [cli, 'doctor', 'v3', '--contract', contract, '--html', 'loose.html'];
      const plain = JSON.parse(run(cwd, runtime, ...args));
      const { diagnostics, ...report } = JSON.parse(run(cwd, runtime, ...args, '--explain'));
      assert.deepEqual(report, plain);
      assert.ok(diagnostics.length >= 2);
      for (const item of diagnostics) {
        assert.equal(item.kind, 'INTEGER_MIN');
        assert.equal(item.actionId, 'save');
        assert.equal(item.fieldId, 'q');
        assert.equal(item.owner, 'shared/items');
        assert.equal(item.alias, alias);
      }
    };
    assert.deepEqual(verify, [manager, 'run', 'verify']);
    execute(verify);
    const command = [cli, 'verify', 'v3', '--config', 'generated/verify.json', '--environment', 'ci'];
    const serial = JSON.parse(run(cwd, runtime, ...command, '--checkpoint', 'checkpoint.json'));
    const parallel = JSON.parse(run(cwd, runtime, ...command, '--jobs', '4'));
    assert.deepEqual(serial, parallel);
    assert.equal(serial.passed, true);
    assert.deepEqual(serial.projects.flatMap(p => p.executed),
      ['page', 'redirect', 'html-invalid', 'success', 'invalid', 'stale', 'current']);
    const repeat = JSON.parse(run(cwd, runtime, ...command, '--previous', 'checkpoint.json'));
    assert.deepEqual(repeat.projects.map(p => p.reused), serial.projects.map(p => p.executed));
    await checkAlias('qty');
    const names = await exercise(cwd, runtime);
    const app = pathToFileURL(join(cwd, 'app.mjs')).href;
    const before = await import(app + '?before');
    form.fields.items.fields.q.name = 'amount';
    await writeFile(contract, JSON.stringify(form));
    execute(generate);
    execute(check);
    execute(verify);
    const renamed = JSON.parse(run(cwd, runtime, ...command, '--previous', 'checkpoint.json'));
    assert.deepEqual(renamed.projects.flatMap(p => p.reused), []);
    await checkAlias('amount');
    assert.deepEqual(await exercise(cwd, runtime), names);
    form.fields.items.name = 'orderLines';
    form.fields.items.fields.id.name = 'amount';
    form.fields.items.fields.q.name = 'sku';
    await writeFile(contract, JSON.stringify(form));
    execute(verify);
    execute(check);
    await checkAlias('sku');
    assert.deepEqual(await exercise(cwd, runtime), names);
    await gate(cwd, runtime, cli, before, await import(app + '?after'));
    console.log(runtime, 'passed purchase release/rollback, installed starter, serial/parallel verification, checkpoint reuse, Doctor, 422 restoration, 303 save, CSRF and rename');
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
