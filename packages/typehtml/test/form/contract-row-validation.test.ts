import { expect, expectTypeOf, test } from 'bun:test';
import { deepStrictEqual } from 'node:assert';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindContractAction, createContractFormRouter, defineContractFormView, defineFormContract, defineWireForm,
  encodeRowKey, keyedFieldName, rowOrderName, validateSchemaFormInput, type DecodedContractInput, type FormActionValidation,
} from '../../src/index.ts';
import { defineFormContract as defineFetchFormContract } from '../../src/fetch.ts';
import { CONTRACT_SUBMISSION_MEDIA_TYPE, sendStructuredSubmission } from '../../src/browser.ts';
import { compareFormFiles } from '../../src/contract/form-diff.ts';
import { runDoctorEvidence } from '../../src/doctor/analyze.ts';
import { generateFiles } from '../../src/generate.ts';

const origin = 'https://purchase.test';
const csrf = 'fixture-token';
const output = { type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'string' } } } as const;
const shared = {
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'submit', fields: {},
  collections: { items: { maxItems: 2, rowKey: 'id', fields: {
    id: { type: 'string', required: true, minLength: 1, maxLength: 64 },
    'product.name': { type: 'string', maxLength: 80 },
    'product.code': { type: 'string', minLength: 2 },
    quantity: { type: 'integer', minimum: 1 },
  } } },
  actions: {
    submit: { path: '/purchase', label: 'Submit', output },
    draft: { path: '/purchase', label: 'Save draft', formNoValidate: true, output },
  },
} as const;

function withRule<const Rule extends FormActionValidation['requiredRowFields']>(requiredRowFields: Rule) {
  return { ...shared, actions: {
    ...shared.actions, submit: { ...shared.actions.submit, validation: { requiredRowFields, minRows: { items: 1 } } },
  } } as const;
}

const definition = withRule({ items: ['quantity', 'product.name'] });
const contract = defineFormContract(definition);
type Submitted = DecodedContractInput<typeof contract, 'submit'>;
type Drafted = DecodedContractInput<typeof contract, 'draft'>;
type SubmittedRow = Submitted['items'][number];
type DraftRow = Drafted['items'][number];

test('normalizes a scoped row rule and leaves shared and sibling action transport intact', () => {
  const { submit, draft } = contract.actions;
  const baseline = defineFormContract(shared);
  expect<readonly string[]>(submit.declaration.validation.requiredRowFields.items).toEqual(['product.name', 'quantity']);
  expect(submit.wire.definition.collections?.items).toMatchObject({ minItems: 1, rowKey: 'id', maxItems: 2, fields: {
    'product.name': { required: true, minLength: 1, maxLength: 80 },
    'product.code': { minLength: 2 },
    quantity: { required: true, minimum: 1 },
  } });
  expect(contract.definition.collections.items.fields).toEqual(shared.collections.items.fields);
  expect(submit.wire.prepared.names).toEqual(draft.wire.prepared.names);
  expect(submit.wire.definition.limits).toEqual(draft.wire.definition.limits);
  expect(draft.contractSha256).toBe(baseline.actions.draft.contractSha256);
  expect(draft.wire.behaviorSha256).toBe(baseline.actions.draft.wire.behaviorSha256);
  const reordered = defineFormContract(withRule({ items: ['product.name', 'quantity'] }));
  expect(reordered.behaviorSha256).toBe(contract.behaviorSha256);
  expect(reordered.actions.submit.contractSha256).toBe(submit.contractSha256);
});

test('shares immutable preparation for equal rules while keeping action addresses and digests distinct', async () => {
  const form = { ...definition, actions: {
    ...definition.actions,
    copy: { ...definition.actions.submit, path: '/purchase/copy', validation: {
      ...definition.actions.submit.validation, requiredRowFields: { items: ['product.name', 'quantity', 'id'] },
    } },
    other: { ...shared.actions.submit, path: '/purchase/other', validation: { requiredRowFields: { items: ['quantity'] } } },
    preview: { ...shared.actions.draft, path: '/purchase/preview', validation: { minRows: { items: 0 } } },
  } } as const;
  const node = defineFormContract(form);
  const { submit, copy, draft, preview, other } = node.actions;
  expect(copy.wire.prepared).toBe(submit.wire.prepared);
  expect(preview.wire.prepared).toBe(draft.wire.prepared);
  expect(other.wire.prepared).not.toBe(submit.wire.prepared);
  expect<readonly string[]>(copy.declaration.validation.requiredRowFields.items).toEqual(['id', 'product.name', 'quantity']);
  expect(copy.wire).toMatchObject({ id: 'copy', path: '/purchase/copy' });
  expect(copy.contractSha256).not.toBe(submit.contractSha256);
  expect(copy.wire.behaviorSha256).not.toBe(submit.wire.behaviorSha256);
  for (const { wire } of Object.values(node.actions)) {
    deepStrictEqual(wire, defineWireForm(wire.definition));
  }
  expect(await defineFetchFormContract(form)).toEqual(node);

  expect(() => defineFormContract({ ...form, actions: { ...form.actions,
    invalid: { ...form.actions.copy, validation: { requiredRowFields: { items: ['id', 'id'] } } },
  } })).toThrow('requiredRowFields.items must contain distinct declared member field names');
});

test('rejects invalid groups, member lists, and fields that cannot satisfy the new rule', () => {
  const declare = (rule: unknown) => defineFormContract(Reflect.apply(withRule, undefined, [rule]));
  for (const invalid of [null, [], { missing: ['quantity'] }, { items: 'quantity' }, { items: null }, { items: [0] },
    { items: ['quantity', 'quantity'] }, { items: ['items[].quantity'] }, { items: ['constructor'] }]) {
    expect(() => declare(invalid)).toThrow(TypeError);
  }
  for (const impossible of [{ type: 'string', maxLength: 0 }, { type: 'string', enum: [''] },
    { type: 'array', items: { type: 'string' }, maxItems: 0 }] as const) {
    expect(() => defineFormContract({ ...definition, collections: { items: {
      ...shared.collections.items, fields: { ...shared.collections.items.fields, 'product.name': impossible },
    } } })).toThrow('required field product.name cannot accept');
  }
});

test('infers only members required by the selected action and preserves uncertainty for dynamic rules', () => {
  expectTypeOf<SubmittedRow['product']['name']>().toBeString();
  expectTypeOf<SubmittedRow['product']['code']>().toEqualTypeOf<string | undefined>();
  expectTypeOf<SubmittedRow['quantity']>().toBeNumber();
  expectTypeOf<DraftRow['quantity']>().toEqualTypeOf<number | undefined>();
  expectTypeOf<undefined extends DraftRow['product'] ? true : false>().toEqualTypeOf<true>();
  expectTypeOf<DecodedContractInput<typeof contract>>().toEqualTypeOf<Submitted | Drafted>();
  expectTypeOf(contract.actions.submit.wire.definition.collections?.items?.fields['product.name'].required).toEqualTypeOf<true | undefined>();

  function withMap(map: Readonly<Record<string, readonly ['quantity']>>) { return defineFormContract(withRule(map)); }
  function withList(list: readonly ('quantity' | 'product.name')[]) { return defineFormContract(withRule({ items: list })); }
  function withChoice(list: readonly ['quantity'] | readonly ['product.name']) { return defineFormContract(withRule({ items: list })); }
  function withOptionalGroup(map: Readonly<{ items?: readonly ['quantity'] }>) { return defineFormContract(withRule(map)); }
  function withCommon(list: readonly ['quantity'] | readonly ['product.name', 'quantity']) { return defineFormContract(withRule({ items: list })); }
  expectTypeOf<DecodedContractInput<ReturnType<typeof withMap>, 'submit'>['items'][number]['quantity']>().toEqualTypeOf<number | undefined>();
  expectTypeOf<DecodedContractInput<ReturnType<typeof withList>, 'submit'>['items'][number]['quantity']>().toEqualTypeOf<number | undefined>();
  expectTypeOf<DecodedContractInput<ReturnType<typeof withChoice>, 'submit'>['items'][number]['quantity']>().toEqualTypeOf<number | undefined>();
  expectTypeOf<DecodedContractInput<ReturnType<typeof withOptionalGroup>, 'submit'>['items'][number]['quantity']>().toEqualTypeOf<number | undefined>();
  expectTypeOf<DecodedContractInput<ReturnType<typeof withCommon>, 'submit'>['items'][number]['quantity']>().toBeNumber();
  expect(withMap({}).actions.submit.wire.definition.collections?.items.fields.quantity).not.toHaveProperty('required');
  expect(withList(['quantity']).actions.submit.wire.definition.collections?.items.fields.quantity).toHaveProperty('required', true);
});

const goodRow = 'first';
const badRow = '둘째';
const address = (row: string, field = 'product.name') => keyedFieldName('items', row, field);
const inputTag = (html: string, row: string) => html.match(/<input\b[^>]*>/g)?.find(tag => tag.includes(`name="${address(row)}"`));

test('applies row requirements before host validation and keeps 422 errors on the same row after reordering', async () => {
  const drafts: Drafted[] = [];
  const submissions: Submitted[] = [];
  const draft = bindContractAction(contract, 'draft', { validateDecoded(input) {
    drafts.push(input);
    return { value: input };
  } });
  const submit = bindContractAction(contract, 'submit', { validateDecoded(input) {
    expectTypeOf(input).toEqualTypeOf<Submitted>();
    submissions.push(input);
    return { value: input };
  } });
  const { view } = defineContractFormView(contract, submit, {
    collectionRows: ({ mode }) => mode === 'initial' ? { items: [{ key: goodRow, value: {} }] } : {},
  });
  const html = view.render(csrf);
  expect(inputTag(html, goodRow)).toMatch(/ required(?: |>|$)/);
  expect(html).toMatch(/<button[^>]+formnovalidate[^>]+value="draft"/);
  const options = {
    authorize: () => true, execute: () => ({ receipt: 'saved' }), project: (value: { receipt: string }) => value,
    success: () => ({ location: '/done' }), errors: { view },
    structuredSubmission: { fields: ['items[].product.name', 'items[].quantity'], values: ['items[].product.name'] },
  };
  const route = createContractFormRouter(contract, {
    allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => csrf,
  }, action => ({ submit: action(submit, options), draft: action(draft, options) }));
  const request = (action: 'draft' | 'submit', rows: readonly string[], badName?: string, enhanced = false) => {
    const body = new URLSearchParams({ _bc_csrf: csrf, _bc_action: action });
    for (const key of rows) {
      body.append(rowOrderName('items'), encodeRowKey(key));
      body.append(address(key, 'id'), key);
      body.append(address(key, 'quantity'), '2');
      if (key === goodRow) body.append(address(key), 'Pens');
      else if (badName !== undefined) body.append(address(key), badName);
    }
    return new Request(origin + '/purchase', {
      method: 'POST', headers: { Origin: origin, ...(enhanced ? { Accept: CONTRACT_SUBMISSION_MEDIA_TYPE } : {}) }, body,
    });
  };
  expect((await route(request('draft', [badRow]))).status).toBe(303);
  expect((await route(request('draft', [badRow], ''))).status).toBe(303);
  expect(drafts).toEqual([{ items: [{ id: badRow, quantity: 2 }] }, { items: [{ id: badRow, quantity: 2, product: { name: '' } }] }]);
  const native = await route(request('submit', [badRow, goodRow]));
  expect(native.status).toBe(422);
  const invalidHtml = await native.text();
  expect(inputTag(invalidHtml, badRow)).toContain('aria-invalid="true"');
  expect(inputTag(invalidHtml, goodRow)).not.toContain('aria-invalid="true"');
  for (const rows of [[badRow, goodRow], [goodRow, badRow]]) {
    const invalid = await sendStructuredSubmission(request('submit', rows, '', true), { action: contract.actions.submit, fetch: route });
    if (invalid.status !== 'invalid') throw new Error('expected structured 422');
    expect(Object.keys(invalid.state.fieldErrors)).toEqual([address(badRow)]);
    expect(invalid.state.rawValues[address(goodRow)]).toBe('Pens');
    expect(invalid.state.rawValues[address(badRow)]).toBe('');
  }
  expect(submissions).toHaveLength(0);
  expect((await route(request('submit', [goodRow, badRow], 'Clips'))).status).toBe(303);
  expect(submissions).toEqual([{ items: [
    { id: goodRow, quantity: 2, product: { name: 'Pens' } },
    { id: badRow, quantity: 2, product: { name: 'Clips' } },
  ] }]);

  const noMinimum = defineFormContract({ ...definition, actions: { ...definition.actions,
    submit: { ...definition.actions.submit, validation: { requiredRowFields: { items: ['product.name'] } } },
  } });
  const noMinimumSubmit = bindContractAction(noMinimum, 'submit', { validateDecoded: input => ({ value: input }) });
  expect(await validateSchemaFormInput(noMinimumSubmit, [])).toEqual({ ok: true, value: { items: [] } });
});

test('generates both runtime modules and gives Doctor the selected action’s row constraints', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-required-row-fields-'));
  const source = join(root, 'form.json');
  const baseline = join(root, 'baseline.json');
  const outDir = join(root, 'generated');
  const config = join(root, 'doctor.json');
  try {
    await writeFile(source, JSON.stringify(definition));
    await writeFile(baseline, JSON.stringify(shared));
    const generation = { contractPath: source, outDir, rootDir: root, withFetch: true };
    expect((await generateFiles(generation)).files).toContain('form-definition.fetch.ts');
    expect((await generateFiles({ ...generation, check: true })).status).toBe('current');
    const projection = async (id: string) => JSON.parse(await readFile(join(outDir, `action-${id}.form-check.generated.json`), 'utf8'));
    expect((await projection('submit')).wire.transport.collections.items.fields['product.name']).toMatchObject({ required: true, minLength: 1 });
    expect((await projection('draft')).wire.transport.collections.items.fields['product.name']).toEqual(shared.collections.items.fields['product.name']);
    const bound = bindContractAction(contract, 'submit', { validateDecoded: input => ({ value: input }) });
    const { view, binding } = defineContractFormView(contract, bound, { collectionRows: () => ({ items: [{ key: goodRow, value: {} }] }) });
    const initial = view.render(csrf);
    const missing = inputTag(initial, goodRow);
    if (missing === undefined) throw new Error('expected a named row control');
    await writeFile(join(root, 'index.html'), initial.replace(missing, ''));
    await writeFile(config, JSON.stringify({
      format: 'boundary-doctor/0.5-draft', root,
      inputs: ['submit', 'draft'].map(id => ({ kind: 'form-projection', path: `generated/action-${id}.form-check.generated.json` })),
      documents: [{ path: 'index.html', documentUrl: origin + '/purchase', sourceKind: 'rendered-snapshot',
        executionAssumption: 'selected-persisted-native-state', bindings: [binding] }],
    }));
    const report = await runDoctorEvidence(config);
    expect(report.findings.filter(finding => finding.causeKey.includes('/items[0].product.name/'))).toEqual([
      expect.objectContaining({ causeKey: 'submit/rich/items[0].product.name/missing-wire-field', schemaPath: '/transport/collections/items/fields/product.name' }),
    ]);
    expect(report.submissions.filter(fact => fact.intendedAction.id === 'draft').map(fact => fact.effectiveTarget?.skipValidation)).toEqual([true]);
    expect((await compareFormFiles(baseline, source, 'v3', 'draft')).status).toBe('compatible');
    expect((await compareFormFiles(baseline, source, 'v3', 'submit')).changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/collections/items/fields', wireEffect: 'unknown' }),
    ]));
  } finally { await rm(root, { recursive: true, force: true }); }
});
