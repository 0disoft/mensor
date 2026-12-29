import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { bindContractAction, createContractFormRouter, createSchemaFormHandler, createTemporaryUploadStore, defineContractFormView, defineFormContract, readFormActionIdentity } from '../src/index.ts';
import { runDoctor } from '../src/doctor/index.ts';
import { CONTRACT_SUBMISSION_MEDIA_TYPE, readStructuredSubmission } from '../src/form/submission-response.ts';
import { generateFiles } from '../src/generate.ts';
import { getKeyedRowProps } from '../src/browser.ts';
import { collectionFieldId, getNativeSubmitterProps } from '../src/index.ts';

const origin = 'https://shared-form.invalid';
const csrf = 'shared-fixture-token';
const input = z.object({ name: z.string().trim().min(1) });
const receipt = z.object({ selected: z.string() });
const definition = {
  format: 'typehtml-form/2', formId: 'editor', primaryActionId: 'save',
  actions: {
    save: { path: '/edit', label: 'Save', output: 'opaque' },
    preview: { path: '/edit', label: 'Preview', output: 'opaque', formNoValidate: true },
    inspect: { path: '/inspect', label: 'Inspect', output: 'opaque' },
  },
  fields: { name: { type: 'string', required: true } },
  protocol: { requestKey: 'required' },
} as const;

function fixture(multipart = false) {
  const contract = defineFormContract({ ...definition, ...(multipart ? { multipart: {} } : {}) });
  const save = bindContractAction(contract, 'save', { input, output: receipt });
  const preview = bindContractAction(contract, 'preview', { input, output: receipt });
  const inspect = bindContractAction(contract, 'inspect', { input, output: receipt });
  const { view } = defineContractFormView(contract, save);
  const counts = { auth: 0, rate: 0, csrf: 0 };
  const seen: string[] = [];
  const shared = {
    allowedOrigins: [origin],
    authenticate: (request: Request) => { counts.auth++; return request.headers.has('x-test-session') ? { id: 'fixture' } : null; },
    rateLimit: () => { counts.rate++; return { allow: true as const }; },
    csrfToken: () => { counts.csrf++; return csrf; },
  };
  const post = createContractFormRouter(contract, shared, action => {
    const prepare = (form: typeof save) => action(form, {
      authorize: ({ principal }) => principal.id === 'fixture',
      execute: ({ input, requestKey }) => {
        seen.push(`${form.id}:${input.name}:${requestKey}`);
        return { selected: form.id };
      },
      project: result => result, success: ({ selected }) => ({ location: '/done/' + selected }),
      errors: { view }, structuredSubmission: { fields: ['name'] },
    });
    return { save: prepare(save), preview: prepare(preview), inspect: prepare(inspect) };
  });
  return { contract, post, view, counts, seen, shared, save };
}

const key = 'request-key-fixture';

test('custom row and submitter attributes agree with the canonical native renderer', () => {
  const { contract, save, view } = fixture(true);
  const additional = { form: contract.actions.preview.wire.definition, label: 'Preview', formNoValidate: true };
  const primary = getNativeSubmitterProps(save);
  const preview = getNativeSubmitterProps(save, additional);
  expect(primary).toMatchObject({ type: 'submit', name: '_bc_action', value: 'save' });
  expect(preview).toMatchObject({ type: 'submit', formaction: '/edit', formmethod: 'post',
    formenctype: 'multipart/form-data', formnovalidate: true, name: '_bc_action', value: 'preview' });
  expect(view.render(csrf, { requestKey: key })).toContain('formnovalidate name="_bc_action" value="preview"');
  const row = getKeyedRowProps('items', '품목-1', 'key');
  expect(row.order).toMatchObject({ type: 'hidden', name: '_bc_order.items' });
  expect(row.identity).toEqual({ type: 'hidden', name: `items{${row.order.value}}.key`,
    id: collectionFieldId('items', '품목-1', 'key'), value: '품목-1' });
  expect(row.field('quantity')).toEqual({ name: `items{${row.order.value}}.quantity`, id: collectionFieldId('items', '품목-1', 'quantity') });
});
function body(action: string | undefined, multipart: boolean) {
  const values = multipart ? new FormData() : new URLSearchParams();
  values.append('name', 'Editor');
  values.append('_bc_csrf', csrf);
  values.append('_bc_request', key);
  if (action !== undefined) values.append('_bc_action', action);
  return values;
}

function request(data: BodyInit, path = '/edit', headers: Record<string, string> = {}) {
  return new Request(origin + path, { method: 'POST', body: data, headers: { Origin: origin, 'x-test-session': '1', ...headers } });
}

for (const multipart of [false, true]) {
  test(`shared-path router selects one action and rejects ambiguous selectors (${multipart ? 'multipart' : 'urlencoded'})`, async () => {
    const { contract, post, view, seen } = fixture(multipart);
    const html = view.render(csrf, { requestKey: key });
    expect(html).toContain('name="_bc_action" value="save"');
    expect(html).toContain('formaction="/edit"');
    expect(html).toContain('name="_bc_action" value="preview"');
    for (const [token, selected, path] of [[undefined, 'save', '/edit'], ['preview', 'preview', '/edit'], ['inspect', 'inspect', '/inspect']] as const) {
      const response = await post(request(body(token, multipart), path));
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/done/' + selected);
      expect(readFormActionIdentity(response.headers)).toEqual({
        formId: 'editor', actionId: selected, contractSha256: contract.actions[selected].contractSha256,
      });
    }
    for (const [token, path] of [['', '/edit'], ['Preview', '/edit'], ['inspect', '/edit'], ['preview', '/inspect'], [undefined, '/inspect']] as const) {
      expect((await post(request(body(token, multipart), path))).status).toBe(400);
    }
    const duplicate = body('preview', multipart);
    duplicate.append('_bc_action', 'save');
    expect((await post(request(duplicate))).status).toBe(400);
    const invalid = body('preview', multipart);
    invalid.set('name', ' ');
    const response = await post(request(invalid, '/edit', { Accept: CONTRACT_SUBMISSION_MEDIA_TYPE }));
    expect(response.status).toBe(422);
    const result = await readStructuredSubmission(response, origin, { action: contract.actions.preview });
    expect(result).toMatchObject({ status: 'invalid', state: { fieldErrors: { name: ['Check this field.'] } } });
    expect(seen).toEqual(['save', 'preview', 'inspect'].map(action => `${action}:Editor:${key}`));
  });
}

test('shares request guards before reading and never executes an unknown selector or bad CSRF', async () => {
  const { post, counts, seen, contract, shared, save } = fixture();
  const noSession = request(body('preview', false));
  noSession.headers.delete('x-test-session');
  expect((await post(noSession)).status).toBe(401);
  expect(noSession.bodyUsed).toBe(false);
  const rejectedOrigin = request(body('preview', false), '/edit', { Origin: 'https://wrong.invalid' });
  expect((await post(rejectedOrigin)).status).toBe(403);
  expect(rejectedOrigin.bodyUsed).toBe(false);
  expect(counts).toEqual({ auth: 1, rate: 0, csrf: 0 });
  const badCsrf = body('preview', false);
  badCsrf.set('_bc_csrf', 'wrong');
  expect((await post(request(badCsrf))).status).toBe(403);
  expect(counts).toEqual({ auth: 2, rate: 1, csrf: 1 });
  expect(seen).toEqual([]);

  expect(() => createContractFormRouter(contract, shared, action => {
    const binding = action(save, { authorize: () => true, execute: () => ({ selected: 'save' }), project: result => result, success: () => ({ location: '/' }) });
    return { save: binding, preview: binding, inspect: binding };
  })).toThrow('invalid router binding for');
});

test('standalone handlers retain the response representation negotiated before authentication', async () => {
  const { save } = fixture();
  const post = createSchemaFormHandler(save, {
    allowedOrigins: [origin], authenticate: req => { req.headers.set('Accept', 'text/html'); return {}; }, csrfToken: () => csrf,
    authorize: () => true, execute: () => ({ selected: 'save' }), project: result => result, success: () => ({ location: '/done' }),
    structuredSubmission: {},
  });
  const response = await post(request(body('save', false), '/edit', { Accept: CONTRACT_SUBMISSION_MEDIA_TYPE }));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toStartWith(CONTRACT_SUBMISSION_MEDIA_TYPE);
});

test('releases the shared multipart upload when dispatch rejects the action', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-shared-upload-'));
  try {
    const { save, preview } = definition.actions;
    const contract = defineFormContract({ ...definition, actions: { save, preview }, multipart: {}, uploads: { attachment: {} } });
    const validator = z.unknown();
    let opened = 0;
    const store = createTemporaryUploadStore({ directory });
    const post = createContractFormRouter(contract, {
      allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => csrf,
      uploadStore: { open: (metadata, signal) => { opened++; return store.open(metadata, signal); } },
    }, action => {
      const handlers = {
        authorize: () => true, execute: () => { throw new Error('rejected selector reached execute'); },
        project: () => ({ selected: 'unexpected' }), success: () => ({ location: '/' }),
      };
      return {
        save: action(bindContractAction(contract, 'save', { input: validator, output: receipt }), handlers),
        preview: action(bindContractAction(contract, 'preview', { input: validator, output: receipt }), handlers),
      };
    });
    const form = new FormData();
    form.append('attachment', new File(['fixture contents'], 'fixture.txt'));
    form.append('_bc_action', 'unknown');
    expect((await post(request(form))).status).toBe(400);
    expect(opened).toBe(1);
    expect(await readdir(directory)).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Doctor matches and reports reachability by action ID within one native POST path', async () => {
  const { contract, view } = fixture();
  const root = await mkdtemp(join(tmpdir(), 'typehtml-shared-doctor-'));
  try {
    const source = join(root, 'form.json');
    const directory = join(root, 'generated');
    const config = join(root, 'doctor.json');
    const htmlPath = join(root, 'form.html');
    const html = view.render(csrf, { requestKey: key });
    await writeFile(source, JSON.stringify(contract.definition));
    await generateFiles({ contractPath: source, outDir: directory, rootDir: root });
    await writeFile(config, JSON.stringify({
      format: 'boundary-doctor/0.5-draft', root,
      inputs: Object.keys(contract.actions).map(id => ({ kind: 'form-projection', path: `generated/action-${id}.form-check.generated.json` })),
      documents: [{ path: 'form.html', documentUrl: origin + '/', sourceKind: 'template-snapshot', executionAssumption: 'native-no-script-by-example',
        bindings: [{ formId: 'editor', actionId: 'save', additionalActionIds: ['preview', 'inspect'], submitterPolicy: 'enumerate-native' }],
      }],
    }));
    await writeFile(htmlPath, html);
    const accepted = await runDoctor(config);
    expect(accepted.exitCode).toBe(0);
    expect(accepted.submissions?.map(item => item.intendedAction.id).sort()).toEqual(['inspect', 'preview', 'save']);

    await writeFile(htmlPath, html.replace('name="_bc_action" value="preview"', 'name="_bc_action" value="inspect"'));
    const rejected = await runDoctor(config);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.findings.map(item => item.subcode)).toContain('action-selector-mismatch');
    expect(rejected.findings.some(item => item.subcode === 'declared-action-unreachable' && item.note.includes('"preview"'))).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
