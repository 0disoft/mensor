import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindSchemaForm, defineNativeFormActions, defineNativeFormView, defineWireForm, STRUCTURED_SUBMISSION_MEDIA_TYPE } from '../src/index.ts';
import { generateFiles } from '../src/generate.ts';
import { composeNativeFormVerification, defineNativeFormVerification, observePlaywrightInvalidDom, observePlaywrightResponse,
  trackPlaywrightPosts, writeBrowserSubmissionEvidence,
  type BrowserSubmissionEvidenceOptionsV2, type BrowserSubmissionEvidenceOptionsV3 } from '../src/testing/index.ts';
import { verifyProject } from '../src/verify.ts';
import { formatVerifyText } from '../src/verify-format.ts';
import { verifyWorkspace } from '../src/verify-workspace.ts';

const origin = 'https://browser-fixture.test';

test('Playwright observations keep redirect headers without reading the redirect body or recording cookies', async () => {
  const observation = await observePlaywrightResponse({
    request: () => ({ method: () => 'POST' }), url: () => origin + '/save', status: () => 303,
    headerValue: async name => name === 'location' ? '/done' : name === 'set-cookie' ? 'never-capture=this' : null,
    text: async () => { throw new Error('Playwright cannot read the body of a redirect'); },
  });
  expect(observation.request).toEqual({ method: 'POST', url: origin + '/save' });
  expect(observation.response.status).toBe(303);
  expect(observation.response.headers.get('location')).toBe('/done');
  expect(observation.response.headers.has('set-cookie')).toBe(false);
  expect(observation.response.body).toBeNull();
  let listener: ((request: { method(): string }) => void) | undefined;
  const tracker = trackPlaywrightPosts({ on: (_event, subscribed) => { listener = subscribed; },
    off: (_event, subscribed) => { if (listener === subscribed) listener = undefined; } });
  listener?.({ method: () => 'GET' });
  listener?.({ method: () => 'POST' });
  listener?.({ method: () => 'POST' });
  expect(tracker.count()).toBe(2);
  tracker.dispose();
  expect(listener).toBeUndefined();
  let url = origin + '/edit';
  await expect(observePlaywrightInvalidDom({ url: () => url, content: async () => '<html></html>',
    locator: () => ({ count: async () => { url = origin + '/done'; return 1; } }) })).rejects.toThrow('page navigated');
});
const fields = { name: { type: 'string', required: true } } as const;
const save = defineWireForm({ id: 'profile.save', path: '/save', fields });
const preview = defineWireForm({ id: 'profile.preview', path: '/preview', fields });
const native = defineNativeFormActions(save, {
  additionalActions: [{ form: preview, label: 'Preview', formNoValidate: true }],
});
const identity = { '~standard': { version: 1 as const, vendor: 'fixture', validate: (value: unknown) => ({ value }) } };
const view = defineNativeFormView(bindSchemaForm(save, { input: identity, output: identity }), native.viewOptions);
const contracts = {
  [save.id]: { source: 'save.json', baseline: 'save.json', outDir: 'generated-save' },
  [preview.id]: { source: 'preview.json', baseline: 'preview.json', outDir: 'generated-preview' },
};
const scenarios = [{
  id: 'preview', actionId: preview.id,
  initial: { id: 'initial', path: '/edit' },
  invalid: { id: 'invalid', entries: [['name', '']] as const },
  corrected: { entries: [['name', 'Ada']] as const, location: '/done' },
}];

function observation(path: string, method: string, status: number) {
  return {
    request: { url: origin + path + '?transient=fixture-query', method },
    response: new Response(status === 303 ? null : view.render('fixture-token'), {
      status, headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
  };
}

function browserOptions() {
  return { origin, javaScriptEnabled: false as const, redactFields: ['name'], scenarios: [{
    id: 'preview', binding: native.binding, action: preview,
    initial: { ...observation('/edit', 'GET', 200), stateId: 'initial' },
    invalid: { ...observation('/preview', 'POST', 422), stateId: 'invalid' },
    corrected: observation('/preview', 'POST', 303),
  }] };
}

async function fixture(run: (parent: string, root: string) => Promise<void>) {
  const parent = await mkdtemp(join(tmpdir(), 'typehtml-browser-evidence-'));
  try {
    const root = join(parent, 'app');
    await mkdir(root);
    await run(parent, root);
  } finally { await rm(parent, { recursive: true, force: true }); }
}

async function writeContracts(root: string) {
  for (const wire of [save, preview]) {
    const action = contracts[wire.id]!;
    const contractPath = join(root, action.source);
    await writeFile(contractPath, JSON.stringify(wire.definition));
    await generateFiles({ contractPath, outDir: join(root, action.outDir), rootDir: root });
  }
}

const pairedDestination = '/done?outcome=saved#result';
function pairedOptions(): BrowserSubmissionEvidenceOptionsV3 {
  const post = (status: number, contentType: string, body: string | null, location?: string) => ({
    request: { method: 'POST', url: origin + preview.path },
    response: new Response(body, { status, headers: { 'content-type': contentType, ...(location === undefined ? {} : { location }) } }),
  });
  return { origin, format: 'typehtml-browser-submission/3', redactFields: ['name'], scenarios: [{
    id: 'preview', binding: native.binding, action: preview,
    native: {
      initial: { ...observation('/edit', 'GET', 200), stateId: 'native-initial' },
      invalid: { ...post(422, 'text/html', view.render('fixture-token')), stateId: 'native-invalid' },
      success: { ...post(303, 'text/html', null, pairedDestination), destinationUrl: origin + pairedDestination },
    },
    enhanced: {
      initial: { ...observation('/edit', 'GET', 200), stateId: 'enhanced-initial' },
      invalid: { ...post(422, STRUCTURED_SUBMISSION_MEDIA_TYPE, '{"wireOnly":"do not save"}'),
        dom: { stateId: 'enhanced-dom', url: origin + '/edit?transient=fixture-query', html: view.render('fixture-token') } },
      success: { ...post(200, STRUCTURED_SUBMISSION_MEDIA_TYPE, null), location: pairedDestination, destinationUrl: origin + pairedDestination },
    },
    hostObservations: { nativeInvalidPosts: 1, nativeSuccessPosts: 1, enhancedInvalidPosts: 1, enhancedSuccessPosts: 1, enhancedSummaryFocused: true },
  }] };
}

test('pairs native and enhanced outcomes and verifies the separate network 422 and DOM digest', async () => fixture(async (_parent, root) => {
  await writeContracts(root);
  const plan = defineNativeFormVerification(save, native, { contracts, scenarios });
  const saved = await writeBrowserSubmissionEvidence(pairedOptions(), { root, directory: join(root, 'capture'), inputs: plan.inputs });
  const ids = { nativeInitialStateId: 'native-initial', nativeInvalidStateId: 'native-invalid',
    enhancedInitialStateId: 'enhanced-initial', enhancedDomStateId: 'enhanced-dom' };
  const states = Object.values(ids);
  const base = plan.config({ doctorConfig: 'capture/doctor.config.json' });
  const configFile = join(root, 'verify.json');
  await writeFile(configFile, JSON.stringify({ ...base, doctor: { ...base.doctor, states }, contracts: base.contracts.map(({ actions, ...contract }) => ({
    ...contract, actions: states.map((stateId) => ({ ...actions[0]!, stateId })),
  })), browserEvidence: { path: 'capture/browser-submissions.json', profile: 'v3', required: [{
    id: 'preview', formId: save.id, actionId: preview.id, location: pairedDestination, ...ids,
  }] } }));
  expect(saved.report.scenarios[0]?.enhanced.invalid).toMatchObject({ path: '/preview', httpStatus: 422, dom: { path: '/edit', httpStatus: 200 } });
  expect(await readFile(join(root, 'capture', 'enhanced-dom.html'), 'utf8')).not.toContain('fixture-token');
  expect(await readFile(saved.reportPath, 'utf8')).not.toContain('wireOnly');
  const passed = await verifyProject(configFile);
  expect(passed.status).toBe('passed');
  expect(passed.links).toHaveLength(8);
  expect(passed.steps.find(({ kind }) => kind === 'browser-evidence')).toMatchObject({ exitCode: 0, result: { status: 'verified' } });

  // Change independent pieces of the on-disk evidence so verify must check each link.
  const corruptions: readonly [string, (draft: ReturnType<typeof JSON.parse>) => void][] = [
    ['browser-action-mismatch', (row) => { row.enhanced.invalid.path = '/save'; }],
    ['browser-destination-mismatch', (row) => { row.enhanced.success.location = row.native.success.location = '/unexpected'; }],
    ['browser-document-path-mismatch', (row) => { row.enhanced.invalid.dom.path = '/other'; }],
    ['capture-digest-or-status-mismatch', (row) => { row.enhanced.invalid.dom.sha256 = '0'.repeat(64); }],
    ['browser-post-count-mismatch', (row) => { row.hostObservations.enhancedInvalidPosts = 2; }],
    ['browser-summary-focus-missing', (row) => { row.hostObservations.enhancedSummaryFocused = false; }],
  ];
  for (const [reason, corrupt] of corruptions) {
    const changed = JSON.parse(JSON.stringify(saved.report));
    corrupt(changed.scenarios[0]);
    await writeFile(saved.reportPath, JSON.stringify(changed));
    const rejected = await verifyProject(configFile);
    expect(rejected.steps.find(({ kind }) => kind === 'browser-evidence')).toMatchObject({ exitCode: 2, result: { reason } });
  }
}));

test('paired writer rejects a mismatching browser destination or DOM URL before writing evidence', async () => fixture(async (_parent, root) => {
  const destination = { root, directory: join(root, 'capture'), inputs: [] };
  const original = pairedOptions();
  const row = original.scenarios[0]!;
  await expect(writeBrowserSubmissionEvidence({ ...original, scenarios: [{ ...row, enhanced: { ...row.enhanced, success: {
    ...row.enhanced.success, destinationUrl: origin + '/incorrect',
  } } }] }, destination)).rejects.toThrow('does not match the response destination');
  await expect(writeBrowserSubmissionEvidence({ ...original, scenarios: [{ ...row, enhanced: { ...row.enhanced, invalid: {
    ...row.enhanced.invalid, dom: { ...row.enhanced.invalid.dom, url: origin + '/edit?transient=other' },
  } } }] }, destination)).rejects.toThrow('share the initial document URL');
  expect(await readdir(root)).toEqual([]);
}));

test('derives a secondary selection and every Doctor link from the native action declaration', () => {
  const plan = defineNativeFormVerification(save, native, { contracts, scenarios });
  expect(plan.scenarios[0]).toMatchObject({ submitter: 'secondary', skipValidation: true, action: { id: preview.id, path: preview.path },
    invalid: { bindings: [native.binding] } });
  const config = plan.config({ doctorConfig: 'capture/doctor.config.json', submissionReport: 'suite.json' });
  expect(config.contracts.map((item) => [item.generation, item.comparison, item.actions.map(({ actionId }) => actionId)])).toEqual([
    ['action-1', 'action-1', [save.id, save.id]], ['action-2', 'action-2', [preview.id, preview.id]],
  ]);
  expect(config.submissionSuites?.[0]?.required[0]).toEqual({ id: 'preview', formId: save.id, actionId: preview.id, statuses: [200, 422, 303] });
  expect(Object.hasOwn(config, 'browserEvidence')).toBe(false);
  expect(() => defineNativeFormVerification(save, native, { contracts: { [save.id]: contracts[save.id]! }, scenarios })).toThrow('explicit contract');
});

const newsletter = defineWireForm({ id: 'newsletter.save', path: '/newsletter', fields: { name: { type: 'string' } } });
function newsletterPlan(outDir = 'generated-newsletter', id = 'newsletter', initialId = 'newsletter-initial') {
  return defineNativeFormVerification(newsletter, defineNativeFormActions(newsletter), {
    contracts: { [newsletter.id]: { source: 'newsletter.json', baseline: 'newsletter.json', outDir, stepId: 'save' } },
    scenarios: [{ ...scenarios[0]!, id, actionId: newsletter.id, initial: { id: initialId, path: '/subscribe' }, invalid: {
      ...scenarios[0]!.invalid, id: 'newsletter-invalid',
    } }],
  });
}

test('composes scoped steps, keeping links attached to the originating form and evidence IDs unchanged', () => {
  const profile = defineNativeFormVerification(save, native, { contracts, scenarios });
  const subscription = newsletterPlan();
  const plan = composeNativeFormVerification({ profile, subscription });
  const options = { root: '..', doctorConfig: 'capture/doctor.config.json', submissionReport: 'capture/submission-fixture.json',
    browserReport: 'capture/browser-submissions.json' };
  const config = plan.config(options);
  expect(config.format).toBe('typehtml-verify/3');
  expect(config.root).toBe('..');
  const ids = ['profile-action-1', 'profile-action-2', 'subscription-save'] as const;
  expect(config.generation.map(({ id }) => id)).toEqual([...ids]);
  expect(config.comparisons.map(({ id }) => id)).toEqual([...ids]);
  expect(composeNativeFormVerification({ subscription, profile }).config(options).generation.map(({ id }) => id))
    .toEqual([ids[2], ids[0], ids[1]]);
  expect(plan.inputs.map(({ path }) => path)).toEqual([
    'generated-save/form-check.generated.json', 'generated-preview/form-check.generated.json', 'generated-newsletter/form-check.generated.json',
  ]);
  expect(plan.scenarios.map(({ id, submitter }) => [id, submitter])).toEqual([['preview', 'secondary'], ['newsletter', 'primary']]);
  expect(config.contracts.map(({ generation, comparison, actions }) => [generation, comparison,
    actions.map(({ stateId, formId, actionId }) => [stateId, formId, actionId])])).toEqual([
    [ids[0], ids[0], [['initial', save.id, save.id], ['invalid', save.id, save.id]]],
    [ids[1], ids[1], [['initial', save.id, preview.id], ['invalid', save.id, preview.id]]],
    [ids[2], ids[2], [['newsletter-initial', newsletter.id, newsletter.id], ['newsletter-invalid', newsletter.id, newsletter.id]]],
  ]);
  expect(config.submissionSuites?.[0]?.required.map(({ id, statuses }) => [id, statuses])).toEqual([
    ['preview', [200, 422, 303]], ['newsletter', [200, 422, 303]],
  ]);
  expect(config.browserEvidence?.required.map(({ id, initialStateId, invalidStateId }) => [id, initialStateId, invalidStateId])).toEqual([
    ['preview', 'initial', 'invalid'], ['newsletter', 'newsletter-initial', 'newsletter-invalid'],
  ]);
});

test('rejects composed capture and output collisions before running any fixture', () => {
  const profile = defineNativeFormVerification(save, native, { contracts, scenarios });
  expect(() => composeNativeFormVerification({})).toThrow('scenario count');
  expect(() => composeNativeFormVerification({ profile, Profile: newsletterPlan() })).toThrow('verification namespace');
  expect(() => composeNativeFormVerification({ ['a'.repeat(100)]: profile })).toThrow('composed verification step ID');
  expect(() => composeNativeFormVerification({ profile, subscription: newsletterPlan('tmp\\..\\Generated-Preview\\') })).toThrow('generation output');
  expect(() => composeNativeFormVerification({ profile, subscription: newsletterPlan('generated-preview/nested') })).toThrow('generation output');
  expect(() => composeNativeFormVerification({ profile, subscription: newsletterPlan('generated-newsletter', 'Preview') })).toThrow('scenario ID');
  expect(() => composeNativeFormVerification({ profile, subscription: newsletterPlan('generated-newsletter', 'newsletter', 'INITIAL') })).toThrow('capture state ID');
  const duplicateAction = defineNativeFormVerification(newsletter, defineNativeFormActions(newsletter), {
    contracts: { [newsletter.id]: { source: 'newsletter.json', baseline: 'newsletter.json', outDir: 'duplicate-newsletter' } },
    scenarios: [{ ...scenarios[0]!, actionId: newsletter.id }],
  });
  expect(() => composeNativeFormVerification({ subscription: newsletterPlan(), duplicateAction })).toThrow('duplicate verification action ID');
});

test('checks portable browser evidence in a workspace and detects a semantic or digest mismatch', async () => fixture(async (parent, root) => {
  const plan = defineNativeFormVerification(save, native, { contracts, scenarios });
  const config = plan.config({ doctorConfig: 'capture/doctor.config.json', browserReport: 'capture/browser-submissions.json' });
  await writeContracts(root);
  const destination = { root, directory: join(root, 'capture'), inputs: plan.inputs };
  const saved = await writeBrowserSubmissionEvidence(browserOptions(), destination);
  const reportJson = await readFile(saved.reportPath, 'utf8');
  expect(reportJson).not.toContain(origin);
  expect(reportJson).not.toContain('fixture-query');
  expect(await readFile(join(destination.directory, 'invalid.html'), 'utf8')).not.toContain('fixture-token');
  expect(await readFile(join(destination.directory, 'capture-metadata.json'), 'utf8')).not.toContain('fixture-query');
  await writeFile(join(root, 'verify.json'), JSON.stringify(config));

  const relocated = join(parent, 'relocated');
  await rename(root, relocated);
  const evidencePath = join(relocated, 'capture/browser-submissions.json');
  const verifyPath = join(relocated, 'verify.json');
  const workspacePath = join(parent, 'workspace.json');
  await writeFile(workspacePath, JSON.stringify({ format: 'typehtml-verify-workspace/1',
    projects: [{ id: 'app', root: 'relocated', config: 'verify.json' }] }));
  expect(await verifyWorkspace(workspacePath)).toMatchObject({ exitCode: 0, projects: [{
    report: { steps: [{ exitCode: 0 }, { exitCode: 0 }, { exitCode: 0 }, { exitCode: 0 }, { exitCode: 0 },
      { kind: 'browser-evidence', exitCode: 0, result: { status: 'verified' } }],
    },
  }] });

  const [scenario] = saved.report.scenarios;
  const [initial, invalid, corrected] = scenario!.steps;
  const edits = [
    { steps: [{ ...initial, sha256: '0'.repeat(64) }, invalid, corrected], reason: 'capture-digest-or-status-mismatch' },
    { steps: [{ ...initial, path: '/other' }, invalid, corrected], reason: 'browser-capture-path-mismatch' },
    { steps: [initial, invalid, { ...corrected, path: save.path }], reason: 'browser-action-mismatch' },
  ];
  for (const { steps, reason } of edits) {
    await writeFile(evidencePath, JSON.stringify({ ...saved.report, scenarios: [{ ...scenario, steps }] }));
    const rejected = await verifyProject(verifyPath);
    expect(rejected.exitCode).toBe(2);
    expect(rejected.steps.at(-1)).toMatchObject({ kind: 'browser-evidence', result: { status: 'conflict', reason, scenarioId: 'preview' } });
    expect(formatVerifyText(rejected)).toContain(reason);
  }
  await writeFile(evidencePath, JSON.stringify({
    ...saved.report, scenarios: [{ ...scenario, steps: [initial, invalid, { ...corrected, httpStatus: 200 }] }],
  }));
  const malformed = await verifyProject(verifyPath);
  expect(malformed.steps.at(-1)).toMatchObject({ kind: 'browser-evidence', exitCode: 2, error: 'invalid browser submission request or status sequence' });
  await rename(evidencePath, evidencePath + '.saved');
  expect((await verifyProject(verifyPath)).steps.at(-1)).toMatchObject({
    kind: 'browser-evidence', exitCode: 3, result: { status: 'incomplete', reason: 'browser-evidence-missing' },
  });
  const { browserEvidence: _browserEvidence, ...withoutBrowser } = config;
  await writeFile(verifyPath, JSON.stringify(withoutBrowser));
  const existing = await verifyProject(verifyPath);
  expect(existing.exitCode).toBe(0);
  expect(existing.steps.some(({ kind }) => kind === 'browser-evidence')).toBe(false);
}));

test('rejects unobserved POST routes before writing browser artifacts', async () => fixture(async (_parent, root) => {
  const options = browserOptions();
  options.scenarios[0]!.corrected = observation(save.path, 'POST', 303);
  const directory = join(root, 'capture');
  await expect(writeBrowserSubmissionEvidence(options, { root, directory, inputs: [
    { kind: 'form-projection', path: 'generated/form-check.generated.json' },
  ] })).rejects.toThrow('different action');
  expect(await Bun.file(join(directory, 'browser-submissions.json')).exists()).toBe(false);
}));

test('verifies opt-in /2 browser flows and saves HTML only for 200 and 422', async () => fixture(async (parent, root) => {
  const plan = defineNativeFormVerification(save, native, { contracts, scenarios });
  await writeContracts(root);
  const outcomes = [303, 422, 403, 409] as const;
  const posts = outcomes.map((status) => observation(preview.path, 'POST', status));
  const selected = outcomes.map((status, index) => {
    const id = 'submit-' + status;
    const initialStateId = id + '-initial';
    const invalidStateId = status === 422 ? id + '-invalid' : undefined;
    const initial = { ...observation('/edit', 'GET', 200), stateId: initialStateId };
    const invalid = invalidStateId === undefined ? {} : { stateId: invalidStateId };
    return {
      scenario: { id, binding: native.binding, action: preview, steps: [initial, { ...posts[index]!, ...invalid }] as const },
      required: { id, formId: save.id, actionId: preview.id, statuses: [200, status],
        initialStateId, ...(invalidStateId === undefined ? {} : { invalidStateId }) },
    };
  });
  const destination = { root, directory: join(root, 'capture'), inputs: plan.inputs };
  const saved = await writeBrowserSubmissionEvidence({
    format: 'typehtml-browser-submission/2', origin, javaScriptEnabled: false, redactFields: ['name'],
    scenarios: selected.map(({ scenario }) => scenario),
  }, destination);
  expect(saved.report.format).toBe('typehtml-browser-submission/2');
  expect(saved.report.scenarios.map(({ steps }) => steps.map(({ httpStatus }) => httpStatus))).toEqual(outcomes.map((status) => [200 as const, status]));
  const required = selected.map((item) => item.required);
  const states = required.flatMap(({ initialStateId, invalidStateId }) => invalidStateId === undefined ? [initialStateId] : [initialStateId, invalidStateId]);
  expect((await readdir(destination.directory)).filter((file) => file.endsWith('.html')).sort()).toEqual(states.map((id) => id + '.html').sort());
  for (const [index, status] of outcomes.entries()) {
    if (status === 422) continue;
    expect(posts[index]!.response.bodyUsed).toBe(false);
    expect(saved.report.scenarios[index]?.steps[1]).toEqual({ method: 'POST', path: preview.path, httpStatus: status });
  }

  const base = plan.config({ doctorConfig: 'capture/doctor.config.json' });
  const config = {
    ...base,
    doctor: { ...base.doctor, states },
    contracts: base.contracts.map((link) => ({
      ...link, actions: states.map((stateId) => ({ ...link.actions[0]!, stateId })),
    })),
    browserEvidence: { path: 'capture/browser-submissions.json', profile: 'v2', required },
  };
  const moved = join(parent, 'moved');
  await rename(root, moved);
  const reportPath = join(moved, config.browserEvidence.path);
  const verifyPath = join(moved, 'verify.json');
  await writeFile(verifyPath, JSON.stringify(config));
  const passed = await verifyProject(verifyPath);
  expect(passed.exitCode).toBe(0);
  expect(passed.steps.at(-1)).toMatchObject({ kind: 'browser-evidence', exitCode: 0, result: { status: 'verified' } });

  const forbidden = saved.report.scenarios[2]!;
  const writeForbidden = (post: object) => writeFile(reportPath, JSON.stringify({
    ...saved.report, scenarios: saved.report.scenarios.map((scenario) => scenario === forbidden
      ? { ...scenario, steps: [scenario.steps[0], post] } : scenario),
  }));
  const forbiddenPost = forbidden.steps[1]!;
  for (const [details, reason] of [
    [{ httpStatus: 409 }, 'browser-status-sequence-mismatch'],
    [{ path: save.path }, 'browser-action-mismatch'],
  ] as const) {
    await writeForbidden({ ...forbiddenPost, ...details });
    expect((await verifyProject(verifyPath)).steps.at(-1)).toMatchObject({
      kind: 'browser-evidence', exitCode: 2, result: { reason, scenarioId: 'submit-403' },
    });
  }
  await writeForbidden({ ...forbiddenPost, stateId: 'extra', sha256: '0'.repeat(64) });
  expect((await verifyProject(verifyPath)).steps.at(-1)).toMatchObject({
    kind: 'browser-evidence', exitCode: 2, error: 'invalid browser submission evidence record',
  });
  await writeFile(reportPath, JSON.stringify(saved.report));
  const { initialStateId, invalidStateId, id, formId, actionId } = required[1]!;
  await writeFile(verifyPath, JSON.stringify({ ...config, browserEvidence: { path: config.browserEvidence.path,
    required: [{ id, formId, actionId, initialStateId, invalidStateId }] } }));
  expect((await verifyProject(verifyPath)).steps.at(-1)).toMatchObject({
    kind: 'browser-evidence', exitCode: 2, error: 'invalid browser submission evidence profile',
  });
}));

test('rejects a captured body on a status-only /2 step before writing evidence', async () => fixture(async (_parent, root) => {
  const options: BrowserSubmissionEvidenceOptionsV2 = {
    format: 'typehtml-browser-submission/2', origin, javaScriptEnabled: false, scenarios: [{
      id: 'rejected', binding: native.binding, action: preview, steps: [
        { ...observation('/edit', 'GET', 200), stateId: 'initial' },
        { ...observation(preview.path, 'POST', 409), stateId: 'rejected' },
      ],
    }],
  };
  const directory = join(root, 'capture');
  await expect(writeBrowserSubmissionEvidence(options, { root, directory, inputs: [
    { kind: 'form-projection', path: 'generated/form-check.generated.json' },
  ] })).rejects.toThrow('status-only browser steps cannot supply a capture');
  expect(await Bun.file(join(directory, 'browser-submissions.json')).exists()).toBe(false);
}));
