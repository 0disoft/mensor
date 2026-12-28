import { test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectWorkspace, type Workspace } from '../../src/v2/workspace.ts';
import { base } from './core.test.ts';
import { createCompiler, defineForm, hash, runScenario, verify } from '../../src/v2/index.ts';
import { VERSION } from '../../src/version.ts';

test('projected issue order is independent of other projects and old unordered checkpoints', async () => {
  const shared = { a: { type: 'integer', required: true }, z: { type: 'integer', minimum: 1 } } as const;
  const first = { ...base, id: 'small', fields: shared };
  const second = {
    ...base,
    fields: { ...shared, memo: { type: 'string' } },
    actions: { save: { ...base.actions.save, input: ['z', 'a'] } },
  } as const;
  const entries = [{ key: 'z', value: '0' }];
  const check = { id: 'check', action: 'save', kind: 'scenario' as const, entries, issues: ['MINIMUM', 'REQUIRED'] };
  const compile = createCompiler();
  await compile(first);
  const graph = await compile(second);
  const plan = graph.plans.save!;
  expect(plan.url).toBe((await defineForm(second)).plans.save!.url);
  const result = await runScenario(graph, { action: 'save', entries, expect: { status: 422 } });
  expect(result.actual?.issues?.map((issue) => issue.code)).toEqual(check.issues);

  const small = { id: 'a', definition: first, checks: [{ ...check, issues: ['REQUIRED', 'MINIMUM'] }] };
  const big = { id: 'b', definition: second, checks: [check] };
  const workspace: Workspace = { format: 'typehtml-verify/6', projects: [small, big] };
  const cold = await inspectWorkspace(workspace, 'local');
  expect(cold.passed).toBe(true);
  const warm = await inspectWorkspace({ ...workspace, projects: [big, small] }, 'local', cold.checkpoints);
  expect(warm.passed).toBe(true);
  expect(warm.projects.map((p) => p.reused)).toEqual([['check'], ['check']]);

  const wrong = { ...check, issues: ['REQUIRED', 'MINIMUM'] };
  const priorCheck = { id: 'check', action: 'save', kind: 'scenario', source: await hash(wrong) };
  const oldKey = await hash([VERSION, 'local', second.id, priorCheck, await hash(plan), []]);
  const replay = await inspectWorkspace(
    { ...workspace, projects: [{ ...big, checks: [wrong] }] },
    'local',
    { b: { format: 'typehtml-verify-checkpoint/2', passed: { check: oldKey } } },
  );
  expect(replay.projects[0]?.executed).toEqual(['check']);
  expect(replay.passed).toBe(false);
});

test('request replay distinguishes null from omitted output even with an old passing checkpoint', async () => {
  const definition = {
    ...base,
    actions: {
      save: {
        ...base.actions.save,
        output: { type: 'object', properties: { qty: { type: 'integer' } }, required: [], additionalProperties: false },
      },
    },
  } as const;
  const graph = await defineForm(definition);
  const omitted = {
    id: 'omitted', action: 'save', kind: 'request' as const,
    entries: [{ key: 'qty', value: '1' }], expect: { status: 200 },
  };
  const explicit = { ...omitted, id: 'nil', output: null };
  const workspace: Workspace = {
    format: 'typehtml-verify/6',
    projects: [{ id: 'p', definition, checks: [explicit, omitted] }],
  };
  const old = await verify(graph, [
    { id: explicit.id, action: 'save', kind: 'scenario', source: await hash(explicit) },
  ], 'local', async () => true);
  expect(old.checkpoint.passed.nil).toBeDefined();
  for (const previous of [undefined, { p: old.checkpoint }]) {
    const result = await inspectWorkspace(workspace, 'local', previous);
    expect(result.passed).toBe(false);
    expect(result.projects[0]?.statuses).toEqual({ nil: 'error', omitted: 'passed' });
    expect(result.projects[0]?.diagnostics.nil?.actual).toBe(500);
    expect(result.checkpoints.p?.passed.nil).toBeUndefined();
  }
});

test('verify v2 reports missing expectations without abandoning the remaining requests', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'th-incomplete-'));
  try {
    const file = join(dir, 'workspace.json');
    const request = { kind: 'request', action: 'save', entries: [{ key: 'qty', value: '1' }] };
    const checks = [
      { ...request, id: 'missing' },
      { ...request, id: 'empty', expect: null },
      { ...request, id: 'valid', expect: { status: 200 } },
    ];
    await writeFile(file, JSON.stringify({
      format: 'typehtml-verify/6', projects: [{ id: 'p', definition: base, checks }],
    }));
    const result = Bun.spawnSync([
      process.execPath, join(import.meta.dir, '../../src/cli.ts'),
      'verify', 'v2', '--config', file, '--environment', 'local',
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toBe('');
    const report = JSON.parse(result.stdout.toString());
    expect(report.passed).toBe(false);
    expect(report.projects[0].statuses).toEqual({ missing: 'incomplete', empty: 'incomplete', valid: 'passed' });
    expect(report.projects[0].diagnostics.missing).toEqual({
      action: 'save', reason: 'missing plan or expected status', missing: [],
    });
    expect(Object.keys(report.checkpoints.p.passed)).toEqual(['valid']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('verify v2 isolates rejected wire scenarios and checkpoints only successful checks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'th-wire-'));
  try {
    const file = join(dir, 'workspace.json');
    const definition = {
      ...base,
      fields: {
        ...base.fields,
        items: { type: 'collection', key: 'id', maxItems: 1, fields: { id: { type: 'string', required: true } } },
      },
    };
    const scenario = (id: string, entries: unknown[]) => ({ id, action: 'save', kind: 'scenario', entries, issues: [] });
    const checks = [
      scenario('unknown', [{ key: 'typo', value: '1' }]),
      scenario('mismatch', [{ key: 'items{QQ}.id', value: 'B' }]),
      scenario('overflow', [{ key: 'items{QQ}.id', value: 'A' }, { key: 'items{Qg}.id', value: 'B' }]),
      scenario('malformed', [null]),
      scenario('valid', [{ key: 'qty', value: '1' }]),
    ];
    await writeFile(file, JSON.stringify({
      format: 'typehtml-verify/6', projects: [{ id: 'p', definition, checks }],
    }));
    for (const jobs of ['1', '3']) {
      const checkpoint = join(dir, jobs + '.json');
      const result = Bun.spawnSync([
        process.execPath, join(import.meta.dir, '../../src/cli.ts'), 'verify', 'v2',
        '--config', file, '--environment', 'local', '--jobs', jobs, '--checkpoint', checkpoint,
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.stderr.toString()).toBe('');
      const report = JSON.parse(result.stdout.toString());
      expect(report.passed).toBe(false);
      expect(report.projects[0].failed).toEqual(['unknown', 'mismatch', 'overflow', 'malformed']);
      expect(report.projects[0].statuses.valid).toBe('passed');
      expect(report.projects[0].diagnostics).toMatchObject({
        unknown: { actual: 400, reason: 'UNKNOWN_FIELD' },
        mismatch: { actual: 400, reason: 'ROW_KEY_MISMATCH' },
        overflow: { actual: 400, reason: 'ROW_LIMIT' },
      });
      expect(Object.keys((await Bun.file(checkpoint).json()).p.passed)).toEqual(['valid']);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('warm and cold replay agree despite unrelated bindings', async () => {
  const config = (extra: boolean): Workspace => ({
    format: 'typehtml-verify/6',
    projects: [
      {
        id: 'p',
        definition: {
          ...base,
          actions: {
            ...base.actions,
            ...(extra ? { extra: { ...base.actions.save, path: '/extra', binding: 'other' } } : {}),
          },
        },
        checks: [
          { id: 'q', kind: 'request', action: 'save', entries: [{ key: 'qty', value: '1' }], expect: { status: 200 } },
        ],
      },
    ],
  });
  const original = await inspectWorkspace(config(false), 'env');
  const cold = await inspectWorkspace(config(true), 'env');
  const warm = await inspectWorkspace(config(true), 'env', original.checkpoints);
  expect(warm.projects[0]?.reused).toEqual(['q']);
  expect(warm.projects[0]?.statuses).toEqual(cold.projects[0]?.statuses);
  expect(cold.passed).toBe(true);
  expect(cold.projects[0]?.missingBindings).toEqual(['validator:other']);
});

test('a deterministic version cannot substitute for a missing action rule', async () => {
  const workspace: Workspace = {
    format: 'typehtml-verify/6',
    projects: [
      {
        id: 'purchase',
        definition: { ...base, actions: { save: { ...base.actions.save, rules: { limit: ['qty'] } } } },
        checks: [
          {
            id: 'valid',
            action: 'save',
            kind: 'request',
            entries: [{ key: 'qty', value: '2' }],
            expect: { status: 200 },
          },
        ],
      },
    ],
  };
  const policy = { deterministic: { limit: '1' } };
  const first = await inspectWorkspace(workspace, 'dev', {}, { rules: { limit: () => [] } }, policy);
  expect(first.passed).toBe(true);
  const retry = await inspectWorkspace(workspace, 'dev', first.checkpoints, {}, policy);
  expect(retry.projects[0]?.statuses.valid).toBe('incomplete');
  expect(retry.projects[0]?.diagnostics.valid?.missing).toEqual(['rule:limit']);
  expect(retry.projects[0]?.reused).toEqual([]);
});
