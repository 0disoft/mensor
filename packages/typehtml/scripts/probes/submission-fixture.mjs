import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createSchemaFormHandler, createTemporaryUploadStore, defineNativeFormActions, defineNativeFormView, defineSchemaForm, schemaFormWireManifest } from '@0disoft/typehtml/v1';
import { runFormSubmissionFixture, runFormSubmissionSuite, trackFixtureUploads, writeFormSubmissionFixture, writeFormSubmissionSuite } from '@0disoft/typehtml/testing';

const origin = 'https://fixture.test';
const csrf = 'unpersisted-fixture-csrf';
const identity = { '~standard': { version: 1, vendor: 'package-smoke', validate: (value) => ({ value }) } };
const define = (id, path) => defineSchemaForm({
  id, path, input: identity, output: identity, fields: { title: { type: 'string', minLength: 2, required: true } },
  multipart: {}, uploads: { attachment: { required: true } },
});
const save = define('fixture.save', '/save');
const preview = define('fixture.preview', '/preview');
const view = (action) => defineNativeFormView(save, { additionalActions: [{ form: action, label: 'Preview' }] });
const page = view(preview);
const wrongPage = view(define('fixture.wrong', '/wrong'));
const binding = { formId: save.id, actionId: save.id, additionalActionIds: [preview.id],
  required: true, submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning' };
const auditRoot = await mkdtemp(join(process.cwd(), 'submission-probe-'));
const uploadDirectory = join(auditRoot, 'temporary-uploads');
await mkdir(uploadDirectory);
const baseStore = createTemporaryUploadStore({ directory: uploadDirectory });
const files = [{ field: 'attachment', contents: new Blob(['synthetic fixture bytes']), filename: 'unpersisted.txt' }];

async function run(mode = 'pass') {
  const uploads = trackFixtureUploads(mode === 'cleanup' ? {
    async open(metadata, signal) {
      const handle = await baseStore.open(metadata, signal);
      return { ...handle, async dispose() { await handle.dispose(); throw new Error('synthetic cleanup failure'); } };
    },
  } : baseStore);
  let executions = 0;
  const post = createSchemaFormHandler(preview, {
    allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => csrf, uploadStore: uploads.store,
    authorize: () => true, execute: () => { executions++; return 'ok'; }, project: (value) => value,
    success: () => ({ location: '/done' }), errors: { view: page },
  });
  const result = await runFormSubmissionFixture({
    origin, formId: save.id, action: preview, submitter: 1, uploads, redactFields: ['title'],
    initial: { id: 'initial', path: '/edit', bindings: [binding] },
    invalid: { id: 'invalid', entries: [['title', 'x']], files, bindings: [binding] },
    corrected: { entries: [['title', 'fixed']], files, location: '/done' },
    async handler(request) {
      if (request.method === 'GET') {
        return new Response((mode === 'wrong' ? wrongPage : page).render(csrf), { headers: { 'content-type': 'text/html' } });
      }
      const response = await post(request);
      if (mode !== 'missing') return response;
      await response.body?.cancel();
      return new Response(null, { status: 303, headers: { location: '/done' } });
    },
  });
  assert.equal(executions, mode === 'pass' ? 1 : 0);
  return result;
}

const result = await run();
assert.equal(result.report.status, 'passed');
assert.deepEqual(result.report.steps.map(({ httpStatus, uploads }) => [httpStatus, uploads]), [[200, undefined], [422, 1], [303, 1]]);
for (const [mode, reason] of [['wrong', 'wrong-secondary-action'], ['missing', 'unexpected-status'], ['cleanup', 'upload-cleanup-failed']]) {
  assert.equal((await run(mode)).report.failure?.reason, reason);
}

const cli = resolve('node_modules/@0disoft/typehtml/dist/cli.js');
function command(args) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: auditRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return JSON.parse(result.stdout);
}
const actions = [save, preview];
for (const [index, action] of actions.entries()) {
  await writeFile(join(auditRoot, `form-${index}.json`), JSON.stringify(schemaFormWireManifest(action)));
  assert.equal(command(['generate', '--form', `form-${index}.json`, '--out-dir', `generated-${index}`, '--root', '.']).status, 'written');
}
const states = ['initial', 'invalid'];
const saved = await writeFormSubmissionFixture(result, { root: auditRoot, directory: join(auditRoot, 'capture'),
  inputs: actions.map((_, index) => ({ kind: 'form-projection', path: `generated-${index}/form-check.generated.json` })),
});
const serialized = await readFile(saved.reportPath, 'utf8');
assert.ok(!serialized.includes(csrf) && !serialized.includes('unpersisted.txt') && !serialized.includes('synthetic fixture bytes'));
await writeFile(join(auditRoot, 'verify.json'), JSON.stringify({
  format: 'typehtml-verify/2', doctor: { config: saved.configPath, states },
  generation: actions.map((_, index) => ({ source: `form-${index}.json`, outDir: `generated-${index}` })),
  comparisons: actions.map((_, index) => ({ before: `form-${index}.json`, after: `form-${index}.json` })),
  contracts: actions.map((action, index) => ({ generation: index, comparison: index,
    actions: states.map((stateId) => ({ stateId, formId: save.id, actionId: action.id })),
  })),
  submissionFixtures: [saved.reportPath],
}));
const verification = command(['verify', '--config', 'verify.json']);
assert.equal(verification.steps.at(-1)?.kind, 'submission');
assert.equal(verification.steps.at(-1)?.result.status, 'verified');

const description = defineNativeFormActions(save, { additionalActions: [{ form: preview, label: 'Preview' }] });
const rejectionView = defineNativeFormView(save, description.viewOptions);
const rejectionUploads = trackFixtureUploads(baseStore);
const html = (status) => new Response(rejectionView.render(csrf), { status, headers: { 'content-type': 'text/html' } });
const rejections = await runFormSubmissionSuite({
  format: 'typehtml-submission-fixture/3', origin, uploads: rejectionUploads,
  scenarios: [403, 409].map((status) => ({
    id: `rejection-${status}`, formId: save.id, action: status === 403 ? save : preview,
    submitter: status === 403 ? 'primary' : 'secondary',
    initial: { path: '/edit', id: `get-${status}`, bindings: [description.binding] },
    rejected: { expectedStatus: status, entries: [['title', 'synthetic']], files,
      ...(status === 409 ? { capture: { id: 'conflict-post', bindings: [description.binding] } } : {}) },
  })),
  handler(request) {
    if (request.method === 'GET') return html(200);
    if (new URL(request.url).pathname === save.path) return new Response('denied', { status: 403 });
    return html(409);
  },
});
assert.deepEqual(rejections.report.scenarios.map(({ steps }) => steps.map(({ httpStatus, uploads }) => [httpStatus, uploads])),
  [[[200, undefined], [403, 0]], [[200, undefined], [409, 0]]]);
const rejectionStates = ['get-403', 'get-409', 'conflict-post'];
const rejectionEvidence = await writeFormSubmissionSuite(rejections, { root: auditRoot, directory: join(auditRoot, 'rejections'),
  inputs: actions.map((_, index) => ({ kind: 'form-projection', path: `generated-${index}/form-check.generated.json` })),
});
await writeFile(join(auditRoot, 'verify.json'), JSON.stringify({
  format: 'typehtml-verify/3', doctor: { config: rejectionEvidence.configPath, states: rejectionStates },
  generation: actions.map((_, index) => ({ id: `step-${index}`, source: `form-${index}.json`, outDir: `generated-${index}` })),
  comparisons: actions.map((_, index) => ({ id: `step-${index}`, before: `form-${index}.json`, after: `form-${index}.json` })),
  contracts: actions.map((action, index) => ({ generation: `step-${index}`, comparison: `step-${index}`,
    actions: rejectionStates.map((stateId) => ({ stateId, formId: save.id, actionId: action.id })),
  })),
  submissionSuites: [{ path: rejectionEvidence.reportPath, required: [403, 409].map((status, index) => ({
    id: `rejection-${status}`, formId: save.id, actionId: actions[index].id, statuses: [200, status],
    requireUploadCleanup: true, requireRejectionCapture: status === 409,
  })) }],
}));
const rejectionReport = command(['verify', '--config', 'verify.json']);
assert.equal(rejectionReport.steps.at(-1)?.result.status, 'verified');
console.log(JSON.stringify({ passed: true, rejectionEvidence: true }));
