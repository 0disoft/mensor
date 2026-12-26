import { expect, test } from 'bun:test';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectWorkspace } from '../../src/v3/workspace.ts';
import { defineForm } from '../../src/v3/graph.ts';

const definition = {
  format: 'typehtml-form/4', id: 'purchase', retired: [],
  fields: { q: { name: 'qty', type: 'integer', minimum: 1, required: true } },
  actions: { save: { path: '/save', output: 'opaque', executionVersion: '1', requestKey: true } },
} as const;
const success = {
  kind: 'request', id: 'ok', action: 'save', entries: [{ key: 'q', value: '1' }],
  expect: { status: 200, executions: 1, kind: 'json' },
};
const invalid = {
  ...success, id: 'bad', entries: [{ key: 'q', value: '0' }],
  expect: { status: 422, issues: [{ code: 'MINIMUM', address: [{ field: 'q' }] }] },
};
function config(checks: unknown[], contract: unknown = definition) {
  return { format: 'typehtml-verify/7', projects: [{ id: 'p', definition: contract, checks }] };
}

test('v3 verification binds receipts, response type and field addresses to each isolated request', async () => {
  const inputs = config([success, invalid, { ...invalid, id: 'html', html: true },
    { ...success, id: 'redirect', html: true, expect: { status: 303 } }]);
  const serial = await inspectWorkspace(inputs, 'ci');
  expect(serial.passed).toBe(true);
  expect(serial.checkpoints.p!.format).toBe('typehtml-verify-checkpoint/3');
  expect(await inspectWorkspace(inputs, 'ci', {}, 4)).toEqual(serial);
  const prior = serial.checkpoints;
  expect((await inspectWorkspace(inputs, 'ci', prior)).projects[0]?.reused).toEqual(['ok', 'bad', 'html', 'redirect']);
  expect((await inspectWorkspace(inputs, 'local', prior)).projects[0]?.reused).toEqual([]);
  const renamed = { ...definition, fields: { q: { ...definition.fields.q, name: 'amount' } } };
  expect((await inspectWorkspace(config([success], renamed), 'ci', prior)).projects[0]?.executed).toEqual(['ok']);
  const wrong = { ...invalid, expect: { status: 422, issues: [{ code: 'MINIMUM', address: [{ field: 'qty' }] }] } };
  const failed = await inspectWorkspace(config([success, wrong]), 'ci', prior);
  expect(failed.passed).toBe(false);
  expect(failed.projects[0]).toMatchObject({ failed: ['bad'], reused: ['ok'],
    diagnostics: { bad: { actual: { issues: invalid.expect.issues, executions: 0 } } } });
  expect(Object.keys(failed.checkpoints.p!.passed)).toEqual(['ok']);
  expect((await inspectWorkspace(config([success, wrong]), 'ci', failed.checkpoints)).projects[0]?.executed).toEqual(['bad']);
});

test('patch checks require v3 inputs and distinguish current and stale revisions', async () => {
  const patch = { ...definition, actions: { save: { ...definition.actions.save, patch: true } } };
  const check = {
    id: 'patch', action: 'save', kind: 'request', revision: 'old',
    snapshot: { revision: 'now', entries: success.entries },
    changes: [{ op: 'set', name: 'q', values: ['2'] }], expect: { status: 409 },
  };
  expect((await inspectWorkspace(config([check], patch), 'ci')).passed).toBe(true);
  await expect(inspectWorkspace(config([{ ...check, revision: 'now' }], patch), 'ci')).rejects.toThrow('stale');
  await expect(inspectWorkspace(config([{ ...check, changes: [{}] }], patch), 'ci')).rejects.toThrow();
  const current = { ...check, revision: 'now', expect: { status: 200 } };
  expect((await inspectWorkspace(config([current], patch), 'ci')).passed).toBe(true);
  expect((await inspectWorkspace(config([{ ...current, revision: 'old' }], patch), 'ci')).passed).toBe(false);
  await expect(inspectWorkspace(config([{ ...check, snapshot: undefined }], patch), 'ci')).rejects.toThrow('snapshot');
  await expect(inspectWorkspace(config([check]), 'ci')).rejects.toThrow('patch inputs');
});

test('missing and unsupported checks never pass, template failures carry field ownership', async () => {
  for (const checks of [[], [success, success], [{ ...success, entries: undefined }], [{ ...success, kind: 'other' }],
    [{ ...success, entries: [{ key: '_bc_csrf', value: 'x' }] }], [{ ...success, files: [] }]]) {
    await expect(inspectWorkspace(config(checks), 'ci')).rejects.toThrow();
  }
  await expect(inspectWorkspace(config([null]), 'ci')).rejects.toThrow('p.checks[0]: expected check ID');
  await expect(inspectWorkspace(config([{ ...success, expect: { status: 200, executions: null } }]), 'ci'))
    .rejects.toThrow('expect.executions');
  await expect(inspectWorkspace(config([{ ...success, expect: { status: 200, kind: 'wrong' } }]), 'ci'))
    .rejects.toThrow('expect.kind');
  const bound = { ...definition, actions: { save: { ...definition.actions.save, binding: 'external', validationVersion: '1' } } };
  const unsupported = await inspectWorkspace(config([success], bound), 'ci');
  expect(unsupported.passed).toBe(false);
  expect(unsupported.projects[0]?.statuses.ok).toBe('unsupported');
  const graph = await defineForm(definition);
  const html = '<form action="' + graph.plans.save!.url + '" method="post"><input name="_bc_csrf"><input name="_bc_request"></form>';
  const report = await inspectWorkspace(config([{ kind: 'template', action: 'save', id: 'page', html }]), 'ci');
  expect(report.passed).toBe(false);
  expect(report.projects[0]?.diagnostics.page).toMatchObject({ issues: [{ fieldId: 'q', alias: 'qty' }] });
});

test('verify v3 CLI exits 2 on failures and never overwrites a checkpoint', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-verify-v3-'));
  try {
    const file = join(dir, 'verify.json');
    const checkpoint = join(dir, 'prior.json');
    const cli = (...args: string[]) => Bun.spawnSync([process.execPath, resolve(import.meta.dir, '../../src/cli.ts'),
      'verify', 'v3', '--config', file, ...args]);
    await writeFile(file, JSON.stringify(config([success])));
    expect(cli().exitCode).toBe(2);
    const env = ['--environment', 'ci'];
    expect(cli(...env, '--jobs', '33').exitCode).toBe(2);
    expect(cli(...env, '--checkpoint', checkpoint).exitCode).toBe(0);
    const before = await readFile(checkpoint, 'utf8');
    await writeFile(file, JSON.stringify(config([{ ...success, entries: [] }])));
    const result = cli(...env, '--previous', checkpoint);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout.toString()).projects[0].failed).toEqual(['ok']);
    expect(cli(...env, '--checkpoint', checkpoint).exitCode).toBe(2);
    expect(await readFile(checkpoint, 'utf8')).toBe(before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
