import { mkdtemp, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const root = await mkdtemp(join(tmpdir(), 'typehtml-4-'));
function run(code, ...args) {
  const result = spawnSync(args[0], args.slice(1), { cwd: root, encoding: 'utf8', timeout: 120000 });
  if (result.error) throw result.error;
  assert.equal(result.status, code, result.stderr + result.stdout);
  return result.stdout;
}
try {
  await writeFile(join(root, 'package.json'), '{"private":true,"type":"module"}');
  run(0, 'bun', 'add', '--ignore-scripts', resolve('artifacts/0disoft-typehtml-' + version + '.tgz'));
  const cli = join(root, 'node_modules/@0disoft/typehtml/dist/cli.js');
  const guide = await readFile(join(root, 'node_modules/@0disoft/typehtml/docs/MIGRATING_V4.md'), 'utf8');
  const example = guide.replaceAll('\r\n', '\n').split('```ts\n')[1]?.split('```')[0];
  assert.ok(example, 'missing TypeScript example');
  const recovery = guide
    .replaceAll('\r\n', '\n')
    .split('## Verifying edit recovery (4.9)')[1]
    ?.split('```ts\n')[1]
    ?.split('```')[0];
  assert.ok(recovery, 'missing recovery example');
  await writeFile(
    join(root, 'example.ts'),
    example +
      recovery +
      'console.log(JSON.stringify({ definition: graph.definition, config }));\n' +
      "if (saved.snapshot.commit !== 1 || saved.snapshot.entries[0]?.value !== '3') throw Error('example failed');\n",
  );
  run(
    0,
    'node',
    resolve('node_modules/typescript/bin/tsc'),
    '--strict',
    '--noUncheckedIndexedAccess',
    '--target',
    'esnext',
    '--module',
    'nodenext',
    'example.ts',
  );
  const demo = JSON.parse(run(0, 'node', 'example.js'));
  await writeFile(join(root, 'demo.json'), JSON.stringify(demo.definition));
  await writeFile(join(root, 'config.json'), JSON.stringify(demo.config));
  const observed = JSON.parse(
    run(
      0,
      'node',
      cli,
      'verify',
      'v4',
      '--contract',
      'demo.json',
      '--config',
      'config.json',
      '--collect-recovery',
      'observed.json',
    ),
  );
  assert.equal(observed.recovery.status, 'verified');
  assert.equal(observed.recovery.gate, 'observe');
  await copyFile('scripts/probes/v4-commit.mjs', join(root, 'probe.mjs'));
  await copyFile('scripts/probes/v4-queue.mjs', join(root, 'queue.mjs'));
  for (const runtime of ['node', 'bun']) {
    const cmd = (...args) => JSON.parse(run(0, runtime, cli, ...args));
    run(70, runtime, 'queue.mjs', 'prepare', runtime);
    run(71, runtime, 'queue.mjs', 'interrupt', runtime);
    run(72, runtime, 'queue.mjs', 'recover', runtime);
    console.log(run(0, runtime, 'queue.mjs', 'finish', runtime).trim());
    run(71, runtime, 'probe.mjs', 'interrupt', runtime);
    run(0, runtime, 'probe.mjs', 'recover', runtime);
    const migrated = cmd('migrate', 'v4', '--from', 'old.json', '--scopes', 'scopes.json');
    assert.deepEqual(migrated, JSON.parse(await readFile(join(root, 'new.json'), 'utf8')));
    const contract = ['--contract', 'new.json'];
    assert.equal(cmd('manifest', 'v4', ...contract, '--build', 'local').format, 'typehtml-manifest/3');
    assert.equal(cmd('draft', 'v4', ...contract, '--from', 'draft.json').changes, 1);
    assert.equal(cmd('doctor', 'v4', ...contract, '--html', 'form.html').problems.length, 0);
    const verify = ['verify', 'v4', ...contract, '--config', 'verify.json'];
    const checkpoint = runtime + '.json';
    assert.equal(cmd(...verify, '--checkpoint', checkpoint).actions, 1);
    assert.equal(cmd(...verify, '--previous', checkpoint).unchanged, true);
    run(2, runtime, cli, ...verify, '--previous', 'old.json');
    assert.equal(cmd(...verify).recovery.status, 'unverified');
    const gate = ['verify', 'v4', ...contract, '--config', 'recovery.json'];
    const collected = runtime + '-observed.json';
    assert.equal(JSON.parse(run(2, runtime, cli, ...gate)).recovery.gate, 'hold');
    const report = cmd(...gate, '--collect-recovery', collected);
    assert.equal(report.recovery.gate, 'pass');
    assert.equal(report.recovery.checked, 16);
    const config = JSON.parse(await readFile(join(root, collected), 'utf8'));
    config.recovery.evidence[0].originalCommits = 2;
    await writeFile(join(root, 'recovery.json'), JSON.stringify(config));
    assert.equal(JSON.parse(run(2, runtime, cli, ...gate)).recovery.gate, 'block');
    config.recovery.mode = 'observe';
    await writeFile(join(root, 'recovery.json'), JSON.stringify(config));
    assert.equal(cmd(...gate).recovery.status, 'blocked');
    console.log(runtime, 'recovery off, hold, pass, block and observe passed');
    console.log(
      runtime,
      'v4 imports, interrupted SQLite commit, recovery, draft, migration, Doctor, evidence and checkpoint passed',
    );
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
