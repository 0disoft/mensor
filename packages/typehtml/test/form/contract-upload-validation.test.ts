import { expect, expectTypeOf, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDoctorEvidence } from '../../src/doctor/analyze.ts';
import { generateFiles } from '../../src/generate.ts';
import { defineContractFormView, bindContractAction, createContractFormRouter, defineFormContract, type DecodedContractInputWithUploads,
  type FormActionValidation, type UploadedFile } from '../../src/index.ts';
import { defineFormContract as defineFetchContract } from '../../src/fetch.ts';

const origin = 'https://purchase.test';
const output = { type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'string' } } } as const;
const draft = { path: '/purchase', label: 'Draft', output };
const submit = { ...draft, label: 'Submit', validation: { requiredUploads: ['quote'], minFiles: { 'order.files': 2 } } } as const;
const definition = {
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'submit', fields: { 'order.title': { type: 'string' } },
  multipart: { maxFiles: 3 }, uploads: { quote: {}, 'order.files': { multiple: true, maxFiles: 3 } },
  actions: { draft, submit },
} as const;
const contract = defineFormContract(definition);

test('action upload rules change only selected action semantics and share equal preparations', async () => {
  const baseline = defineFormContract({ ...definition, actions: { draft, submit: draft } });
  const other = defineFormContract({ ...definition, actions: { draft, submit, copy: { ...submit, label: 'Copy' } } });
  expect(other.actions.copy.wire.prepared).toBe(other.actions.submit.wire.prepared);
  expect(contract.definition.uploads).toEqual(definition.uploads);
  expect(contract.actions.submit.wire.definition.uploads).toEqual({ quote: { required: true },
    'order.files': { multiple: true, maxFiles: 3, minFiles: 2 } });
  expect(contract.actions.submit.wire.definition.multipart).toEqual(contract.actions.draft.wire.definition.multipart);
  expect(contract.actions.draft.contractSha256).toBe(baseline.actions.draft.contractSha256);
  expect(contract.actions.submit.contractSha256).not.toBe(baseline.actions.submit.contractSha256);
  expect((await defineFetchContract(definition)).actions.submit.contractSha256).toBe(contract.actions.submit.contractSha256);
  const sorted = defineFormContract({ ...definition, actions: { draft, submit: { ...submit,
    validation: { requiredUploads: ['quote', 'order.files'] } } } });
  expect([...sorted.definition.actions.submit.validation.requiredUploads]).toEqual(['order.files', 'quote']);
});

test('rejects invalid names, counts, shared minimum reductions and impossible action budgets', () => {
  const build = (validation: FormActionValidation) => defineFormContract({ ...definition, actions: { draft, submit: { ...submit, validation } } });
  for (const requiredUploads of [['quote', 'quote'], ['missing'], ['order.title']]) {
    expect(() => build({ requiredUploads })).toThrow('requiredUploads');
  }
  const invalid: Record<string, number>[] = [{ quote: 2 }, { quote: -1 }, { quote: 0.5 }, { missing: 1 }, { 'order.files': 4 }];
  for (const minFiles of invalid) {
    expect(() => build({ minFiles })).toThrow();
  }
  expect(() => build({ requiredUploads: ['quote'], minFiles: { 'order.files': 3 } })).toThrow('multipart maxFiles');
  expect(() => defineFormContract({ ...definition, limits: { maxEntries: 3 } })).toThrow('entry limit');
  expect(() => defineFormContract({ ...definition, uploads: { ...definition.uploads,
    'order.files': { multiple: true, minFiles: 3 } } })).toThrow('shared minimum');
});

test('literal upload minima refine only the selected decoded input', () => {
  type Draft = DecodedContractInputWithUploads<typeof contract, 'draft'>;
  type Submit = DecodedContractInputWithUploads<typeof contract, 'submit'>;
  expectTypeOf<Draft['quote']>().toEqualTypeOf<UploadedFile | undefined>();
  expectTypeOf<Draft['order']['files']>().toEqualTypeOf<readonly UploadedFile[]>();
  expectTypeOf<Submit['quote']>().toEqualTypeOf<UploadedFile>();
  expectTypeOf<Submit['order']['files']>().toEqualTypeOf<readonly [UploadedFile, UploadedFile, ...UploadedFile[]]>();
  expectTypeOf<DecodedContractInputWithUploads<typeof contract>>().toEqualTypeOf<Draft | Submit>();
  const dynamic = (requiredUploads: string[], minFiles: Record<string, number>) =>
    defineFormContract({ ...definition, actions: { submit: { ...submit, validation: { requiredUploads, minFiles } } } });
  type Dynamic = DecodedContractInputWithUploads<ReturnType<typeof dynamic>>;
  expectTypeOf<Dynamic['quote']>().toEqualTypeOf<UploadedFile | undefined>();
  const firstFile = (value: Dynamic) => value.order.files[0];
  expectTypeOf<ReturnType<typeof firstFile>>().toEqualTypeOf<UploadedFile | undefined>();
});

test('reads multipart once and checks selected counts before validator or execution', async () => {
  const calls: string[] = [];
  const final = bindContractAction(contract, 'submit', { inferUploads: true, validateDecoded(input) {
    calls.push('submit');
    return { value: { receipt: input.quote.name + input.order.files[1].name } };
  } });
  const save = bindContractAction(contract, 'draft', { inferUploads: true, validateDecoded(input) {
    calls.push('draft');
    return { value: { receipt: input.quote?.name ?? 'empty' } };
  } });
  const route = createContractFormRouter(contract, {
    allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => 'fixture-token',
  }, action => ({
    draft: action(save, { authorize: () => true, execute: ({ input }) => input, project: value => value,
      success: ({ receipt }) => ({ location: '/' + receipt }) }),
    submit: action(final, { authorize: () => true, execute: ({ input }) => input, project: value => value,
      success: ({ receipt }) => ({ location: '/' + receipt }) }),
  }));
  const send = (id: string, quote: boolean, count: number) => {
    const body = new FormData();
    body.set('_bc_csrf', 'fixture-token');
    if (quote) body.set('quote', new Blob(['x']), 'quote');
    for (let i = 0; i < count; i++) body.append('order.files', new Blob(['y']), 'file' + i);
    body.set('_bc_action', id);
    return route(new Request(origin + '/purchase', { method: 'POST', body, headers: { Origin: origin } }));
  };
  expect((await send('draft', false, 0)).headers.get('location')).toBe('/empty');
  expect((await send('submit', false, 2)).status).toBe(422);
  expect((await send('submit', true, 1)).status).toBe(422);
  expect((await send('draft', true, 3)).status).toBe(413);
  expect((await send('submit', true, 2)).headers.get('location')).toBe('/quotefile1');
  expect(calls).toEqual(['draft', 'submit']);
});

test('shared file controls only require files common to validating submitters', () => {
  const render = (form: typeof contract | ReturnType<typeof withoutValidation>) => {
    const primary = bindContractAction(form, 'submit', { validateDecoded: value => ({ value }) });
    return defineContractFormView(form, primary).view.render('fixture-token');
  };
  function withoutValidation() {
    return defineFormContract({ ...definition, actions: { submit, draft: { ...draft, formNoValidate: true } } });
  }
  const controls = (html: string) => html.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
  const both = controls(render(contract));
  expect(both).toHaveLength(2);
  expect(both.filter(tag => tag.includes('required'))).toHaveLength(0);
  const skipDraft = render(withoutValidation());
  expect(controls(skipDraft).filter(tag => tag.includes('required'))).toHaveLength(2);
  expect(skipDraft).toContain('formnovalidate');
  expect(skipDraft).toContain('multiple');
});

test('Doctor resolves effective file minima per action in generated Node and Fetch projects', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-upload-actions-'));
  try {
    const source = join(root, 'form.json');
    const outDir = join(root, 'generated');
    await writeFile(source, JSON.stringify(definition));
    const generation = { contractPath: source, outDir, rootDir: root, withFetch: true };
    expect((await generateFiles(generation)).files).toContain('form-definition.fetch.ts');
    expect((await generateFiles({ ...generation, check: true })).status).toBe('current');
    const projection = async (id: string) => JSON.parse(await readFile(join(outDir, 'action-' + id + '.form-check.generated.json'), 'utf8'));
    expect((await projection('submit')).wire.uploads).toEqual(contract.actions.submit.wire.definition.uploads);
    expect((await projection('draft')).wire.uploads).toEqual(definition.uploads);
    const primary = bindContractAction(contract, 'submit', { validateDecoded: value => ({ value }) });
    const { view, binding } = defineContractFormView(contract, primary);
    const html = view.render('fixture-token');
    const config = join(root, 'doctor.json');
    await writeFile(config, JSON.stringify({
      format: 'boundary-doctor/0.5-draft', root,
      inputs: ['submit', 'draft'].map(id => ({ kind: 'form-projection', path: 'generated/action-' + id + '.form-check.generated.json' })),
      documents: [{ path: 'index.html', documentUrl: origin + '/purchase', sourceKind: 'rendered-snapshot',
        executionAssumption: 'selected-persisted-native-state', bindings: [binding] }],
    }));
    await writeFile(join(root, 'index.html'), html);
    const conditional = await runDoctorEvidence(config);
    expect(conditional.findings.filter(item => item.causeKey.endsWith('/conditional-upload-supply')).map(item => item.causeKey).sort())
      .toEqual(['submit/rich/order.files/conditional-upload-supply', 'submit/rich/quote/conditional-upload-supply']);
    await writeFile(join(root, 'index.html'), html.replace(/<input[^>]*type="file"[^>]*>/g, ''));
    const missing = await runDoctorEvidence(config);
    expect(missing.findings.filter(item => item.causeKey.endsWith('/missing-wire-field')).map(item => item.causeKey).sort())
      .toEqual(['submit/rich/order.files/missing-wire-field', 'submit/rich/quote/missing-wire-field']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
