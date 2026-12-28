import { expect, expectTypeOf, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bindContractAction, createContractFormRouter, defineContractFormView, defineFormContract,
  encodeRowKey, keyedFieldName, rowOrderName, validateSchemaFormInput, type DecodedContractInput,
} from '../../src/index.ts';
import { CONTRACT_SUBMISSION_MEDIA_TYPE, sendStructuredSubmission } from '../../src/browser.ts';
import { compareFormFiles } from '../../src/contract/form-diff.ts';
import { runDoctor } from '../../src/doctor/analyze.ts';
import { generateFiles } from '../../src/generate.ts';

const origin = 'https://action-validation.test';
const csrf = 'fixture-token';
const output = { type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'string' } } } as const;
const shared = {
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'save',
  actions: {
    save: { path: '/purchase', label: 'Send request', output },
    preview: { path: '/purchase', label: 'Preview', formNoValidate: true, output },
  },
  fields: { 'request.reason': { type: 'string', control: 'textarea', maxLength: 80 }, agreed: { type: 'boolean' } },
  collections: { items: { minItems: 1, maxItems: 2, rowKey: 'id', fields: {
    id: { type: 'string', required: true, minLength: 1, maxLength: 64 },
    quantity: { type: 'integer', required: true, minimum: 1 },
  } } },
} as const;
const definition = { ...shared, actions: {
  save: { ...shared.actions.save, validation: { requiredFields: ['request.reason'], minRows: { items: 2 } } },
  preview: { ...shared.actions.preview, validation: { minRows: { items: 0 } } },
} } as const;
const contract = defineFormContract(definition);

test('compiles action-specific validation without changing declared transport allowlists or capacities', () => {
  const { save, preview } = contract.actions;
  expect(contract.definition.fields).toEqual(shared.fields);
  expect(contract.definition.collections.items.minItems).toBe(1);
  expect(save.wire.definition.fields['request.reason']).toMatchObject({ required: true, minLength: 1, maxLength: 80 });
  expect(preview.wire.definition.fields['request.reason']).toEqual(shared.fields['request.reason']);
  expect(save.wire.prepared.collections.items).toMatchObject({ minItems: 2, maxItems: 2 });
  expect(preview.wire.prepared.collections.items).toMatchObject({ minItems: 0, maxItems: 2 });
  expect(save.wire.prepared.names).toEqual(preview.wire.prepared.names);
  expect(save.wire.definition.limits).toEqual(preview.wire.definition.limits);
  expect(defineFormContract(contract.definition).behaviorSha256).toBe(contract.behaviorSha256);
  const legacy = defineFormContract(shared);
  const changedOnlySave = defineFormContract({ ...definition, actions: { ...definition.actions, preview: shared.actions.preview } });
  expect(changedOnlySave.actions.preview.contractSha256).toBe(legacy.actions.preview.contractSha256);
  expect(changedOnlySave.actions.save.contractSha256).not.toBe(legacy.actions.save.contractSha256);
});

test('rejects malformed action rules without weakening the shared declaration', () => {
  const declare = (validation: unknown) => Reflect.apply(defineFormContract, undefined, [{
    ...shared, actions: { ...shared.actions, save: { ...shared.actions.save, validation } },
  }]);
  for (const validation of [
    null, { requiredFields: 'request.reason' }, { requiredFields: ['bogus'] }, { requiredFields: ['items[].quantity'] },
    { requiredFields: ['request.reason', 'request.reason'] }, { minRows: [] }, { minRows: { items: -1 } },
    { minRows: { items: 3 } }, { minRows: { missing: 0 } }, { maxRows: { items: 1 } },
  ]) expect(() => declare(validation)).toThrow(TypeError);
  expect(() => defineFormContract({ ...definition, fields: {
    ...definition.fields, 'request.reason': { ...definition.fields['request.reason'], maxLength: 0 },
  } })).toThrow('cannot accept a nonempty string');
  expect(() => defineFormContract({ ...definition, collections: {
    items: { ...definition.collections.items, minItems: 3 },
  } })).toThrow('invalid collection bounds');
});

test('infers the selected action and validates the same submitted values in the routed native and enhanced paths', async () => {
  let saveCalls = 0;
  let previewCalls = 0;
  type Saved = DecodedContractInput<typeof contract, 'save'>;
  type Previewed = DecodedContractInput<typeof contract, 'preview'>;
  expectTypeOf<Saved['request']['reason']>().toBeString();
  expectTypeOf<undefined extends Previewed['request'] ? true : false>().toEqualTypeOf<true>();
  expectTypeOf<NonNullable<Previewed['request']>['reason']>().toEqualTypeOf<string | undefined>();
  expectTypeOf<DecodedContractInput<typeof contract>>().toEqualTypeOf<Saved | Previewed>();
  function withRequired(requiredFields: readonly ('request.reason' | 'agreed')[]) {
    return defineFormContract({ ...shared, actions: {
      ...shared.actions, save: { ...shared.actions.save, validation: { requiredFields } },
    } });
  }
  function withOneRequired(name: 'request.reason' | 'agreed') {
    return defineFormContract({ ...shared, actions: {
      ...shared.actions, save: { ...shared.actions.save, validation: { requiredFields: [name] } },
    } });
  }
  type Dynamic = DecodedContractInput<ReturnType<typeof withRequired>, 'save'>;
  type Selected = DecodedContractInput<ReturnType<typeof withOneRequired>, 'save'>;
  expectTypeOf<undefined extends Dynamic['request'] ? true : false>().toEqualTypeOf<true>();
  expectTypeOf<undefined extends Selected['request'] ? true : false>().toEqualTypeOf<true>();
  expect(withRequired([]).actions.save.wire.definition.fields['request.reason']).not.toHaveProperty('required');
  expect(withOneRequired('agreed').actions.save.wire.definition.fields['agreed']).toHaveProperty('required', true);

  const save = bindContractAction(contract, 'save', { validateDecoded(input) {
    expectTypeOf(input).toEqualTypeOf<Saved>();
    expect(input.request.reason).toBe('Office supplies');
    expect(input.items).toEqual([{ id: 'a', quantity: 1 }, { id: 'b', quantity: 1 }]);
    saveCalls++;
    return { value: input };
  } });
  const preview = bindContractAction(contract, 'preview', { validateDecoded(input) {
    expectTypeOf(input).toEqualTypeOf<Previewed>();
    expect(['', undefined]).toContain(input.request?.reason);
    previewCalls++;
    return { value: input };
  } });
  expectTypeOf(save.fields['request.reason'].required).toEqualTypeOf<true>();
  expect(preview.fields['request.reason']).not.toHaveProperty('required');
  expect((await validateSchemaFormInput(preview, [])).ok).toBe(true);
  expect((await validateSchemaFormInput(save, [])).ok).toBe(false);
  const { view } = defineContractFormView(contract, save);
  const html = view.render(csrf);
  expect(html).toMatch(/<textarea[^>]+name="request.reason"[^>]+required/);
  expect(html).toMatch(/<button[^>]+formnovalidate[^>]+value="preview"/);
  const options = {
    authorize: () => true, execute: () => ({}), project: () => ({ receipt: 'fixture' }), success: () => ({ location: '/done' }),
    errors: { view }, structuredSubmission: { fields: ['request.reason', 'items[].quantity'] },
  };
  const route = createContractFormRouter(contract, {
    allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => csrf,
  }, action => ({ save: action(save, options), preview: action(preview, options) }));
  const request = (id: 'save' | 'preview', reason: string, rows: readonly string[], enhanced = false) => {
    const body = new URLSearchParams({ _bc_csrf: csrf, _bc_action: id, 'request.reason': reason });
    for (const key of rows) {
      body.append(rowOrderName('items'), encodeRowKey(key));
      body.append(keyedFieldName('items', key, 'id'), key);
      body.append(keyedFieldName('items', key, 'quantity'), '1');
    }
    return new Request(origin + '/purchase', {
      method: 'POST', headers: { Origin: origin, ...(enhanced ? { Accept: CONTRACT_SUBMISSION_MEDIA_TYPE } : {}) }, body,
    });
  };
  expect((await route(request('preview', '', []))).status).toBe(303);
  const invalid = await route(request('save', '', []));
  expect(invalid.status).toBe(422);
  expect(await invalid.text()).toContain('aria-invalid="true"');
  const send = (action: 'save' | 'preview', reason: string, rows: readonly string[]) =>
    sendStructuredSubmission(request(action, reason, rows, true), { action: contract.actions[action], fetch: route });
  expect((await send('preview', '', [])).status).toBe('success');
  const structured = await send('save', '', ['a', 'b']);
  expect(structured.status === 'invalid' && structured.state.fieldErrors['request.reason']?.length).toBe(1);
  expect((await send('save', 'Office supplies', ['a'])).status).toBe('invalid');
  expect(saveCalls).toBe(0);
  expect(previewCalls).toBe(3);
  expect((await route(request('save', 'Office supplies', ['a', 'b']))).status).toBe(303);
  expect((await send('save', 'Office supplies', ['a', 'b'])).status).toBe('success');
  expect(saveCalls).toBe(2);
});

test('generation, Doctor and comparison use the same effective action rules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-action-validation-'));
  const before = join(root, 'before.json');
  const after = join(root, 'form.json');
  const config = join(root, 'doctor.json');
  try {
    await writeFile(before, JSON.stringify(shared));
    await writeFile(after, JSON.stringify(definition));
    await generateFiles({ contractPath: after, outDir: join(root, 'generated'), rootDir: root });
    const load = async (action: string) => JSON.parse(await readFile(join(root, 'generated', `action-${action}.form-check.generated.json`), 'utf8'));
    const save = await load('save');
    const preview = await load('preview');
    expect(save.wire.transport.declarations['request.reason']).toMatchObject({ required: true, minLength: 1 });
    expect(save.wire.transport.collections.items.minItems).toBe(2);
    expect(preview.wire.transport.declarations['request.reason']).toEqual(shared.fields['request.reason']);
    expect(preview.wire.transport.collections.items.minItems).toBe(0);
    const { view, binding } = defineContractFormView(contract, bindContractAction(contract, 'save', { validateDecoded: input => ({ value: input }) }));
    await writeFile(join(root, 'index.html'), view.render(csrf).replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/, ''));
    await writeFile(config, JSON.stringify({
      format: 'boundary-doctor/0.5-draft', root,
      inputs: ['save', 'preview'].map(action => ({ kind: 'form-projection', path: `generated/action-${action}.form-check.generated.json` })),
      documents: [{ path: 'index.html', documentUrl: origin + '/purchase', sourceKind: 'rendered-snapshot',
        executionAssumption: 'selected-persisted-native-state', bindings: [binding] }],
    }));
    const result = await runDoctor(config);
    expect(result.findings.map(finding => finding.subcode)).toEqual(expect.arrayContaining(['missing-wire-field', 'missing-collection-rows']));
    expect(result.findings.filter(finding => ['missing-wire-field', 'missing-collection-rows'].includes(finding.subcode ?? ''))
      .every(finding => finding.causeKey.startsWith('save/'))).toBe(true);
    const tightened = await compareFormFiles(before, after, 'v3', 'save');
    expect(tightened.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/fields/request.reason', wireEffect: 'breaking' }),
      expect.objectContaining({ path: '/collections/items/items', wireEffect: 'breaking', counts: { before: { min: 1, max: 2 }, after: { min: 2, max: 2 }, witnessCount: 1 } }),
    ]));
    const relaxed = await compareFormFiles(before, after, 'v3', 'preview');
    expect(relaxed).toMatchObject({ status: 'compatible', changes: [{ path: '/collections/items/items', wireEffect: 'compatible' }] });

    // With this budget the same row sample fits only in an indexed body, not the canonical request.
    await writeFile(before, JSON.stringify({ ...shared, limits: { maxEntries: 3 } }));
    await writeFile(after, JSON.stringify({ ...definition, limits: { maxEntries: 3 } }));
    expect((await compareFormFiles(before, after, 'v3', 'save')).changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '/collections/items/items', wireEffect: 'unknown' }),
    ]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
