import { expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { explainVerification } from '../src/verify-explain.ts';
import { comparisonNames, supportsVerifyProfile } from '../src/contract/comparison-profiles.ts';

const cli = resolve(import.meta.dir, '../src/cli.ts');
function run(...args: string[]) {
  const result = Bun.spawnSync([process.execPath, cli, 'verify', ...args]);
  expect(result.stderr.toString()).toBe('');
  return { exit: result.exitCode, out: result.stdout.toString() };
}

async function fixture(check: (root: string, config: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'typehtml-plan-')));
  try { await check(root, join(root, 'verify.json')); }
  finally { await rm(root, { recursive: true, force: true }); }
}

const plain = {
  format: 'typehtml-verify/1',
  generation: [{ source: 'form.json', outDir: 'generated' }],
  comparisons: [{ before: 'old.json', after: 'form.json' }],
  doctor: { config: 'doctor.json', states: ['initial'] },
};
const states = ['native', 'invalid', 'enhanced', 'dom'];
const canonical = {
  format: 'typehtml-verify/4',
  generation: [{ ...plain.generation[0], id: 'form', withFetch: true }],
  comparisons: [{ ...plain.comparisons[0], id: 'send', actionId: 'send', profile: 'v6', failOn: 'any-risk' }],
  doctor: { ...plain.doctor, states },
  contracts: [{ generation: 'form', comparison: 'send', actions: states.map(stateId => ({ stateId, formId: 'order', actionId: 'send' })) }],
  browserEvidence: { profile: 'v4', path: 'browser.json', required: [{
    id: 'save', actionId: 'send', formId: 'order', location: '/receipt',
    nativeInitialStateId: 'native', nativeInvalidStateId: 'invalid', enhancedInitialStateId: 'enhanced', enhancedDomStateId: 'dom',
  }] },
};

test('comparison support follows each verify schema, including implicit v2 in verify/1', () => {
  expect(comparisonNames).toEqual(['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7']);
  expect([1, 2, 3, 4, 5].map(version => comparisonNames.filter(name => supportsVerifyProfile(name, version)))).toEqual([
    ['v2'], ['v2', 'v3', 'v4'], ['v2', 'v3', 'v4', 'v5'],
    ['v2', 'v3', 'v4', 'v5', 'v6', 'v7'], ['v2', 'v3', 'v4', 'v5', 'v6', 'v7'],
  ]);
  expect(supportsVerifyProfile('constructor', 5)).toBe(false);
});

test('explain resolves defaults without requiring artifacts or running checks', () => fixture(async (root, config) => {
  await writeFile(config, JSON.stringify(plain));
  const result = run('--explain', '--config', config);
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ format: 'typehtml-verify-plan/1', status: 'planned', projects: [{
    version: 1, root, incremental: { eligible: false }, steps: [
      { kind: 'generation', source: join(root, 'form.json'), withFetch: false },
      { kind: 'comparison', profile: 'v2', failOn: 'breaking', replay: 'none' },
      { kind: 'doctor', states: ['initial'] },
    ],
  }] });
  expect(await readdir(root)).toEqual(['verify.json']);
  expect(run('--config', config, '--explain', '--format', 'text').out).toContain('incremental verification requires a workspace');
  expect(run('--config', config, '--explain', '--explain').exit).toBe(2);
  expect(run('--config', config, '--explain', '--incremental', 'x', '--environment', 'ci').exit).toBe(2);
}));

test('workspace plans explain v6 replay and per-step eligibility without opening the checkpoint', () => fixture(async (root, config) => {
  await writeFile(config, JSON.stringify(canonical));
  const workspace = join(root, 'workspace.json');
  const checkpoint = join(root, 'cache');
  await writeFile(checkpoint, 'untouched');
  await writeFile(workspace, JSON.stringify({ format: 'typehtml-verify-workspace/2', sharedInputs: [],
    projects: [{ id: 'web', root: '.', config: 'verify.json', runtimeInputs: ['src'] }] }));
  const result = run('--workspace', workspace, '--incremental', checkpoint, '--environment', 'private-environment', '--explain');
  expect(result.exit).toBe(0);
  expect(result.out).not.toContain('private-environment');
  const plan = JSON.parse(result.out).projects[0];
  expect(plan.incremental).toEqual({ eligible: true, reasons: [] });
  expect(plan.steps).toMatchObject([
    { kind: 'generation', withFetch: true },
    { kind: 'comparison', actionId: 'send', profile: 'v6', replay: 'strict-with-canonical-urlencoded', checkpointEligible: true },
    { kind: 'doctor', checkpointEligible: true },
    { kind: 'browser-evidence', path: join(root, 'browser.json'), checkpointEligible: true },
  ]);
  expect(await readFile(checkpoint, 'utf8')).toBe('untouched');
  expect(run('--workspace', workspace, '--incremental', checkpoint, '--explain').exit).toBe(2);
}));

test('verify/5 explains required consumer files and samples and rejects incompatible profiles', () => fixture(async (_root, config) => {
  const consumer = { comparison: 'send', path: 'report.json', requiredSamples: ['success'], sources: ['consumer.ts'] };
  await writeFile(config, JSON.stringify({ ...canonical, format: 'typehtml-verify/5', outputConsumers: [consumer] }));
  const report = await explainVerification(config, false);
  expect(report.exitCode).toBe(0);
  expect(report.projects?.[0]).toMatchObject({ incremental: { eligible: false, reasons: ['incremental verification requires a workspace'] } });
  const project = report.projects?.[0];
  if (!project || 'error' in project) throw new Error('missing project plan');
  expect(project.steps.at(-1)).toEqual({ kind: 'output-consumer', comparison: 'send', path: 'report.json',
    samples: ['success'], sources: ['consumer.ts'], checkpointEligible: false });
  await writeFile(config, JSON.stringify({ ...canonical, format: 'typehtml-verify/5', outputConsumers: [consumer],
    comparisons: [{ ...canonical.comparisons[0], profile: 'v7' }] }));
  expect((await explainVerification(config, false)).projects?.[0]).toMatchObject({ steps: [
    { kind: 'generation' }, { kind: 'comparison', profile: 'v7', format: 'typehtml-form-diff/7', replay: 'strict-with-canonical-multipart' },
    { kind: 'doctor' }, { kind: 'browser-evidence' }, { kind: 'output-consumer' },
  ] });
  await writeFile(config, JSON.stringify({ ...canonical, comparisons: [{ ...canonical.comparisons[0], profile: 'v1' }] }));
  const error = run('--config', config, '--explain');
  expect(error.exit).toBe(2);
  expect(JSON.parse(error.out).error).toContain('v2, v3, v4, v5, v6 or v7');
}));

test('a workspace plan refuses escaped project configs and includes the other projects', () => fixture(async (root, config) => {
  await writeFile(config, JSON.stringify(plain));
  const workspace = join(root, 'workspace.json');
  await writeFile(workspace, JSON.stringify({ format: 'typehtml-verify-workspace/1', projects: [
    { id: 'bad', root: '.', config: '../outside.json' }, { id: 'good', root: '.', config: 'verify.json' },
  ] }));
  const result = run('--explain', '--workspace', workspace);
  expect(result.exit).toBe(2);
  expect(JSON.parse(result.out).projects).toMatchObject([
    { id: 'bad', error: expect.stringContaining('escapes') }, { id: 'good', version: 1 },
  ]);
}));
