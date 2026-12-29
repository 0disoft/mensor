import { expect, spyOn, test } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { bindContractAction, createIdempotencyKey, createSchemaFormHandler, defineContractFormView, defineFormContract, executeIdempotent, idempotencyDigest, InMemoryIdempotencyStore, readFormActionIdentity } from '../src/index.ts';
import { CONTRACT_SUBMISSION_MEDIA_TYPE, encodeRowKey, keyedFieldName, rowOrderName, sendStructuredSubmission, STRUCTURED_SUBMISSION_MEDIA_TYPE, SubmissionHttpError, SubmissionTransportError } from '../src/browser.ts';
import { writeFormOutputConsumerEvidence, defineContractVerification, defineContractBrowserVerification, writeContractPlaywrightEvidence, type BrowserEvidenceEngine,
  type BrowserSubmissionMatrixReport, type BrowserSubmissionReportV4, type ContractPlaywrightRecording } from '../src/testing/index.ts';
import { compareFormFiles } from '../src/contract/form-diff.ts';
import { migrateFormContract } from '../src/contract/migrate-form.ts';
import { generateFiles } from '../src/generate.ts';
import { verifyProject } from '../src/verify.ts';
import { formatVerifyText } from '../src/verify-format.ts';
import { IncrementalBindings } from '../src/doctor/incremental.ts';
import { verifyWorkspace } from '../src/verify-workspace.ts';
import { measureVerification } from '../src/verify-metrics.ts';
import { decodeKeyedEntries } from '../src/form/keyed-transport.ts';
import { getPreparedFormTransport } from '../src/form/transport.ts';

const origin = 'https://typehtml-v1.invalid';
const csrf = 'fixture-csrf-value';
const output = { type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'string' } } } as const;
const contract = defineFormContract({ format: 'typehtml-form/2', formId: 'checkout', primaryActionId: 'save',
  actions: { save: { path: '/save', label: 'Save', output }, preview: { path: '/preview', label: 'Preview', output: 'opaque', formNoValidate: true } },
  fields: { name: { type: 'string', required: true, minLength: 1 } }, limits: { maxEntries: 48 },
  collections: { items: { rowKey: 'key', minItems: 1, maxItems: 3, fields: {
    key: { type: 'string', required: true, minLength: 1, maxLength: 64 }, qty: { type: 'integer', required: true, minimum: 1 },
  } } },
});
const validator = z.object({ name: z.string().trim().min(1), items: z.array(z.object({ key: z.string(), qty: z.number() })) });
const primary = bindContractAction(contract, 'save', { input: validator });
function makeView(declaration: typeof contract, form: typeof primary) {
  return defineContractFormView(declaration, form, { collectionRows: ({ mode }) => mode === 'initial'
    ? { items: [{ key: 'first', value: { qty: '1' } }, { key: '둘째', value: { qty: '2' } }] } : {} });
}
const native = makeView(contract, primary);

test('canonical output diagnostics report the exact bounds and keep the conservative gate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-output-diff-'));
  const before = join(root, 'before.json');
  const after = join(root, 'after.json');
  const source = (minimum: number, maximum: number) => ({
    ...contract.definition,
    actions: { ...contract.definition.actions, save: { ...contract.definition.actions.save,
      output: { ...output, properties: { receipt: { type: 'integer', minimum, maximum } } } } },
  });
  try {
    await writeFile(before, JSON.stringify(source(1, 400)));
    await writeFile(after, JSON.stringify(source(2, 401)));
    const result = await compareFormFiles(before, after, 'v3', 'save');
    expect(result).toMatchObject({ status: 'unknown', decodedShape: 'unchanged', changes: [{
      path: '/output', wireEffect: 'unknown', outputChanges: [
        { path: '/output/properties/receipt/minimum', before: 1, after: 2, constraint: 'narrowed' },
        { path: '/output/properties/receipt/maximum', before: 400, after: 401, constraint: 'widened' },
      ],
    }] });
    expect((await compareFormFiles(before, after, 'v3', 'preview')).status).toBe('compatible');
  } finally {
    await rm(before, { force: true });
    await rm(after, { force: true });
    await rmdir(root);
  }
});

function fixture(declaration = contract) {
  const primary = bindContractAction(declaration, 'save', { input: validator });
  const preview = bindContractAction(declaration, 'preview', { input: validator, output: z.object({ receipt: z.string() }) });
  const native = makeView(declaration, primary);
  const calls: { action: string; input: z.output<typeof validator> }[] = [];
  function post(form: typeof primary | typeof preview) {
    return createSchemaFormHandler(form, {
      allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => csrf, authorize: () => true,
      execute: ({ input }) => { calls.push({ action: form.id, input }); return { receipt: 'fixture' }; },
      project: value => value, success: ({ receipt }) => ({ location: `/done/${receipt}` }), errors: { view: native.view },
      structuredSubmission: { fields: ['name', 'items[].qty'], values: ['name', 'items[].qty'] },
    });
  }
  return { calls, view: native.view, binding: native.binding, save: post(primary), preview: post(preview) };
}

function body(action = 'save', name = 'fixture', keys = ['둘째', 'first']) {
  const values = new URLSearchParams({ _bc_csrf: csrf, _bc_action: action, name });
  for (const key of keys) {
    values.append(rowOrderName('items'), encodeRowKey(key));
    values.append(keyedFieldName('items', key, 'key'), key);
    values.append(keyedFieldName('items', key, 'qty'), key === 'first' ? '1' : '2');
  }
  return values;
}

function request(path: string, values: URLSearchParams, enhanced = false) {
  return new Request(origin + path, { method: 'POST', body: values, headers: { Origin: origin, ...(enhanced ? { Accept: CONTRACT_SUBMISSION_MEDIA_TYPE } : {}) } });
}

test('canonical actions keep ordered decoded values and return stable 422 addresses', async () => {
  const { save, preview, calls } = fixture();
  const html = native.view.render(csrf);
  expect(html).toContain('id="checkout"');
  expect(html).toContain(`name="${keyedFieldName('items', '둘째', 'qty')}"`);
  expect(html).toContain('name="_bc_action" value="preview"');
  const success = await save(request('/save', body()));
  expect(success.status).toBe(303);
  expect(readFormActionIdentity(success.headers).contractSha256).toBe(contract.actions.save.contractSha256);
  expect(calls).toEqual([{ action: 'save', input: { name: 'fixture', items: [{ key: '둘째', qty: 2 }, { key: 'first', qty: 1 }] } }]);

  const wrong = body('preview');
  expect((await save(request('/save', wrong))).status).toBe(400);
  const address = keyedFieldName('items', '둘째', 'qty');
  wrong.set(address, '0');
  const errorPage = await preview(request('/preview', wrong));
  expect(errorPage.status).toBe(422);
  expect(await errorPage.text()).toContain(`name="${address}"`);
  const result = await sendStructuredSubmission(request('/preview', wrong, true), { action: contract.actions.preview, fetch: preview });
  expect(result.status).toBe('invalid');
  if (result.status !== 'invalid') throw new Error('expected 422 result');
  expect(result.state.fieldErrors[address]).toEqual(['Check this field.']);
  expect(result.state.rawValues[address]).toBe('0');
  expect(result.state.rawValues[keyedFieldName('items', '둘째', 'key')]).toBeUndefined();
  expect(calls).toHaveLength(1);
  await expect(sendStructuredSubmission(request('/preview', wrong, true), { action: contract.actions.save, fetch: preview })).rejects.toThrow('does not match');
});

test('rejects index addresses and inconsistent row order before executing a v1 handler', async () => {
  const { save, calls } = fixture();
  const cases = [
    (data: URLSearchParams) => data.append('items[0].qty', '1'),
    (data: URLSearchParams) => data.append(rowOrderName('items'), encodeRowKey('둘째')),
    (data: URLSearchParams) => data.set(keyedFieldName('items', 'first', 'key'), 'different'),
    (data: URLSearchParams) => data.delete(rowOrderName('items')),
  ];
  for (const edit of cases) {
    const data = body();
    edit(data);
    expect((await save(request('/save', data))).status).toBe(400);
  }
  expect(calls).toHaveLength(0);
});

test('reuses the validated row token for stable addresses of omitted fields', () => {
  const transport = getPreparedFormTransport(primary.fields, primary.collections);
  const key = '품목-둘째';
  const token = encodeRowKey(key);
  const entries = [{ key: rowOrderName('items'), value: token }, { key: keyedFieldName('items', key, 'key'), value: key }];
  const original = TextEncoder.prototype.encode;
  let encodings = 0;
  const observed = spyOn(TextEncoder.prototype, 'encode').mockImplementation(function (this: TextEncoder, value) {
    if (value === key) encodings++;
    return original.call(this, value);
  });
  try {
    const decoded = decodeKeyedEntries(transport, entries);
    expect(decoded.business).toEqual([{ key: 'items[0].key', value: key }]);
    expect(encodings).toBe(1);
    expect(decoded.names.get('items[0].qty')).toBe(`items{${token}}.qty`);
    expect(encodings).toBe(1);
  } finally { observed.mockRestore(); }
});

test('recovers a lost v1 response with the original scope and rejects a v0 enhanced request', async () => {
  const keyed = defineFormContract({ ...contract.definition, protocol: { requestKey: 'required' } });
  const form = bindContractAction(keyed, 'save', { input: validator });
  const store = new InMemoryIdempotencyStore();
  let writes = 0;
  const submit = createSchemaFormHandler(form, {
    allowedOrigins: [origin], authenticate: () => ({ id: 'fixture' }), csrfToken: () => csrf, authorize: () => true,
    async execute({ input, principal, requestKey, request: { signal } }) {
      if (requestKey === undefined) throw new Error('missing request key');
      return (await executeIdempotent({ store, scope: principal.id + ':save', key: requestKey, inputDigest: idempotencyDigest(input), signal,
        authorize: () => true, execute: () => ({ receipt: String(++writes) }),
      })).value;
    },
    project: value => value, success: ({ receipt }) => ({ location: '/receipt/' + receipt }), structuredSubmission: {},
  });
  const input = body();
  input.set('_bc_request', createIdempotencyKey());
  const rejected = request('/save', input);
  rejected.headers.set('Accept', STRUCTURED_SUBMISSION_MEDIA_TYPE);
  expect((await submit(rejected)).status).toBe(406);
  expect(writes).toBe(0);
  await expect(sendStructuredSubmission(request('/save', input, true), { action: keyed.actions.save, failureDetails: true, async fetch(value) {
    const saved = await submit(value);
    expect(saved.status).toBe(200);
    await saved.body?.cancel();
    throw new Error('synthetic disconnect after commit');
  } })).rejects.toBeInstanceOf(SubmissionTransportError);
  expect(writes).toBe(1);
  const recovered = await sendStructuredSubmission(request('/save', input, true), { action: keyed.actions.save, fetch: submit });
  expect(recovered).toMatchObject({ status: 'success', location: '/receipt/1' });
  input.set('name', 'changed');
  await expect(sendStructuredSubmission(request('/save', input, true), { action: keyed.actions.save, fetch: submit, failureDetails: true })).rejects.toBeInstanceOf(SubmissionHttpError);
  const changed = await submit(request('/save', input, true));
  expect(changed.status).toBe(409);
  expect(writes).toBe(1);
});

test('migrates an explicit flat action with its public output and refuses ambiguous groups', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-v1-migrate-'));
  try {
    const flat = { format: 'typehtml-form/1', id: 'save', path: '/save', input: output, output };
    await writeFile(join(root, 'flat.json'), JSON.stringify(flat));
    await writeFile(join(root, 'wire.json'), JSON.stringify({ format: 'typehtml-wire-form/1', id: 'preview', path: '/preview', fields: { name: { type: 'string' } } }));
    const plan = join(root, 'plan.json');
    const base = { format: 'typehtml-form-migration/1', formId: 'checkout', primaryActionId: 'save' };
    const first = { source: 'flat.json', label: 'Save' };
    await writeFile(plan, JSON.stringify({ ...base, actions: [first] }));
    const migrated = await migrateFormContract(plan);
    expect(migrated.actions.save?.output).toEqual(output);
    expect(migrated.fields.receipt).toEqual({ type: 'string', required: true });
    await writeFile(plan, JSON.stringify({ ...base, actions: [first, { source: 'wire.json', label: 'Preview' }] }));
    await expect(migrateFormContract(plan)).rejects.toThrow('different transport declarations');
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function recordCanonicalEvidence(root: string, declaration = contract, engines?: readonly BrowserEvidenceEngine[],
  editedInitial?: { id: string; engine: BrowserEvidenceEngine }, shared = false,
) {
  const paths = { source: 'form.json', baseline: 'baseline.json', outDir: 'generated' };
  const selection = {
    ...(engines === undefined ? {} : { requiredEngines: engines, stableIds: true }), scenarios: [
    { id: 'save-check', actionId: 'save', location: '/done/fixture' }, { id: 'preview-check', actionId: 'preview', location: '/done/fixture' },
  ] };
  const paired = shared ? defineContractVerification(declaration, paths).browser(selection)
    : defineContractBrowserVerification(declaration, { ...paths, ...selection });
  const app = fixture(declaration);
  const recordings = await Promise.all(paired.runs.map(async ({ id, engine, action, location }): Promise<ContractPlaywrightRecording> => {
    const submit = action.id === 'save' ? app.save : app.preview;
    const initial = (suffix = '') => ({ request: { method: 'GET', url: origin + '/' },
      response: new Response(app.view.render(csrf) + suffix, { headers: { 'content-type': 'text/html' } }),
    });
    const marker = engine === undefined ? '' : `<!-- ${engine}:${id} -->`;
    const change = editedInitial?.id === id && editedInitial.engine === engine ? '<!-- capture changed -->' : '';
    const post = async (name: string, enhanced: boolean) => ({ request: { method: 'POST', url: origin + action.path }, response: await submit(request(action.path, body(action.id, name), enhanced)) });
    const invalid = await post(' ', false);
    const destinationUrl = origin + location;
    return { id, engine, binding: app.binding,
      native: { initial: initial(marker + change), invalid, success: { ...await post('fixture', false), destinationUrl }, invalidPosts: 1, successPosts: 1 },
      enhanced: { initial: initial(), invalid: await post(' ', true), success: { ...await post('fixture', true), destinationUrl }, invalidPosts: 1, successPosts: 1,
        dom: { url: origin + '/', html: await invalid.response.clone().text(), summaryFocused: true },
      },
    };
  }));
  const directory = join(root, 'captures');
  const { config, configPath: verify } = await writeContractPlaywrightEvidence(paired, {
    origin, redactFields: ['name', 'items[].qty'], recordings: recordings.reverse(),
  }, { root, directory, configPath: join(root, 'verify.json') });
  const reportPath = join(directory, 'browser-submissions.json');
  expect(config.browserEvidence.path).toBe(reportPath);
  const report: BrowserSubmissionReportV4 | BrowserSubmissionMatrixReport = JSON.parse(await readFile(reportPath, 'utf8'));
  return { verify, reportPath, report };
}

test('Playwright evidence rolls back a failed config publication and permits retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-config-failure-'));
  const target = join(root, 'verify.json');
  try {
    await mkdir(target);
    await writeFile(join(target, 'existing'), 'keep');
    await expect(recordCanonicalEvidence(root)).rejects.toMatchObject({ syscall: 'rename' });
    expect(await readdir(root)).toEqual(['verify.json']);
    expect(await readFile(join(target, 'existing'), 'utf8')).toBe('keep');
    await rm(target, { recursive: true });
    const saved = await recordCanonicalEvidence(root);
    expect(JSON.parse(await readFile(target, 'utf8')).browserEvidence.path).toBe(saved.reportPath);
    const report = await readFile(saved.reportPath, 'utf8');
    await expect(recordCanonicalEvidence(root)).rejects.toThrow('already exists');
    expect(await readFile(saved.reportPath, 'utf8')).toBe(report);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Fetch generation is additive, checks freshness and preserves unrelated files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-fetch-generate-'));
  const contractPath = join(root, 'form.json');
  const outDir = join(root, 'generated');
  const generation = { contractPath, outDir, rootDir: root };
  const fetchGeneration = { ...generation, withFetch: true };
  const file = 'form-definition.fetch.ts';
  const path = join(outDir, file);
  try {
    await writeFile(contractPath, JSON.stringify(contract.definition));
    const existing = (await generateFiles(generation)).files;
    const snapshot = await Promise.all(existing.map(name => readFile(join(outDir, name), 'utf8')));
    expect(await generateFiles({ ...fetchGeneration, check: true })).toMatchObject({ status: 'stale', files: [file] });
    await writeFile(path, 'export const handwritten = true;');
    await expect(generateFiles(fetchGeneration)).rejects.toThrow('unrelated files');
    expect(await readFile(path, 'utf8')).toBe('export const handwritten = true;');
    await rm(path);
    expect(await generateFiles(fetchGeneration)).toMatchObject({ status: 'written', files: [...existing, file] });
    const generated = await readFile(path, 'utf8');
    expect(generated).toContain("import { defineFormContract } from '@0disoft/typehtml/fetch'");
    expect(await Promise.all(existing.map(name => readFile(join(outDir, name), 'utf8')))).toEqual(snapshot);
    expect((await generateFiles({ ...fetchGeneration, check: true })).status).toBe('current');

    await writeFile(path, generated.replaceAll('\n', '\r\n'));
    expect(await generateFiles({ ...fetchGeneration, check: true })).toMatchObject({ status: 'stale', files: [file] });
    expect((await generateFiles({ ...generation, check: true })).status).toBe('current');
    await generateFiles(fetchGeneration);
    expect(await readFile(path, 'utf8')).toBe(generated);

    await writeFile(contractPath, JSON.stringify({ ...contract.definition, multipart: {}, uploads: { attachment: { required: true } } }));
    expect((await generateFiles(fetchGeneration)).status).toBe('written');
    const multipart = await readFile(path, 'utf8');
    expect(multipart).toContain('"multipart": {');
    expect(multipart).toContain('"attachment": {');
    expect((await generateFiles({ ...fetchGeneration, check: true })).status).toBe('current');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('verify/4 links generated output and actual POST identities for every action', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-v1-verify-'));
  try {
    const contractPath = join(root, 'form.json');
    const baseline = join(root, 'baseline.json');
    await writeFile(contractPath, JSON.stringify(contract.definition));
    await writeFile(baseline, JSON.stringify(contract.definition));
    const generation = { contractPath, outDir: join(root, 'generated'), rootDir: root };
    expect((await generateFiles(generation)).status).toBe('written');
    expect((await generateFiles({ ...generation, check: true })).status).toBe('current');
    expect((await compareFormFiles(baseline, contractPath, 'v3', 'preview')).status).toBe('compatible');
    const evidence = await recordCanonicalEvidence(root);
    const { verify } = evidence;
    const checked = await verifyProject(verify);
    if (checked.exitCode !== 0) throw new Error(JSON.stringify({ error: checked.error, links: checked.links?.filter(link => link.status !== 'verified').map(({ actionId, stateId, reason }) => ({ actionId, stateId, reason })),
      steps: checked.steps.map(step => ({ kind: step.kind, exit: step.exitCode,
        detail: 'error' in step ? step.error : step.exitCode === 0 ? undefined : step.kind === 'doctor' ? step.result.report : step.result,
      })),
    }));
    const browserStep = checked.steps.find(step => step.kind === 'browser-evidence');
    expect(browserStep).toBeDefined();
    if (browserStep && 'result' in browserStep) expect(browserStep.result).not.toHaveProperty('scenarioDiagnostics');
    expect(checked.links?.every(link => link.status === 'verified')).toBe(true);
    expect(checked.links).toHaveLength(16);
    const config = JSON.parse(await readFile(verify, 'utf8'));
    config.generation[0].withFetch = 'true';
    await writeFile(verify, JSON.stringify(config));
    expect(await verifyProject(verify)).toMatchObject({ exitCode: 2, error: '$.generation[0].withFetch must be a boolean' });
    config.generation[0].withFetch = true;
    await writeFile(verify, JSON.stringify(config));
    const absent = await verifyProject(verify);
    expect(absent.steps[0]).toMatchObject({ kind: 'generation', exitCode: 1, result: { files: ['form-definition.fetch.ts'] } });
    await generateFiles({ ...generation, withFetch: true });
    const withFetch = await verifyProject(verify);
    expect(withFetch.exitCode).toBe(0);
    expect(withFetch.steps[0]?.inputs.some(input => input.path.endsWith('form-definition.fetch.ts'))).toBe(true);
    const saveComparison = config.comparisons.find((step: { actionId: string }) => step.actionId === 'save');
    saveComparison.profile = 'v6';
    saveComparison.failOn = 'breaking';
    const { items } = contract.definition.collections;
    await writeFile(baseline, JSON.stringify({ ...contract.definition, collections: { items: {
      ...items, fields: { ...items.fields, qty: { ...items.fields.qty, required: false } },
    } } }));
    await writeFile(verify, JSON.stringify(config));
    const v6 = await verifyProject(verify);
    expect(v6.exitCode).toBe(1);
    expect(v6.steps.find(step => step.id === saveComparison.id)).toMatchObject({
      kind: 'comparison', exitCode: 1, result: { format: 'typehtml-form-diff/6', changes: [
        { path: '/collections/items/fields/qty', wireEffect: 'breaking', transportWitness: { after: { code: 'REQUIRED' } } },
      ] },
    });
    await writeFile(baseline, JSON.stringify(contract.definition));
    const report = await readFile(evidence.reportPath, 'utf8');
    expect(report).not.toContain(csrf);
    await writeFile(evidence.reportPath, report.replace(contract.actions.save.contractSha256, 'a'.repeat(64)));
    const tampered = await verifyProject(verify);
    expect(tampered.exitCode).toBe(2);
    expect(JSON.stringify(tampered)).toContain('browser-contract-action-mismatch');
    await writeFile(evidence.reportPath, report.replace('typehtml-browser-submission/4', 'typehtml-browser-submission/3'));
    expect((await verifyProject(verify)).exitCode).toBe(2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('contract verification can preserve capture and comparison IDs across declaration reordering', () => {
  const scenarios = [
    { id: 'save-check', actionId: 'save', location: '/done/fixture' }, { id: 'preview-check', actionId: 'preview', location: '/done/fixture' },
  ];
  const paths = { source: 'form.json', baseline: 'baseline.json', outDir: 'generated' };
  const configPaths = { doctorConfig: 'doctor.json', browserReport: 'browser.json' };
  const legacy = defineContractBrowserVerification(contract, { ...paths, scenarios });
  expect(legacy.scenarios[0]!.captureIds.nativeInitialStateId).toBe('pair-1-native');
  expect(legacy.config(configPaths).comparisons.map(({ id }) => id)).toEqual(['action-1', 'action-2']);
  expect(legacy.config(configPaths).browserEvidence).not.toHaveProperty('details');

  const first = defineContractBrowserVerification(contract,
    { ...paths, scenarios, stableIds: true, requiredEngines: ['chromium', 'firefox'] });
  const reordered = defineFormContract({ ...contract.definition, actions: { preview: contract.definition.actions.preview!, save: contract.definition.actions.save! } });
  const second = defineContractBrowserVerification(reordered,
    { ...paths, scenarios: [...scenarios].reverse(), stableIds: true, requiredEngines: ['firefox', 'chromium'] });
  const captureIds = (plan: typeof first) => Object.fromEntries(plan.runs.map(({ id, engine, captureIds }) => [engine + ':' + id, captureIds]));
  const comparisonIds = (plan: typeof first) => Object.fromEntries(plan.config(configPaths).comparisons.map(({ id, actionId }) => [actionId, id]));
  expect(captureIds(first)).toEqual(captureIds(second));
  expect(comparisonIds(first)).toEqual(comparisonIds(second));
  expect(new Set(first.config(configPaths).doctor.states).size).toBe(16);
  expect(() => defineContractBrowserVerification(contract, { ...paths, scenarios, requiredEngines: ['firefox', 'firefox'] })).toThrow('unique browser evidence engine');
});

test('verify/4 matrix checks the same scenarios independently in each required browser engine', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-browser-matrix-'));
  try {
    const contractPath = join(root, 'form.json');
    await writeFile(contractPath, JSON.stringify(contract.definition));
    await writeFile(join(root, 'baseline.json'), JSON.stringify(contract.definition));
    await generateFiles({ contractPath, outDir: join(root, 'generated'), rootDir: root });
    const { verify, reportPath, report } = await recordCanonicalEvidence(root, contract, ['chromium', 'firefox']);
    if (report.format !== 'typehtml-browser-submission-matrix/1') throw new Error('expected matrix evidence');
    const [chromium, firefox] = report.engines;
    const check = async (expected: 0 | 2 | 3) => {
      const checked = await verifyProject(verify);
      expect(checked.exitCode).toBe(expected);
      return checked.steps.find(step => step.kind === 'browser-evidence');
    };
    expect((await check(0))).toMatchObject({ result: { status: 'verified', scenarios: [
      { id: 'save-check', engine: 'chromium' }, { id: 'preview-check', engine: 'chromium' },
      { id: 'save-check', engine: 'firefox' }, { id: 'preview-check', engine: 'firefox' },
    ] } });
    for (const { engine, scenarios } of report.engines) {
      for (const { id, native } of scenarios) {
        const captured = await readFile(join(root, 'captures', native.initial.stateId + '.html'), 'utf8');
        expect(captured).toContain(`<!-- ${engine}:${id} -->`);
      }
    }
    await writeFile(reportPath, JSON.stringify({ ...report, engines: [chromium] }));
    expect(await check(3)).toMatchObject({ result: { status: 'incomplete', scenarioId: 'save-check', engine: 'firefox' } });
    await writeFile(reportPath, JSON.stringify({ ...report, engines: [{ ...chromium, engine: 'firefox' }, firefox] }));
    expect(await check(2)).toHaveProperty('error');
    await writeFile(reportPath, JSON.stringify({ ...report, engines: [chromium, { ...chromium, engine: 'firefox' }] }));
    expect(await check(2)).toHaveProperty('error');
    await writeFile(reportPath, JSON.stringify({ format: 'typehtml-browser-submission/4', scenarios: chromium!.scenarios }));
    expect(await check(2)).toHaveProperty('error');

    await writeFile(reportPath, JSON.stringify({ ...report, engines: [
      { ...chromium, scenarios: [chromium!.scenarios[0]!] },
      { ...firefox, scenarios: firefox!.scenarios.map(scenario => scenario.id === 'save-check' ?
        { ...scenario, native: { ...scenario.native, invalid: { ...scenario.native.invalid, sha256: 'a'.repeat(64) } } } : scenario) },
    ] }));
    const checked = await verifyProject(verify);
    expect(checked.exitCode).toBe(2);
    expect(checked.steps.find(step => step.kind === 'browser-evidence')).toMatchObject({ result: {
      status: 'conflict', scenarioId: 'save-check', engine: 'firefox', scenarioDiagnostics: [
        { id: 'save-check', actionId: 'save', engine: 'chromium', status: 'verified' },
        { id: 'preview-check', actionId: 'preview', engine: 'chromium', status: 'incomplete', reason: 'scenario-missing', path: reportPath },
        { id: 'save-check', actionId: 'save', engine: 'firefox', status: 'conflict', reason: 'capture-digest-or-status-mismatch',
          path: expect.stringContaining(firefox!.scenarios[0]!.native.invalid.stateId + '.html') },
        { id: 'preview-check', actionId: 'preview', engine: 'firefox', status: 'verified' },
      ],
    } });
    expect(formatVerifyText(checked)).toContain('chromium scenario "preview-check", action "preview" — scenario-missing');

    await writeFile(reportPath, JSON.stringify(report));
    const workspace = join(root, 'workspace.json');
    await writeFile(workspace, JSON.stringify({ format: 'typehtml-verify-workspace/2', sharedInputs: [],
      projects: [{ id: 'fixture', root: '.', config: 'verify.json', runtimeInputs: ['form.json'] }] }));
    const options = { checkpoint: join(root, 'checkpoint.json'), environment: 'fixture' };
    expect((await verifyWorkspace(workspace, options)).exitCode).toBe(0);
    const { result, phases } = await measureVerification(() => verifyWorkspace(workspace, options));
    const { incremental, ...warm } = result;
    expect(incremental?.checkpoint).toBe('unchanged');
    expect(phases.generation).toMatchObject({ reads: 6, parses: 1 });
    expect(phases.doctor?.reads).toBeGreaterThan(0);
    expect(phases.doctor?.parses).toBe(0);
    expect(phases.recheck?.reads).toBeGreaterThan(0);
    expect(incremental?.projects[0]?.reused.scenarios).toEqual(['chromium:save-check', 'chromium:preview-check', 'firefox:save-check', 'firefox:preview-check']);
    expect(JSON.parse(JSON.stringify(warm))).toEqual(JSON.parse(JSON.stringify(await verifyWorkspace(workspace))));

    await rm(join(root, 'captures'), { recursive: true, force: true });
    await recordCanonicalEvidence(root, contract, ['chromium', 'firefox'], { engine: 'firefox', id: 'save-check' });
    const { incremental: changed, ...partial } = await verifyWorkspace(workspace, options);
    expect(partial.exitCode).toBe(0);
    expect(changed?.projects[0]).toMatchObject({ mode: 'partial', doctorBindingsReused: 15, reused: { doctor: false,
      scenarios: ['chromium:save-check', 'chromium:preview-check', 'firefox:preview-check'],
    } });
    expect(JSON.parse(JSON.stringify(partial))).toEqual(JSON.parse(JSON.stringify(await verifyWorkspace(workspace))));
    expect(formatVerifyText({ ...partial, incremental: changed })).toContain('reused Doctor bindings: 15');

    const acceptedCheckpoint = await readFile(options.checkpoint);
    await rm(join(root, 'captures'), { recursive: true, force: true });
    await recordCanonicalEvidence(root, contract, ['chromium', 'firefox'], { engine: 'chromium', id: 'preview-check' });
    const nativeInitial = join(root, 'captures', chromium!.scenarios[0]!.native.initial.stateId + '.html');
    const originalHtml = await readFile(nativeInitial);
    const lookup = IncrementalBindings.prototype.get;
    let editedDuringReplay = false;
    const edit = spyOn(IncrementalBindings.prototype, 'get').mockImplementation(function (this: IncrementalBindings, key) {
      const entry = lookup.call(this, key);
      if (entry !== undefined && !editedDuringReplay) {
        editedDuringReplay = true;
        appendFileSync(nativeInitial, '<!-- changed during verification -->');
      }
      return entry;
    });
    try {
      const interrupted = await verifyWorkspace(workspace, options);
      expect(editedDuringReplay).toBe(true);
      expect(interrupted.exitCode).not.toBe(0);
      expect(interrupted.incremental?.projects[0]).toMatchObject({ mode: 'full', fallback: 'evidence-changed-during-verification' });
      expect(await readFile(options.checkpoint)).toEqual(acceptedCheckpoint);
    } finally {
      edit.mockRestore();
      await writeFile(nativeInitial, originalHtml);
    }

    await rm(reportPath);
    expect(await check(3)).toMatchObject({ result: { reason: 'browser-evidence-missing', scenarioDiagnostics: [
      { id: 'save-check', engine: 'chromium', status: 'incomplete', path: reportPath },
      { id: 'preview-check', engine: 'chromium', status: 'incomplete' },
      { id: 'save-check', engine: 'firefox', status: 'incomplete' },
      { id: 'preview-check', engine: 'firefox', status: 'incomplete' },
    ] } });

    const config = JSON.parse(await readFile(verify, 'utf8'));
    config.browserEvidence.required.pop();
    await writeFile(verify, JSON.stringify(config));
    expect(await verifyProject(verify)).toMatchObject({ exitCode: 2, error: expect.stringContaining('same scenarios') });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('incremental verification matches full gates and only reuses unchanged action dependencies', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'typehtml-incremental-'));
  try {
    const root = join(workspace, 'app');
    await mkdir(join(root, 'runtime'), { recursive: true });
    const config = join(workspace, 'workspace.json');
    const options = { checkpoint: join(workspace, 'checkpoint.json'), environment: 'fixture-environment' };
    const common = join(workspace, 'shared-hooks.mjs');
    const app = join(root, 'runtime', 'host.mjs');
    await writeFile(common, '// shared hooks');
    await writeFile(app, '// application hooks');
    await writeFile(config, JSON.stringify({
      format: 'typehtml-verify-workspace/2', sharedInputs: ['shared-hooks.mjs'],
      projects: [{ id: 'app', root: 'app', config: 'verify.json', runtimeInputs: ['runtime'] }],
    }));
    const contractPath = join(root, 'form.json');
    const baseline = join(root, 'baseline.json');
    async function materialize(declaration: typeof contract) {
      await writeFile(contractPath, JSON.stringify(declaration.definition));
      await writeFile(baseline, JSON.stringify(declaration.definition));
      await generateFiles({ contractPath, outDir: join(root, 'generated'), rootDir: root });
      await rm(join(root, 'captures'), { recursive: true, force: true });
      return recordCanonicalEvidence(root, declaration);
    }
    async function gate() {
      const actual = await verifyWorkspace(config, options);
      const { incremental, ...fullShape } = actual;
      const full = await verifyWorkspace(config);
      expect(JSON.parse(JSON.stringify(fullShape))).toEqual(JSON.parse(JSON.stringify(full)));
      return actual;
    }
    await materialize(contract);
    const cold = await gate();
    expect(cold).toMatchObject({ exitCode: 0, incremental: { checkpoint: 'written', fallback: 'checkpoint-missing', projects: [{ mode: 'full' }] } });
    const warm = await gate();
    expect(warm.incremental?.projects[0]?.reused).toEqual({ doctor: true, comparisons: ['action-1', 'action-2'], scenarios: ['save-check', 'preview-check'] });
    await writeFile(baseline, JSON.stringify(contract.definition, null, 2) + '\n');
    const reformattedBaseline = await gate();
    expect(reformattedBaseline.exitCode).toBe(0);
    expect(reformattedBaseline.incremental?.projects[0]?.reused.comparisons).toEqual(['action-1', 'action-2']);

    // Keep the accepted baseline in sync for this controlled fixture so a
    // comparison finding does not obscure verification of the proof selection.
    const narrowedOutput = defineFormContract({ ...contract.definition, actions: {
      ...contract.definition.actions, save: { ...contract.definition.actions.save, output: {
        ...output, properties: { receipt: { type: 'string', maxLength: 12 } },
      } },
    } });
    expect(narrowedOutput.actions.preview.contractSha256).toBe(contract.actions.preview.contractSha256);
    expect(narrowedOutput.actions.save.contractSha256).not.toBe(contract.actions.save.contractSha256);
    await materialize(narrowedOutput);
    const single = await gate();
    expect(single.exitCode).toBe(0);
    expect(single.incremental?.projects[0]?.reused).toEqual({ doctor: false, comparisons: ['action-1'], scenarios: ['preview-check'] });

    const sharedField = defineFormContract({ ...narrowedOutput.definition, fields: {
      name: { ...contract.definition.fields.name, maxLength: 40 },
    } });
    const evidence = await materialize(sharedField);
    const allActions = await gate();
    expect(allActions.exitCode).toBe(0);
    expect(allActions.incremental?.projects[0]?.reused).toEqual({ doctor: false, comparisons: [], scenarios: [] });

    const previousCheckpoint = await readFile(options.checkpoint);
    const validEvidence = await readFile(evidence.reportPath, 'utf8');
    await writeFile(evidence.reportPath, validEvidence.replace(sharedField.actions.save.contractSha256, 'b'.repeat(64)));
    const invalid = await gate();
    expect(invalid).toMatchObject({ exitCode: 2, incremental: { checkpoint: 'unchanged' } });
    expect(JSON.stringify(invalid)).toContain('browser-contract-action-mismatch');
    expect(await readFile(options.checkpoint)).toEqual(previousCheckpoint);
    await writeFile(evidence.reportPath, validEvidence);

    await writeFile(join(root, 'runtime', 'added.mjs'), '// new input under a declared directory');
    expect((await gate()).incremental?.projects[0]).toMatchObject({ mode: 'full', fallback: 'runtime-inputs-changed' });
    await writeFile(common, '// changed shared hooks');
    expect((await gate()).incremental).toMatchObject({ fallback: 'shared-inputs-changed', projects: [{ mode: 'full' }] });
    const environmentChanged = await verifyWorkspace(config, { ...options, environment: 'another-runner' });
    expect(environmentChanged.incremental).toMatchObject({ fallback: 'environment-changed', projects: [{ mode: 'full' }] });
    await rm(common);
    expect((await gate()).incremental).toMatchObject({ fallback: 'shared-inputs-unavailable', checkpoint: 'unavailable', projects: [{ mode: 'full' }] });
    await writeFile(common, '// changed shared hooks');

    await writeFile(options.checkpoint, '{"unrelated":true}');
    expect((await gate()).incremental).toMatchObject({ fallback: 'checkpoint-unavailable', checkpoint: 'unavailable', projects: [{ mode: 'full' }] });
    expect(await readFile(options.checkpoint, 'utf8')).toBe('{"unrelated":true}');
  } finally { await rm(workspace, { recursive: true, force: true }); }
}, 60_000);

test('shared verification plans link v6 browser evidence and native selections to every action', async () => {
  const paths = { source: 'form.json', baseline: 'baseline.json', outDir: 'generated' };
  const plan = defineContractVerification(contract, paths);
  const cases = ['save', 'preview'].map(actionId => ({ id: actionId, actionId,
    initial: { id: actionId + '-initial', path: '/', bindings: [fixture(contract).binding] },
    corrected: { entries: [], location: '/done/fixture' },
  }));
  expect(plan.native(cases).map(s => [s.submitter, s.actionIdentity.actionId])).toEqual([['primary', 'save'], ['secondary', 'preview']]);
  expect(() => plan.native(cases.slice(1))).toThrow('each contract action');
  expect(() => plan.native([...cases, cases[0]!])).toThrow('unique');
  expect(() => plan.native([{ ...cases[0]!, actionId: 'missing' }])).toThrow('unknown');
  const reordered = defineFormContract({ ...contract.definition, actions: { preview: contract.definition.actions.preview!, save: contract.definition.actions.save! } });
  const custom = defineContractVerification(reordered, { ...paths, comparison: { profile: 'v4', failOn: 'breaking' }, generation: { withFetch: true } });
  const config = custom.browser({ scenarios: cases.map(({ id, actionId }) => ({ id, actionId, location: '/done/fixture' })) })
    .config({ doctorConfig: 'doctor.json', browserReport: 'browser.json' });
  expect(config.generation[0]?.withFetch).toBe(true);
  for (const step of config.comparisons) {
    expect(step).toMatchObject({ profile: 'v4', failOn: 'breaking', id: plan.comparisons.find(c => c.actionId === step.actionId)!.id });
  }
  const root = await mkdtemp(join(tmpdir(), 'typehtml-shared-plan-'));
  try {
    for (const file of [paths.source, paths.baseline]) await writeFile(join(root, file), JSON.stringify(contract.definition));
    await generateFiles({ contractPath: join(root, paths.source), outDir: join(root, paths.outDir), rootDir: root });
    const { verify } = await recordCanonicalEvidence(root, contract, undefined, undefined, true);
    expect(JSON.parse(await readFile(verify, 'utf8')).comparisons).toEqual(plan.comparisons);
    expect(plan.comparisons.map(c => [c.profile, c.failOn])).toEqual([['v6', 'any-risk'], ['v6', 'any-risk']]);
    expect((await verifyProject(verify)).exitCode).toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('verify/4 reuses strict profiles and drops replay results on baseline changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-replay-cache-'));
  try {
    const contractPath = join(root, 'form.json');
    const baseline = join(root, 'baseline.json');
    await writeFile(contractPath, JSON.stringify(contract.definition));
    await writeFile(baseline, JSON.stringify(contract.definition));
    await generateFiles({ contractPath, outDir: join(root, 'generated'), rootDir: root });
    const { verify } = await recordCanonicalEvidence(root);
    const config = JSON.parse(await readFile(verify, 'utf8'));
    config.comparisons[0].profile = 'v5';
    config.comparisons[1].profile = 'v6';
    await writeFile(verify, JSON.stringify(config));
    const workspace = join(root, 'workspace.json');
    await writeFile(workspace, JSON.stringify({ format: 'typehtml-verify-workspace/2', sharedInputs: [],
      projects: [{ id: 'app', root: '.', config: 'verify.json', runtimeInputs: [] }] }));
    const options = { checkpoint: join(root, 'cache'), environment: 'replay' };
    async function check(exit: 0 | 1, hits: string[]) {
      const { incremental, ...result } = await verifyWorkspace(workspace, options);
      expect(result.exitCode).toBe(exit);
      expect(JSON.stringify(result)).toBe(JSON.stringify(await verifyWorkspace(workspace)));
      expect(incremental?.projects[0]?.reused.comparisons).toEqual(hits);
    }
    await check(0, []);
    await check(0, ['action-1', 'action-2']);
    const items = { ...contract.definition.collections.items, maxItems: 4 };
    await writeFile(baseline, JSON.stringify({ ...contract.definition, collections: { items } }));
    await check(1, []);
    await writeFile(baseline, JSON.stringify(contract.definition));
    await check(0, ['action-1', 'action-2']);

    const upload = { ...contract.definition, multipart: {}, uploads: { attachment: {} } };
    await writeFile(join(root, 'upload-before.json'), JSON.stringify(upload));
    const candidate = join(root, 'upload-after.json');
    await writeFile(candidate, JSON.stringify(upload));
    config.comparisons.push({ id: 'attachment', profile: 'v7', before: 'upload-before.json', after: 'upload-after.json',
      actionId: 'save', failOn: 'breaking' });
    await writeFile(verify, JSON.stringify(config));
    await check(0, []);
    await check(0, ['action-1', 'action-2', 'attachment']);
    await writeFile(candidate, JSON.stringify({ ...upload, actions: { ...upload.actions,
      save: { ...upload.actions.save, validation: { requiredUploads: ['attachment'] } } } }));
    await check(1, ['action-1', 'action-2']);
    const rejected = await verifyProject(verify);
    expect(rejected.steps.find(step => step.id === 'attachment')).toMatchObject({
      exitCode: 1, result: { format: 'typehtml-form-diff/7', changes: [
        { wireEffect: 'breaking', transportWitness: { after: { code: 'REQUIRED' } } },
      ] },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);

test('verify/5 only reuses fresh output proof and preserves full diagnostics and the last successful checkpoint', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-consumer-cache-'));
  try {
    const contractPath = join(root, 'form.json');
    const baseline = join(root, 'baseline.json');
    const workspace = join(root, 'workspace.json');
    const options = { checkpoint: join(root, 'cache'), environment: 'consumer' };
    await writeFile(workspace, JSON.stringify({ format: 'typehtml-verify-workspace/2', sharedInputs: [],
      projects: [{ id: 'app', root: '.', config: 'verify.json', runtimeInputs: [] }] }));
    await writeFile(contractPath, JSON.stringify(contract.definition));
    await writeFile(baseline, JSON.stringify(contract.definition));
    await generateFiles({ contractPath, outDir: join(root, 'generated'), rootDir: root });
    const { verify } = await recordCanonicalEvidence(root, contract, undefined, undefined, true);
    const config = JSON.parse(await readFile(verify, 'utf8'));
    const key = config.comparisons.find((step: { actionId: string }) => step.actionId === 'save').id;
    const spec = { comparison: key, path: 'output.json', requiredSamples: ['receipt'], sources: ['renderer.js'] };
    config.format = 'typehtml-verify/5';
    config.outputConsumers = [spec];
    await writeFile(verify, JSON.stringify(config));
    const renderer = join(root, 'renderer.js');
    await writeFile(renderer, 'original');
    await writeFormOutputConsumerEvidence({
      baseline: contract, candidate: contract, actionId: 'save',
      samples: [{ id: 'receipt', output: { receipt: 'example' } }],
      consumer: { schema: z.object({ receipt: z.string() }), consume() {} },
    }, { root, comparisonId: key, path: spec.path, sources: spec.sources });
    async function check(exit: 0 | 1 | 2 | 3, hit = false, environment = options.environment) {
      const { result: { incremental, ...actual }, phases } = await measureVerification(() => verifyWorkspace(workspace, { ...options, environment }));
      expect(actual.exitCode).toBe(exit);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(await verifyWorkspace(workspace)));
      expect(incremental?.projects[0]?.reused.outputConsumers).toEqual(hit ? [key] : undefined);
      if (hit) expect(phases['output-consumer']?.parses).toBe(0);
      return incremental;
    }
    await check(0);
    await check(0, true);
    const prior = await readFile(options.checkpoint);
    await writeFile(renderer, 'modified');
    await check(3);
    await rm(renderer);
    expect((await check(3))?.projects[0]).toMatchObject({ mode: 'full', fallback: 'consumer-input-unavailable' });
    await writeFile(renderer, 'original');
    const file = join(root, spec.path);
    const evidence = await readFile(file, 'utf8');
    await rm(file);
    expect((await check(3))?.projects[0]).toMatchObject({ mode: 'full', fallback: 'consumer-input-unavailable' });
    await writeFile(file, evidence.replace('"passed"', '"consumer-rejected"'));
    await check(1);
    await writeFile(file, evidence);
    spec.requiredSamples.push('another');
    await writeFile(verify, JSON.stringify(config));
    await check(3);
    spec.requiredSamples.pop();
    await writeFile(verify, JSON.stringify(config));
    const changed = { ...contract.definition.actions.save, path: '/other' };
    await writeFile(baseline, JSON.stringify({ ...contract.definition, actions: { ...contract.definition.actions, save: changed } }));
    const result = await verifyWorkspace(workspace, options);
    expect(JSON.stringify(result.projects)).toContain('action-contract-mismatch');
    expect(result.projects).toEqual((await verifyWorkspace(workspace)).projects);
    expect(await readFile(options.checkpoint)).toEqual(prior);
    await writeFile(baseline, JSON.stringify(contract.definition));
    await check(0, true);
    expect((await check(0, false, 'different'))?.fallback).toBe('environment-changed');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);
