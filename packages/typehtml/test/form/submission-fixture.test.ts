import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindContractAction, createContractFormRouter, defineContractFormView, defineFormContract, createSchemaFormHandler, createTemporaryUploadStore, defineNativeFormActions, defineNativeFormView, defineSchemaForm, FormHttpError, schemaFormWireManifest } from '../../src/index.ts';
import { generateFiles } from '../../src/generate.ts';
import { createFormRequest, runFormSubmissionFixture, runFormSubmissionSuite, trackFixtureUploads,
  writeFormSubmissionFixture, writeFormSubmissionSuite, type FormSubmissionSuiteOptions } from '../../src/testing/index.ts';
import { verifyProject } from '../../src/verify.ts';
import { formatVerifyText } from '../../src/verify-format.ts';
import { verifyWorkspace } from '../../src/verify-workspace.ts';

const origin = 'https://fixture.test';
const token = 'local-fixture-token';
const validator = { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value }) } };
const form = (id: string, path: string, requireFile = true) => defineSchemaForm({
  id, path, fields: { title: { type: 'string', required: true, minLength: 2 } },
  multipart: {}, uploads: { attachment: { required: requireFile } }, input: validator, output: validator,
});
const primary = form('files.save', '/save');
const secondary = form('files.preview', '/preview');
const draft = form(secondary.id, secondary.path, false);
const binding = { formId: primary.id, actionId: primary.id, additionalActionIds: [secondary.id],
  required: true, submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning' } as const;

function scenario(options: Readonly<{ wrong?: 'initial' | 'invalid'; missing422?: boolean; cleanupFailure?: boolean }> = {}) {
  const storage = createTemporaryUploadStore();
  const uploads = trackFixtureUploads(options.cleanupFailure ? {
    async open(metadata, signal) {
      const handle = await storage.open(metadata, signal);
      return { ...handle, async dispose() { await handle.dispose(); throw new Error('synthetic cleanup error'); } };
    },
  } : storage);
  const view = (target: typeof secondary) => defineNativeFormView(primary, { additionalActions: [{ form: target, label: 'Preview' }] });
  const normal = view(secondary);
  const wrong = view(form('wrong.preview', '/wrong'));
  let executions = 0;
  const preview = createSchemaFormHandler(secondary, {
    allowedOrigins: [origin], uploadStore: uploads.store, csrfToken: () => token, authenticate: () => ({}), authorize: () => true,
    execute: () => { executions++; return 'ok'; }, project: (value) => value, success: () => ({ location: '/done' }),
    errors: { view: normal },
    ...(options.wrong === 'invalid' ? { invalid: () => wrong.render(token) } : {}),
  });
  const files = [{ field: 'attachment', contents: new Blob(['synthetic file contents']), filename: 'synthetic-file.txt' }];
  const fixture = () => runFormSubmissionFixture({
    origin, formId: primary.id, action: secondary, submitter: 1, uploads, redactFields: ['title'],
    initial: { path: '/edit', id: 'initial', bindings: [binding] },
    invalid: { id: 'invalid', entries: [['title', 'x']], files, bindings: [binding] },
    corrected: { entries: [['title', 'fixed']], files, location: '/done' },
    handler: (request) => request.method === 'GET'
      ? new Response((options.wrong === 'initial' ? wrong : normal).render(token), { headers: { 'content-type': 'text/html' } })
      : options.missing422 ? preview(request).then(reply => {
        void reply.body?.cancel();
        return new Response(null, { status: 303, headers: { location: '/done' } });
      }) : preview(request),
  });
  return { fixture, outcome: () => ({ executions, ...uploads.snapshot() }) };
}

test('runs real multipart validation, cleanup and replay, then links saved observations in verify/2', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-submission-test-'));
  try {
    const { fixture, outcome } = scenario();
    const result = await fixture();
    expect(result.report).toMatchObject({ status: 'passed', action: { path: '/preview' }, steps: [
      { phase: 'initial', httpStatus: 200, stateId: 'initial' },
      { phase: 'invalid', httpStatus: 422, stateId: 'invalid', uploads: 1 },
      { phase: 'corrected', httpStatus: 303, uploads: 1 },
    ] });
    expect(outcome()).toEqual({ executions: 1, opened: 2, disposed: 2, failed: 0 });
    for (const [name, definition] of [['primary', primary], ['secondary', secondary]] as const) {
      const contractPath = join(root, `${name}.json`);
      await writeFile(contractPath, JSON.stringify(schemaFormWireManifest(definition)));
      await generateFiles({ contractPath, outDir: join(root, name), rootDir: root });
    }
    const saved = await writeFormSubmissionFixture(result, { root, directory: join(root, 'capture'),
      inputs: ['primary', 'secondary'].map((name) => ({ kind: 'form-projection', path: `${name}/form-check.generated.json` })),
    });
    const html = await readFile(join(root, 'capture', 'invalid.html'), 'utf8');
    expect(html).not.toContain(token);
    expect(html).not.toContain('synthetic-file.txt');
    const bytes = await readFile(saved.reportPath, 'utf8');
    expect(bytes).not.toContain('synthetic file');
    expect(bytes).not.toContain(token);
    const states = ['initial', 'invalid'];
    const names = ['primary', 'secondary'];
    const config = join(root, 'verify.json');
    const selected = {
      format: 'typehtml-verify/2', doctor: { config: saved.configPath, states },
      generation: names.map((name) => ({ source: `${name}.json`, outDir: name })),
      comparisons: names.map((name) => ({ before: `${name}.json`, after: `${name}.json` })),
      contracts: [primary, secondary].map((action, index) => ({ generation: index, comparison: index,
        actions: states.map((stateId) => ({ stateId, formId: primary.id, actionId: action.id })),
      })),
      submissionFixtures: [saved.reportPath],
    };
    await writeFile(config, JSON.stringify(selected));
    const verified = await verifyProject(config);
    expect(verified.steps.at(-1)).toMatchObject({ kind: 'submission', exitCode: 0, result: { status: 'verified' } });
    expect(verified.exitCode).toBe(0);
    const mutated = JSON.parse(bytes);
    mutated.steps[1].sha256 = 'a'.repeat(64);
    await writeFile(saved.reportPath, JSON.stringify(mutated));
    expect((await verifyProject(config)).steps.at(-1)).toMatchObject({ exitCode: 2, result: { reason: 'capture-digest-or-status-mismatch' } });
    mutated.steps[1].sha256 = JSON.parse(bytes).steps[1].sha256;
    mutated.action.path = '/wrong';
    await writeFile(saved.reportPath, JSON.stringify(mutated));
    expect((await verifyProject(config)).steps.at(-1)).toMatchObject({ exitCode: 2, result: { reason: 'fixture-action-mismatch' } });
    const { contracts: _contracts, ...v1 } = selected;
    await writeFile(config, JSON.stringify({ ...v1, format: 'typehtml-verify/1' }));
    expect(await verifyProject(config)).toMatchObject({ exitCode: 2, error: 'unknown verify option $.submissionFixtures' });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

test('distinguishes wrong native actions, missing 422 and upload cleanup failures', async () => {
  const cases = [
    [{ wrong: 'initial' }, { phase: 'invalid', reason: 'wrong-secondary-action' }],
    [{ wrong: 'invalid' }, { phase: 'corrected', reason: 'wrong-secondary-action' }],
    [{ missing422: true }, { phase: 'invalid', reason: 'unexpected-status' }],
    [{ cleanupFailure: true }, { phase: 'invalid', reason: 'upload-cleanup-failed' }],
  ] as const;
  for (const [options, failure] of cases) {
    const { fixture, outcome } = scenario(options);
    expect((await fixture()).report).toMatchObject({ status: 'failed', failure });
    expect(outcome().executions).toBe(0);
  }
});

test('test request forwards multipart duplicates and uses the generated boundary', async () => {
  const data = new FormData();
  data.append('field', 'one');
  data.append('field', 'two');
  data.append('attachment', new Blob(['bytes']), 'test.txt');
  const request = createFormRequest(secondary, { multipart: data, csrfToken: token });
  expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/);
  const submitted = await request.formData();
  expect(submitted.getAll('field')).toEqual(['one', 'two']);
  expect(submitted.get('_bc_csrf')).toBe(token);
  expect(await (submitted.get('attachment') as File).text()).toBe('bytes');
  expect(data.has('_bc_csrf')).toBe(false);
});

function suiteOptions(): FormSubmissionSuiteOptions {
  const uploads = trackFixtureUploads();
  const view = defineNativeFormView(primary, {
    additionalActions: [{ form: draft, label: 'Draft', formNoValidate: true }],
    document: (html) => html.replace(/(<button\b[^>]*>[^<]*<\/button>)(\s*)(<button\b[^>]*>[^<]*<\/button>)/, '$3$2$1'),
  });
  const submit = (action: typeof primary) => createSchemaFormHandler(action, {
    allowedOrigins: [origin], uploadStore: uploads.store, csrfToken: () => token, authenticate: () => ({}), authorize: () => true,
    execute: () => 'ok', project: (value) => value, success: () => ({ location: '/done' }), errors: { view },
  });
  const primaryHandler = submit(primary);
  const draftHandler = submit(draft);
  const files = [{ field: 'attachment', contents: new Blob(['private contents']), filename: 'private-name.txt' }];
  return { origin, uploads, redactFields: ['title'],
    scenarios: [
      { id: 'final', formId: primary.id, action: primary, submitter: 'primary', skipValidation: false,
        initial: { path: '/edit', id: 'final-get', bindings: [binding] },
        corrected: { entries: [['title', 'private title']], files, location: '/done' } },
      { id: 'draft', formId: primary.id, action: draft, submitter: 'secondary', skipValidation: true,
        initial: { path: '/edit', id: 'draft-get', bindings: [binding] },
        invalid: { id: 'draft-error', entries: [['title', 'x']], files, bindings: [binding] },
        corrected: { entries: [['title', 'private title']], files, location: '/done' } },
    ],
    handler(request) {
      if (request.method === 'GET') return new Response(view.render(token), { headers: { 'content-type': 'text/html' } });
      return (new URL(request.url).pathname === primary.path ? primaryHandler : draftHandler)(request);
    },
  };
}

test('named submissions accept the full custom capture field allowance', async () => {
  const options = suiteOptions();
  const fields = Array.from({ length: 1024 }, (_, index) => 'field' + index);
  const suite = await runFormSubmissionSuite({ ...options, scenarios: options.scenarios.slice(0, 1), redactFields: fields });
  expect(suite.report.status).toBe('passed');
  expect(suite.collection?.redactedFields).toEqual(['_bc_csrf', '_bc_request', ...fields]);
});

test('named submissions resolve reordered buttons, track uploads, redact evidence, and enforce the CI scenarios', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-submission-suite-'));
  try {
    const options = suiteOptions();
    const result = await runFormSubmissionSuite(options);
    expect(result.report).toMatchObject({ format: 'typehtml-submission-fixture/2', status: 'passed', scenarios: [
      { id: 'final', uploadCleanup: 'verified', steps: [{ httpStatus: 200 }, { httpStatus: 303, uploads: 1 }] },
      { id: 'draft', uploadCleanup: 'verified', steps: [{ httpStatus: 200 }, { httpStatus: 422, uploads: 1 }, { httpStatus: 303, uploads: 1 }] },
    ] });
    expect(options.uploads?.snapshot()).toEqual({ opened: 3, disposed: 3, failed: 0 });
    const names = ['primary', 'secondary'];
    for (const [index, action] of [primary, draft].entries()) {
      const contractPath = join(root, names[index]! + '.json');
      await writeFile(contractPath, JSON.stringify(schemaFormWireManifest(action)));
      await generateFiles({ contractPath, outDir: join(root, names[index]!), rootDir: root });
    }
    const saved = await writeFormSubmissionSuite(result, { root, directory: join(root, 'capture'), portable: true,
      inputs: names.map((name) => ({ kind: 'form-projection', path: name + '/form-check.generated.json' })),
    });
    const evidence = await readFile(saved.reportPath, 'utf8');
    expect(JSON.parse(await readFile(saved.configPath, 'utf8'))).toMatchObject({ root: '..', rootRelativeTo: 'config' });
    const html = await readFile(join(root, 'capture', 'draft-error.html'), 'utf8');
    expect(evidence + html).not.toMatch(/private.contents|private-name|private.title|local-fixture-token/);
    const states = ['final-get', 'draft-get', 'draft-error'];
    const config = join(root, 'verify.json');
    const selected = {
      format: 'typehtml-verify/2', doctor: { config: saved.configPath, states },
      generation: names.map((name) => ({ source: name + '.json', outDir: name })),
      comparisons: names.map((name) => ({ before: name + '.json', after: name + '.json', profile: 'v4' })),
      contracts: [primary, secondary].map((action, index) => ({ generation: index, comparison: index,
        actions: states.map((stateId) => ({ stateId, formId: primary.id, actionId: action.id })),
      })),
      submissionSuites: [{ path: saved.reportPath, required: [
        { id: 'final', formId: primary.id, actionId: primary.id, statuses: [200, 303], requireUploadCleanup: true },
        { id: 'draft', formId: primary.id, actionId: secondary.id, statuses: [200, 422, 303], requireUploadCleanup: true },
      ] }],
    };
    await writeFile(config, JSON.stringify(selected));
    const verified = await verifyProject(config);
    expect(verified.steps.at(-1)).toMatchObject({ kind: 'submission-suite', exitCode: 0, result: { status: 'verified' } });
    expect(verified.exitCode).toBe(0);
    const altered = JSON.parse(evidence);
    altered.scenarios[1].steps.splice(1, 1);
    await writeFile(saved.reportPath, JSON.stringify(altered));
    expect((await verifyProject(config)).steps.at(-1)).toMatchObject({ exitCode: 2, result: { reason: 'scenario-status-mismatch', scenarioId: 'draft' } });
    const omitted = JSON.parse(evidence);
    omitted.scenarios.pop();
    await writeFile(saved.reportPath, JSON.stringify(omitted));
    expect((await verifyProject(config)).steps.at(-1)).toMatchObject({ exitCode: 3, result: { reason: 'scenario-missing', scenarioId: 'draft' } });
    const workspacePath = join(root, 'workspace.json');
    await writeFile(workspacePath, JSON.stringify({ format: 'typehtml-verify-workspace/1',
      projects: [{ id: 'uploads', root: '.', config: 'verify.json' }] }));
    const workspace = await verifyWorkspace(workspacePath);
    expect(workspace).toMatchObject({ exitCode: 3, projects: [{ id: 'uploads', exitCode: 3 }] });
    const workspaceProject = workspace.projects[0]!;
    expect('report' in workspaceProject && workspaceProject.report.steps.at(-1)).toMatchObject({
      kind: 'submission-suite', exitCode: 3, result: { reason: 'scenario-missing', scenarioId: 'draft' },
    });
    expect(formatVerifyText(workspace)).toContain('submission-suite[0] — incomplete (exit 3)\n    scenario "draft" — scenario-missing');
    const tampered = JSON.parse(evidence);
    tampered.scenarios[1].steps[1].sha256 = 'a'.repeat(64);
    await writeFile(saved.reportPath, JSON.stringify(tampered));
    expect((await verifyProject(config)).steps.at(-1)).toMatchObject({ exitCode: 2, result: { reason: 'capture-digest-or-status-mismatch', scenarioId: 'draft' } });

    const untracked = JSON.parse(evidence);
    const untrackedDraft = untracked.scenarios[1];
    expect(untrackedDraft.id).toBe('draft');
    delete untrackedDraft.uploadCleanup;
    for (const step of untrackedDraft.steps) delete step.uploads;
    await writeFile(saved.reportPath, JSON.stringify(untracked));
    const missingCleanup = await verifyProject(config);
    expect(missingCleanup.exitCode).toBe(3);
    expect(missingCleanup.steps.slice(0, -1).map((step) => step.exitCode)).toEqual([0, 0, 0, 0, 0]);
    expect(missingCleanup.steps.at(-1)).toMatchObject({
      kind: 'submission-suite', exitCode: 3,
      result: { status: 'incomplete', reason: 'upload-cleanup-unverified', scenarioId: 'draft' },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

test('a named target fails before posting when multiple enabled buttons resolve to it', async () => {
  const options = suiteOptions();
  const draft = options.scenarios[1]!;
  let posts = 0;
  const suite = await runFormSubmissionSuite({ ...options, scenarios: [draft],
    async handler(request) {
      if (request.method === 'POST') posts++;
      const response = await options.handler(request);
      const html = (await response.text()).replace(/(<button[^>]*formaction="\/preview"[^>]*>[^<]*<\/button>)/, '$1$1');
      return new Response(html, { status: response.status, headers: response.headers });
    },
  });
  expect(suite.report).toMatchObject({ status: 'failed', scenarios: [
    { id: 'draft', failure: { phase: 'invalid', reason: 'wrong-action' } },
  ] });
  expect(posts).toBe(0);
});

test('suite /3 verifies status-only 403 and redacted 409 evidence with upload cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-submission-rejection-'));
  try {
    const uploads = trackFixtureUploads();
    const actions = defineNativeFormActions(primary, { additionalActions: [{ form: draft, label: 'Draft', formNoValidate: true }] });
    const view = defineNativeFormView(primary, actions.viewOptions);
    const common = { allowedOrigins: [origin], uploadStore: uploads.store, csrfToken: () => token, authenticate: () => ({}), authorize: () => true,
      project: (value: unknown) => value, success: () => ({ location: '/done' }) };
    let deniedExecutions = 0;
    const denied = createSchemaFormHandler(primary, { ...common, verifyCsrf: () => false, execute: () => { deniedExecutions++; return 'unexpected'; } });
    const conflict = createSchemaFormHandler(draft, { ...common, execute: () => { throw new FormHttpError(409, 'CONFLICT'); } });
    const html = (status: number) => new Response(view.render(token), { status, headers: { 'content-type': 'text/html' } });
    const submission = { entries: [['title', 'private name']] as const, files: [{ field: 'attachment', contents: new Blob(['private data']), filename: 'private.txt' }] };
    const suite = await runFormSubmissionSuite({ format: 'typehtml-submission-fixture/3', origin, uploads, redactFields: ['title'],
      scenarios: [
        { id: 'denied', formId: primary.id, action: primary, submitter: 'primary',
          initial: { path: '/edit', id: 'denied-get', bindings: [actions.binding] },
          rejected: { ...submission, expectedStatus: 403 } },
        { id: 'conflict', formId: primary.id, action: draft, submitter: 'secondary', skipValidation: true,
          initial: { path: '/edit', id: 'conflict-get', bindings: [actions.binding] },
          rejected: { ...submission, expectedStatus: 409, capture: { id: 'conflict-post', bindings: [actions.binding] } } },
      ],
      async handler(request) {
        if (request.method === 'GET') return html(200);
        if (new URL(request.url).pathname === primary.path) return denied(request);
        const response = await conflict(request);
        if (response.status !== 409) return response;
        await response.body?.cancel();
        return html(409);
      },
    });
    expect(suite.report.status).toBe('passed');
    expect(deniedExecutions).toBe(0);
    expect(uploads.snapshot()).toEqual({ opened: 2, disposed: 2, failed: 0 });
    expect(suite.report.scenarios[0]?.steps[1]).toEqual({ phase: 'rejected', httpStatus: 403, uploads: 1 });
    expect(suite.report.scenarios[1]?.steps[1]).toMatchObject({ phase: 'rejected', httpStatus: 409, uploads: 1, stateId: 'conflict-post' });
    expect(suite.collection?.snapshots.map(({ capture }) => capture.httpStatus)).toEqual([200, 200, 409]);
    const names = ['primary', 'draft'];
    for (const [index, action] of [primary, draft].entries()) {
      const contractPath = join(root, names[index]! + '.json');
      await writeFile(contractPath, JSON.stringify(schemaFormWireManifest(action)));
      await generateFiles({ contractPath, outDir: join(root, names[index]!), rootDir: root });
    }
    const saved = await writeFormSubmissionSuite(suite, { root, directory: join(root, 'capture'),
      inputs: names.map((name) => ({ kind: 'form-projection', path: name + '/form-check.generated.json' })),
    });
    const evidence = await readFile(saved.reportPath, 'utf8');
    expect(evidence + await readFile(join(root, 'capture', 'conflict-post.html'), 'utf8')).not.toMatch(/private name|private data|private.txt|local-fixture-token/);
    const states = ['denied-get', 'conflict-get', 'conflict-post'];
    const configPath = join(root, 'verify.json');
    const config = {
      format: 'typehtml-verify/3', doctor: { config: saved.configPath, states },
      generation: names.map((id) => ({ id, source: id + '.json', outDir: id })),
      comparisons: names.map((id) => ({ id, before: id + '.json', after: id + '.json' })),
      contracts: [primary, draft].map((action, index) => ({ generation: names[index], comparison: names[index],
        actions: states.map((stateId) => ({ stateId, formId: primary.id, actionId: action.id })),
      })),
      submissionSuites: [{ path: saved.reportPath, required: [
        { id: 'denied', formId: primary.id, actionId: primary.id, statuses: [200, 403], requireUploadCleanup: true },
        { id: 'conflict', formId: primary.id, actionId: draft.id, statuses: [200, 409], requireUploadCleanup: true, requireRejectionCapture: true },
      ] }],
    };
    await writeFile(configPath, JSON.stringify(config));
    const verified = await verifyProject(configPath);
    expect(verified.exitCode).toBe(0);
    expect(verified.steps.at(-1)).toMatchObject({ kind: 'submission-suite', result: { status: 'verified' } });
    const changed = JSON.parse(evidence);
    changed.scenarios[1].steps[1].httpStatus = 403;
    await writeFile(saved.reportPath, JSON.stringify(changed));
    expect((await verifyProject(configPath)).steps.at(-1)).toMatchObject({ exitCode: 2, result: { reason: 'scenario-status-mismatch' } });
    const absent = JSON.parse(evidence);
    delete absent.scenarios[1].steps[1].stateId;
    delete absent.scenarios[1].steps[1].sha256;
    await writeFile(saved.reportPath, JSON.stringify(absent));
    expect((await verifyProject(configPath)).steps.at(-1)).toMatchObject({
      exitCode: 3, result: { reason: 'rejection-capture-missing', scenarioId: 'conflict' },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

function canonicalSuite() {
  const contract = defineFormContract({
    format: 'typehtml-form/2', formId: 'shared', primaryActionId: 'save',
    fields: { title: { type: 'string', minLength: 2, required: true } },
    actions: {
      save: { path: '/edit', label: 'Save', output: 'opaque' },
      preview: { path: '/edit', label: 'Preview', output: 'opaque', formNoValidate: true },
    },
  });
  const save = bindContractAction(contract, 'save', { input: validator, output: validator });
  const preview = bindContractAction(contract, 'preview', { input: validator, output: validator });
  const { view, binding } = defineContractFormView(contract, save);
  const executed: string[] = [];
  const post = createContractFormRouter(contract, {
    allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => token,
  }, register => {
    const configure = (actionId: string) => ({
      authorize: () => true,
      execute: () => { executed.push(actionId); return actionId; },
      project: (result: string) => result,
      success: () => ({ location: '/' + actionId }),
      errors: { view },
    });
    return { save: register(save, configure('save')), preview: register(preview, configure('preview')) };
  });
  const scenarios = (['save', 'preview'] as const).map((id) => ({
    id, formId: contract.definition.formId, action: { id, path: '/edit' },
    actionIdentity: contract.actions[id],
    submitter: id === 'save' ? 'primary' as const : 'secondary' as const,
    skipValidation: id === 'preview',
    initial: { id: id + '-initial', path: '/', bindings: [binding] },
    invalid: { id: id + '-invalid', bindings: [binding], entries: [['title', 'x']] as const },
    corrected: { entries: [['title', 'fixed']] as const, location: '/' + id },
  }));
  const handler = (request: Request) => request.method === 'GET'
    ? new Response(view.render(token), { headers: { 'content-type': 'text/html' } })
    : post(request);
  return { format: 'typehtml-submission-fixture/3' as const, scenarios, handler, origin, executed };
}

test('suite /3 exercises both canonical buttons that POST to the same path', async () => {
  const { executed, ...options } = canonicalSuite();
  const { report } = await runFormSubmissionSuite(options);
  expect(report.status).toBe('passed');
  expect(report.scenarios.map(scenario => [scenario.action.id, scenario.steps.map(step => step.httpStatus)])).toEqual([
    ['save', [200, 422, 303]], ['preview', [200, 422, 303]],
  ]);
  expect(executed).toEqual(['save', 'preview']);
});

test('canonical scenarios reject ambiguous rendered tokens and incorrect response identities', async () => {
  const { executed, handler, ...options } = canonicalSuite();
  const preview = options.scenarios[1]!;
  const duplicated = await runFormSubmissionSuite({
    ...options, scenarios: [preview],
    handler(request) {
      expect(request.method).toBe('GET');
      return new Response('<form id="shared" action="/edit" method="post">' +
        '<input type="hidden" name="_bc_csrf" value="local-fixture-token">' +
        '<button name="_bc_action" value="preview" formnovalidate>First</button>' +
        '<button name="_bc_action" value="preview" formnovalidate>Second</button></form>',
      { headers: { 'content-type': 'text/html' } });
    },
  });
  expect(duplicated.report.scenarios[0]?.failure).toEqual({ phase: 'invalid', reason: 'wrong-action' });
  for (const status of [422, 303]) {
    const wrong = await runFormSubmissionSuite({
      ...options, scenarios: [preview],
      async handler(request) {
        const response = await handler(request);
        if (response.status === status) response.headers.set('typehtml-contract', '0'.repeat(64));
        return response;
      },
    });
    expect(wrong.report.scenarios[0]?.failure).toEqual({ phase: status === 422 ? 'invalid' : 'corrected', reason: 'wrong-action' });
  }
  expect(executed).toEqual(['preview']);
});
