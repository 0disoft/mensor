import { afterEach, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { compareFormFiles } from '../src/contract/form-diff.ts';
import { ContractSnapshotCache } from '../src/contract/json-snapshot.ts';
import { collectSelectedHtml, runDoctorEvidence, writeRenderedCollection } from '../src/doctor/index.ts';
import { defineWireForm } from '../src/form/wire-manifest.ts';
import { generateFiles } from '../src/generate.ts';
import { verifyProject } from '../src/verify.ts';
import { formatVerifyText } from '../src/verify-format.ts';
import { verifyWorkspace } from '../src/verify-workspace.ts';

const dirs: string[] = [];
afterEach(async () => { for (const path of dirs.splice(0)) await rm(path, { recursive: true, force: true }); });
const fields = { name: { type: 'string', required: true }, subscribe: { type: 'boolean' } } as const;
const wire = (f: typeof fields | Pick<typeof fields, 'name'>) => JSON.stringify(defineWireForm({ id: 'profile.save', path: '/save', fields: f }).definition);

async function fixture(parent = tmpdir(), portable = false) {
  const root = await mkdtemp(join(parent, 'typehtml-verify-'));
  dirs.push(root);
  const contractPath = join(root, 'form.json');
  const outDir = join(root, 'generated');
  const baseline = join(root, 'baseline.json');
  await writeFile(contractPath, wire(fields));
  await writeFile(baseline, wire(fields));
  const generation = { contractPath, outDir, rootDir: root };
  await generateFiles(generation);
  const collection = await collectSelectedHtml({
    allowedOrigins: ['https://example.test'],
    redactFields: ['name'],
    selections: [200, 422].map((status) => ({
      id: status === 200 ? 'initial' : 'invalid', url: 'https://example.test/edit', expectedStatus: status,
      bindings: [{ formId: 'profile', actionId: 'profile.save', required: true, submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning' }],
    })),
    render: ({ id }) => new Response(
      '<form id="profile" method="post" action="/save"><input type="hidden" name="_bc_csrf" value="fixture"><input name="name" value="Example" required><button>Save</button></form>',
      { status: id === 'initial' ? 200 : 422, headers: { 'content-type': 'text/html' } },
    ),
  });
  const { configPath: doctor } = await writeRenderedCollection(collection, {
    directory: join(root, 'capture'), root, inputs: [{
      kind: 'form-projection', path: portable ? join(outDir, 'form-check.generated.json') : 'generated/form-check.generated.json',
    }],
    verifyEvidence: true, portable,
  });
  const configPath = join(root, 'verify.json');
  const writeConfig = (states = ['initial', 'invalid'], failOn = 'any-risk') => writeFile(configPath, JSON.stringify({
    format: 'typehtml-verify/1', generation: [{ source: 'form.json', outDir: 'generated' }],
    comparisons: [{ before: 'baseline.json', after: 'form.json', failOn }],
    doctor: { config: 'capture/doctor.config.json', states },
  }));
  await writeConfig();
  return { root, doctor, configPath, generation, baseline, writeConfig };
}

test('verify preserves the individual check results and records exact input hashes', async () => {
  const { doctor, configPath, generation, baseline, root } = await fixture();
  const result = await verifyProject(configPath);
  expect([result.status, result.exitCode, result.format]).toEqual(['passed', 0, 'typehtml-verify-report/1']);
  expect(result.steps.map(({ kind, exitCode }) => [kind, exitCode])).toEqual([['generation', 0], ['comparison', 0], ['doctor', 0]]);
  const [generated, compared, checked] = result.steps;
  expect(generated).toMatchObject({ result: await generateFiles({ ...generation, check: true }) });
  expect(compared).toMatchObject({ result: await compareFormFiles(baseline, generation.contractPath, 'v2') });
  expect(checked).toMatchObject({ result: { report: await runDoctorEvidence(doctor), selectedStates: [
    { stateId: 'initial', status: 'verified' }, { stateId: 'invalid', status: 'verified' },
  ] } });
  const file = join(root, 'capture', 'capture-metadata.json');
  const hash = createHash('sha256').update(await readFile(file)).digest('hex');
  expect(checked?.inputs).toContainEqual({ path: await realpath(file), sha256: hash });
  for (const { inputs } of result.steps) for (const { path, sha256 } of inputs) {
    expect(sha256).toBe(createHash('sha256').update(await readFile(path)).digest('hex'));
  }
});

test('verify reuses immutable parses across steps and detects a source edit during verification', async () => {
  const { configPath, generation } = await fixture();
  const decode = ContractSnapshotCache.prototype.decode;
  const firstByHash = new Map<string, ReturnType<typeof decode>>();
  let edited = false;
  let hits = 0;
  const cache = spyOn(ContractSnapshotCache.prototype, 'decode').mockImplementation(function (this: ContractSnapshotCache, bytes, digest) {
    const snapshot = decode.call(this, bytes, digest);
    const first = firstByHash.get(digest);
    if (first === undefined) firstByHash.set(digest, snapshot);
    else if (first === snapshot) hits++;
    if (!edited) {
      edited = true;
      writeFileSync(generation.contractPath, wire(fields) + '\n');
    }
    return snapshot;
  });
  try {
    const report = await verifyProject(configPath);
    expect(report.exitCode).toBe(2);
    const path = await realpath(generation.contractPath);
    expect(report.error).toBe(`Inputs changed during verification: ${JSON.stringify([path])}`);
    expect(firstByHash.size).toBe(2);
    expect(hits).toBeGreaterThan(0);
    for (const snapshot of firstByHash.values()) {
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen((snapshot.value as { fields: typeof fields }).fields.name)).toBe(true);
    }
    expect(report.steps[0]?.inputs.find((input) => input.path === path)?.sha256)
      .not.toBe(report.steps[1]?.inputs.find((input) => input.path === path)?.sha256);
  } finally { cache.mockRestore(); }
});

test('verify separates missing evidence, decoded-shape risk, stale generation and bad inputs', async () => {
  const { configPath, generation, baseline, writeConfig } = await fixture();
  await writeConfig(['initial', 'unselected']);
  expect((await verifyProject(configPath)).exitCode).toBe(3);
  await writeFile(baseline, wire({ name: fields.name }));
  const risk = await verifyProject(configPath);
  expect(risk.exitCode).toBe(1);
  expect(risk.steps[1]).toMatchObject({ exitCode: 1, result: { status: 'compatible', decodedShape: 'changed' } });
  await writeConfig(['initial', 'invalid'], 'breaking');
  expect((await verifyProject(configPath)).exitCode).toBe(0);

  const checkedFile = join(generation.outDir, 'form-definition.ts');
  await writeFile(checkedFile, 'stale output');
  const stale = await verifyProject(configPath);
  expect(stale.exitCode).toBe(1);
  expect(stale.steps[0]).toMatchObject({ exitCode: 1, result: { status: 'stale', files: ['form-definition.ts'] } });
  expect(await readFile(checkedFile, 'utf8')).toBe('stale output');
  await writeFile(baseline, '{');
  const invalid = await verifyProject(configPath);
  expect(invalid.exitCode).toBe(2);
  expect(invalid.steps.map(({ exitCode }) => exitCode)).toEqual([1, 2, 0]);
  expect(invalid.steps[1]?.inputs.map(({ path }) => path)).toContain(await realpath(baseline));
  expect(formatVerifyText(risk)).toContain('"/fields/subscribe" — wire compatible, decoded shape changed');
  expect(formatVerifyText(stale)).toContain('generation[0] — failed (exit 1)\n  stale\n  file "form-definition.ts"');
});

function linkedConfig(after = 'form.json') {
  return {
    format: 'typehtml-verify/2',
    generation: [{ source: 'form.json', outDir: 'generated' }],
    comparisons: [{ before: 'baseline.json', after, failOn: 'any-risk' }],
    doctor: { config: 'capture/doctor.config.json', states: ['initial', 'invalid'] },
    contracts: [{ generation: 0, comparison: 0, actions: ['initial', 'invalid'].map((stateId) => ({
      stateId, formId: 'profile', actionId: 'profile.save',
    })) }],
  };
}

test('verify/2 can select comparison v3 per step and keeps v2 by default', async () => {
  const { configPath, baseline, generation } = await fixture();
  const config = linkedConfig();
  const selected = { ...config.comparisons[0], profile: 'v3' };
  await writeFile(configPath, JSON.stringify({ ...config, comparisons: [selected, config.comparisons[0]] }));
  const report = await verifyProject(configPath);
  expect(report.exitCode).toBe(0);
  expect(report.steps[1]).toMatchObject({ result: await compareFormFiles(baseline, generation.contractPath, 'v3') });
  expect(report.steps[2]).toMatchObject({ result: await compareFormFiles(baseline, generation.contractPath, 'v2') });
  expect(report.links?.map(({ status }) => status)).toEqual(['verified', 'verified']);
  await writeFile(configPath, JSON.stringify({ ...config, comparisons: [{ ...selected, profile: 'v1' }] }));
  expect(await verifyProject(configPath)).toMatchObject({ exitCode: 2, error: '$.comparisons[0].profile must be v2, v3 or v4' });
  const { contracts: _contracts, ...v1 } = config;
  await writeFile(configPath, JSON.stringify({ ...v1, format: 'typehtml-verify/1', comparisons: [selected] }));
  expect(await verifyProject(configPath)).toMatchObject({ exitCode: 2, error: 'unknown verify option $.comparisons[0].profile' });
});

async function linkedFixture() {
  const data = await fixture();
  const config = linkedConfig();
  await writeFile(data.configPath, JSON.stringify(config));
  return { ...data, config };
}

function namedConfig() {
  const config = linkedConfig();
  return {
    ...config,
    format: 'typehtml-verify/3',
    generation: [{ ...config.generation[0]!, id: 'generate-profile' }],
    comparisons: [{ ...config.comparisons[0]!, id: 'compare-profile' }],
    contracts: config.contracts.map((link) => ({ ...link, generation: 'generate-profile', comparison: 'compare-profile' })),
  };
}

async function workspaceFixture() {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-verify-workspace-'));
  dirs.push(root);
  const path = join(root, 'workspace.json');
  const config = (projects: { id: string; root: string; config: string }[], concurrency = 2) =>
    JSON.stringify({ format: 'typehtml-verify-workspace/1', concurrency, projects });
  const project = (id: string, app: { root: string }) => ({ id, root: basename(app.root), config: 'verify.json' });
  return { root, path, config, project };
}

test('workspace verify aggregates isolated project evidence in declaration order and applies exit precedence', async () => {
  const workspace = await workspaceFixture();
  const [primary, missing, failed] = await Promise.all(Array.from({ length: 3 }, () => fixture(workspace.root)));
  const named = namedConfig();
  await writeFile(primary!.configPath, JSON.stringify({ ...named, comparisons: [{ ...named.comparisons[0], profile: 'v5', failOn: 'breaking' }] }));
  const old = JSON.parse(await readFile(primary!.baseline, 'utf8'));
  await writeFile(primary!.baseline, JSON.stringify({ ...old, id: 'profile.old' }));
  await missing!.writeConfig(['unselected']);
  await writeFile(join(failed!.generation.outDir, 'form-definition.ts'), 'stale');

  const projects = [workspace.project('primary', primary!), workspace.project('incomplete', missing!),
    workspace.project('stale', failed!), { id: 'broken-config', root: '.', config: 'missing.json' }];
  const bytes = workspace.config(projects);
  await writeFile(workspace.path, bytes);
  const result = await verifyWorkspace(workspace.path);
  expect(result).toMatchObject({ format: 'typehtml-verify-workspace-report/1', status: 'error', exitCode: 2,
    config: { sha256: createHash('sha256').update(bytes).digest('hex') } });
  expect(result.projects.map(({ id, exitCode }) => [id, exitCode])).toEqual([
    ['primary', 0], ['incomplete', 3], ['stale', 1], ['broken-config', 2],
  ]);
  expect(result.projects[0]).toMatchObject({ report: { format: 'typehtml-verify-report/3', steps: [
    { kind: 'generation' },
    { id: 'compare-profile', result: { format: 'typehtml-form-diff/5', changes: [{ path: '/id', replay: { reason: 'out-of-scope' } }] } },
    { kind: 'doctor' },
  ] } });
  for (const entry of result.projects) {
    if ('report' in entry) {
      for (const { inputs } of entry.report.steps) {
        expect(inputs.every((input) => input.path.startsWith(entry.root + sep))).toBe(true);
      }
    }
  }
  expect(await verifyWorkspace(workspace.path)).toEqual(result);
  const text = formatVerifyText(result);
  expect(text.split('\n').filter((line) => line.startsWith('project '))).toEqual([
    'project "primary" — passed (exit 0)',
    'project "incomplete" — incomplete (exit 3)',
    'project "stale" — failed (exit 1)',
    'project "broken-config" — error (exit 2)',
  ]);
  expect(text).toContain('doctor — incomplete (exit 3)\n    state "unselected" — state-missing');
  expect(text).toContain('generation[0] — failed (exit 1)\n    stale\n    file "form-definition.ts"');
  for (const [count, code, status] of [[3, 1, 'failed'], [2, 3, 'incomplete'], [1, 0, 'passed']] as const) {
    await writeFile(workspace.path, workspace.config(projects.slice(0, count), 1));
    expect(await verifyWorkspace(workspace.path)).toMatchObject({ exitCode: code, status });
  }
});

test('portable captures keep provenance after moving a workspace and are confined to their app root', async () => {
  const workspace = await workspaceFixture();
  const app = await fixture(workspace.root, true);
  const appConfig = namedConfig();
  await writeFile(app.configPath, JSON.stringify(appConfig));
  await writeFile(workspace.path, workspace.config([workspace.project('profile', app)]));
  const configBytes = await readFile(app.doctor, 'utf8');
  expect(JSON.parse(configBytes)).toMatchObject({
    root: '..', rootRelativeTo: 'config', inputs: [{ path: 'generated/form-check.generated.json' }],
    documents: [
      { path: 'capture/initial.html', captureEvidence: { metadata: 'capture/capture-metadata.json' } },
      { path: 'capture/invalid.html', captureEvidence: { metadata: 'capture/capture-metadata.json' } },
    ],
  });
  const first = await verifyWorkspace(workspace.path);
  expect(first.exitCode).toBe(0);
  const destination = await mkdtemp(join(tmpdir(), 'typehtml-relocated-'));
  dirs.push(destination);
  const relocated = join(destination, 'moved workspace');
  await rename(workspace.root, relocated);
  const movedWorkspace = join(relocated, basename(workspace.path));
  const movedApp = join(relocated, basename(app.root));
  const movedDoctor = join(movedApp, 'capture', 'doctor.config.json');
  expect(await readFile(movedDoctor, 'utf8')).toBe(configBytes);
  expect((await runDoctorEvidence(movedDoctor)).exitCode).toBe(0);
  const moved = await verifyWorkspace(movedWorkspace);
  expect(moved.projects).toMatchObject([{ id: 'profile', exitCode: 0, report: {
    links: appConfig.contracts[0]!.actions.map(({ stateId }) => ({ stateId, status: 'verified' })),
  } }]);
  const original = first.projects[0]!;
  const project = moved.projects[0]!;
  if (!('report' in original) || !('report' in project)) throw new Error('missing project report');
  expect(project.report.steps.map(({ inputs }) => inputs.map(({ sha256 }) => sha256)))
    .toEqual(original.report.steps.map(({ inputs }) => inputs.map(({ sha256 }) => sha256)));

  const sibling = join(relocated, 'sibling');
  await mkdir(sibling);
  await symlink(sibling, join(movedApp, 'redirected'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(movedDoctor, JSON.stringify({ ...JSON.parse(configBytes), root: '../redirected' }));
  expect((await verifyWorkspace(movedWorkspace)).projects[0]).toMatchObject({ exitCode: 2, report: { steps: [
    { kind: 'generation', exitCode: 0 },
    { kind: 'comparison', exitCode: 0 },
    { kind: 'doctor', exitCode: 2, result: { report: { error: 'configured path escapes the workspace project root' } } },
  ] } });
});

test('workspace verify rejects malformed entries and contains project reads including resolved links', async () => {
  const workspace = await workspaceFixture();
  const [app, sibling] = await Promise.all([fixture(workspace.root), fixture(workspace.root)]);
  const target = workspace.project('app', app);
  await writeFile(workspace.path, workspace.config([target, { ...target, id: 'APP' }]));
  expect(await verifyWorkspace(workspace.path)).toMatchObject({ exitCode: 2, error: '$.projects[1].id must be a unique project ID', projects: [] });
  await writeFile(workspace.path, workspace.config([target], 9));
  expect(await verifyWorkspace(workspace.path)).toMatchObject({ exitCode: 2, error: '$.concurrency must be an integer from 1 to 8', projects: [] });
  await writeFile(workspace.path, workspace.config([{ ...target, config: app.configPath }]));
  expect(await verifyWorkspace(workspace.path)).toMatchObject({ exitCode: 2, error: '$.projects[0].config must be relative', projects: [] });

  const link = join(app.root, 'other');
  await symlink(sibling.root, link, process.platform === 'win32' ? 'junction' : 'dir');
  const config = JSON.parse(await readFile(app.configPath, 'utf8'));
  await writeFile(app.configPath, JSON.stringify({
    ...config, generation: [{ source: 'form.json', outDir: 'other/generated' }],
    comparisons: [{ before: 'other/form.json', after: 'form.json' }],
    doctor: { config: 'other/capture/doctor.config.json', states: ['initial'] },
  }));
  await writeFile(workspace.path, workspace.config([
    target, { ...target, id: 'escaped-config', config: 'other/verify.json' }, { ...target, id: 'escaped-root', root: '..' },
    workspace.project('sibling', sibling),
  ]));
  const result = await verifyWorkspace(workspace.path);
  expect(result.projects).toMatchObject([
    { id: 'app', exitCode: 2, report: { steps: [
      { kind: 'generation', exitCode: 2 },
      { kind: 'comparison', exitCode: 2, inputs: [] },
      { kind: 'doctor', exitCode: 2, inputs: [] },
    ] } },
    { id: 'escaped-config', exitCode: 2, report: { steps: [] } },
    { id: 'escaped-root', exitCode: 2, error: expect.stringContaining('escapes the workspace root') },
    { id: 'sibling', exitCode: 0 },
  ]);
});

test('verify/3 keeps contract links and evidence stable when both step lists are reordered', async () => {
  const { root, configPath } = await fixture();
  const config = namedConfig();
  await writeFile(join(root, 'other.json'), wire(fields));
  await generateFiles({ contractPath: join(root, 'other.json'), outDir: join(root, 'other-generated'), rootDir: root });
  config.generation.push({ id: 'generate-other', source: 'other.json', outDir: 'other-generated' });
  config.comparisons.push({ id: 'compare-other', before: 'other.json', after: 'other.json', failOn: 'any-risk' });
  await writeFile(configPath, JSON.stringify(config));
  const original = await verifyProject(configPath);
  expect(original).toMatchObject({ format: 'typehtml-verify-report/3', exitCode: 0 });
  expect(original.links).toHaveLength(2);
  for (const link of original.links ?? []) {
    expect(link).toMatchObject({ generation: 'generate-profile', comparison: 'compare-profile', status: 'verified',
      generatedSource: { path: await realpath(join(root, 'form.json')) } });
  }
  const reordered = { ...config, generation: [...config.generation].reverse(), comparisons: [...config.comparisons].reverse() };
  await writeFile(configPath, JSON.stringify(reordered));
  const report = await verifyProject(configPath);
  expect(report.exitCode).toBe(0);
  expect(report.links).toEqual(original.links);
  expect(report.steps.map(({ id }) => id)).toEqual(['generate-other', 'generate-profile', 'compare-other', 'compare-profile', undefined]);
  expect(report.steps.slice(0, 4).every((step) => !Object.hasOwn(step, 'index'))).toBe(true);
});

test('verify/3 rejects duplicate, invalid, unknown and positional step IDs before running checks', async () => {
  const { configPath } = await fixture();
  const config = namedConfig();
  const [generation] = config.generation;
  const [link] = config.contracts;
  const cases = [
    [{ ...config, generation: [generation, generation] }, '$.generation[1].id must be a unique step ID'],
    [{ ...config, generation: [{ ...generation, id: 'contains space' }] }, '$.generation[0].id must be a unique step ID'],
    [{ ...config, contracts: [{ ...link, comparison: 'missing' }] }, '$.contracts[0].comparison must name an existing step'],
    [{ ...config, contracts: [{ ...link, generation: 0 }] }, '$.contracts[0].generation must name an existing step'],
  ] as const;
  for (const [badConfig, error] of cases) {
    await writeFile(configPath, JSON.stringify(badConfig));
    expect(await verifyProject(configPath)).toMatchObject({ format: 'typehtml-verify-report/3', exitCode: 2, error, steps: [], links: [] });
  }
});

async function setDoctorProjection(doctor: string, path: string) {
  const saved = JSON.parse(await readFile(doctor, 'utf8'));
  await writeFile(doctor, JSON.stringify({ ...saved, inputs: [{ kind: 'form-projection', path }] }));
}

test('verify/2 binds generated, compared and Doctor evidence to the actual project files', async () => {
  const { root, configPath } = await linkedFixture();
  const report = await verifyProject(configPath);
  expect([report.format, report.exitCode]).toEqual(['typehtml-verify-report/2', 0]);
  expect(report.steps.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0]);
  expect(report.links?.map(({ stateId, status }) => [stateId, status])).toEqual([['initial', 'verified'], ['invalid', 'verified']]);
  const source = await realpath(join(root, 'form.json'));
  const projection = join(root, 'generated', 'form-check.generated.json');
  expect(report.links?.[0]).toMatchObject({
    generatedSource: { path: source },
    comparedAfter: { path: source },
    doctor: { source: { path: source }, projection: { path: await realpath(projection) } },
  });
});

test('verify/2 rejects a comparison against an identical contract at another path', async () => {
  const { root, configPath } = await linkedFixture();
  const sameId = join(root, 'other.json');
  await writeFile(sameId, await readFile(join(root, 'form.json')));
  await writeFile(configPath, JSON.stringify(linkedConfig('other.json')));
  const wrongComparison = await verifyProject(configPath);
  expect(wrongComparison.steps.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0]);
  expect(wrongComparison.exitCode).toBe(2);
  expect(wrongComparison.links?.map(({ reason }) => reason)).toEqual(['comparison-source-mismatch', 'comparison-source-mismatch']);
});

test('verify/2 rejects a Doctor projection derived from another contract path', async () => {
  const { doctor, root, configPath } = await linkedFixture();
  const sameId = join(root, 'other.json');
  await writeFile(sameId, await readFile(join(root, 'form.json')));
  await generateFiles({ contractPath: sameId, rootDir: root, outDir: join(root, 'other') });
  await setDoctorProjection(doctor, 'other/form-check.generated.json');
  const wrongDoctor = await verifyProject(configPath);
  expect(wrongDoctor.steps.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0]);
  expect(wrongDoctor.exitCode).toBe(2);
  expect(wrongDoctor.links?.[0]?.reason).toBe('doctor-source-mismatch');
});

test('verify/2 requires an exact copy of the generated Doctor projection', async () => {
  const { doctor, root, configPath } = await linkedFixture();
  const projection = join(root, 'generated', 'form-check.generated.json');
  const copied = join(root, 'copied.json');
  await writeFile(copied, await readFile(projection));
  await setDoctorProjection(doctor, 'copied.json');
  expect((await verifyProject(configPath)).exitCode).toBe(0);
  await writeFile(copied, JSON.stringify(JSON.parse(await readFile(projection, 'utf8'))));
  const changedProjection = await verifyProject(configPath);
  expect(changedProjection.steps.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0]);
  expect(changedProjection.exitCode).toBe(2);
  expect(changedProjection.links?.[0]?.reason).toBe('doctor-projection-mismatch');
});

test('verify/2 rejects a duplicate link for the same state, form and action', async () => {
  const { configPath, config } = await linkedFixture();
  const actions = config.contracts[0]!.actions;
  actions.push(actions[0]!);
  await writeFile(configPath, JSON.stringify(config));
  const duplicate = await verifyProject(configPath);
  expect([duplicate.format, duplicate.exitCode, duplicate.steps.length]).toEqual(['typehtml-verify-report/2', 2, 0]);
  expect(duplicate.error).toContain('duplicates a state, form, and action link');
});

test('verify/2 reports incomplete evidence when the linked action is missing', async () => {
  const { configPath, config } = await linkedFixture();
  const actions = config.contracts[0]!.actions;
  actions.push({ stateId: 'invalid', formId: 'missing', actionId: 'profile.save' });
  await writeFile(configPath, JSON.stringify(config));
  const missingAction = await verifyProject(configPath);
  expect(missingAction.exitCode).toBe(3);
  expect(missingAction.links?.at(-1)).toMatchObject({ status: 'incomplete', reason: 'action-missing' });
});

test('verify/2 rejects a selected Doctor action without a contract link', async () => {
  const { configPath, doctor } = await linkedFixture();
  const savedDoctor = JSON.parse(await readFile(doctor, 'utf8'));
  savedDoctor.documents[1].bindings.push({ formId: 'other', actionId: 'profile.save', required: false });
  await writeFile(doctor, JSON.stringify(savedDoctor));
  const unlinked = await verifyProject(configPath);
  expect(unlinked.exitCode).toBe(2);
  expect(unlinked.links?.at(-1)).toMatchObject({ stateId: 'invalid', formId: 'other', status: 'conflict', reason: 'unlinked-action' });
});

test('verify/2 reports incomplete evidence when selected capture metadata is missing', async () => {
  const { configPath, root } = await linkedFixture();
  await rm(join(root, 'capture', 'capture-metadata.json'));
  const missingCapture = await verifyProject(configPath);
  expect(missingCapture.exitCode).toBe(3);
  expect(missingCapture.links?.[0]?.reason).toBe('capture-unverified');
});
