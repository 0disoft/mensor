import { expect, expectTypeOf, test } from 'bun:test';
import { bindContractAction, createContractFormRouter, defineFormContract, validateSchemaFormInput,
  type DecodedContractInput, type DecodedContractInputWithUploads, type UploadedFile, type DefinedFormContract, type SchemaFormInput } from '../../src/index.ts';

const schema = {
  format: 'typehtml-form/2', formId: 'test.form', primaryActionId: 'save',
  actions: { save: { path: '/save', label: 'Save', output: {
    type: 'object', additionalProperties: false, required: ['total'], properties: { total: { type: 'integer' } },
  } } },
  fields: {
    title: { type: 'string', required: true },
    'person.nickname': { type: 'string' },
    'contact.newsletter': { type: 'boolean' },
    tags: { type: 'array', items: { type: 'string', enum: ['urgent', 'internal'] } },
  },
  collections: {
    'order.lines': { maxItems: 4, rowKey: 'id', fields: {
      id: { type: 'string', required: true, minLength: 1, maxLength: 20 },
      qty: { type: 'integer', required: true },
      'options.memo': { type: 'string' },
    } },
  },
} as const;
const contract = defineFormContract(schema);
const origin = 'https://decoded.test';
type Decoded = DecodedContractInput<typeof contract>;

test('canonical input types describe decoder defaults, nested paths, literals and keyed row members', () => {
  expectTypeOf<Decoded['title']>().toEqualTypeOf<string>();
  expectTypeOf<Decoded['person']>().toMatchTypeOf<{ readonly nickname?: string } | undefined>();
  expectTypeOf<Decoded['contact']['newsletter']>().toEqualTypeOf<boolean>();
  expectTypeOf<Decoded['tags']>().toEqualTypeOf<readonly ('urgent' | 'internal')[]>();
  expectTypeOf<Decoded['order']['lines'][number]['id']>().toEqualTypeOf<string>();
  expectTypeOf<Decoded['order']['lines'][number]['qty']>().toEqualTypeOf<number>();
  expectTypeOf<Decoded['order']['lines'][number]['options']>().toMatchTypeOf<{ readonly memo?: string } | undefined>();
  expectTypeOf<DecodedContractInput<DefinedFormContract>>().toBeUnknown();
  const indexed = defineFormContract({ ...schema, fields: { 'details[0].title': { type: 'string' } } });
  expectTypeOf<DecodedContractInput<typeof indexed>>().toBeUnknown();
  const upload = defineFormContract({ ...schema, multipart: {}, uploads: { evidence: {} } });
  expectTypeOf<DecodedContractInput<typeof upload>>().toBeUnknown();
});

test('canonical binding rejects malformed JavaScript validators at registration', () => {
  const bind = (options: object) => Reflect.apply(bindContractAction, undefined, [contract, 'save', options]);
  expect(() => bind({ inferUploads: 'yes', validateDecoded: () => ({ value: {} }) })).toThrow('inferUploads');
  expect(() => bind({ inferUploads: true, input: {} })).toThrow('inferUploads');
  expect(() => bind({ input: null })).toThrow('expected a Standard Schema v1 validator');
  expect(() => bind({ validateDecoded: null })).toThrow('bind an input schema or a decoded validator');
  expect(() => bind({ input: null, validateDecoded: () => ({ value: {} }) })).toThrow('bind an input schema or a decoded validator');
});

test('a decoded validator receives typed input after decoding and preserves output inference', async () => {
  let calls = 0;
  const saved = bindContractAction(contract, 'save', { validateDecoded: async input => {
    expectTypeOf(input).toEqualTypeOf<Decoded>();
    calls++;
    expect(input.person).toBeUndefined();
    expect(input.contact.newsletter).toBe(false);
    expect(input.tags).toEqual([]);
    expect(input.order.lines).toEqual([]);
    if (input.title.trim() === '') return { issues: [{ path: ['title'], message: 'Enter a title' }] };
    return { value: { normalized: input.title.trim() } };
  } });
  expectTypeOf<SchemaFormInput<typeof saved>['normalized']>().toEqualTypeOf<string>();
  const direct = await saved.input['~standard'].validate({ title: 'not a decoded value' });
  expect(direct.issues).toBeDefined();
  expect(calls).toBe(0);
  const good = await validateSchemaFormInput(saved, [{ key: 'title', value: ' Pens ' }]);
  expect(good).toEqual({ ok: true, value: { normalized: 'Pens' } });
  expect((await validateSchemaFormInput(saved, [])).ok).toBe(false);
  expect(calls).toBe(1);

  const post = createContractFormRouter(contract, {
    allowedOrigins: [origin], authenticate: () => ({ id: 'staff' }), csrfToken: () => 'decoded-test-token',
  }, action => ({ save: action(saved, {
    authorize: () => true,
    execute: ({ input }) => input.normalized,
    project: title => ({ total: title.length }),
    success: ({ total }) => ({ location: '/done/' + total }),
  }) }));
  const submit = (title: string) => post(new Request(origin + '/save', { method: 'POST',
    headers: { Origin: origin }, body: new URLSearchParams({ _bc_csrf: 'decoded-test-token', title }) }));
  const invalid = await submit('  ');
  expect(invalid.status).toBe(422);
  expect(await invalid.text()).toContain('Enter a title');
  const accepted = await submit(' Pens ');
  expect(accepted.status).toBe(303);
  expect(accepted.headers.get('location')).toBe('/done/4');
  expect(calls).toBe(3);
});

const attachments = defineFormContract({ ...schema, multipart: {}, uploads: {
  'person.avatar': {}, 'contact.proof': { required: true }, 'optional.photo': {},
  quote: { minFiles: 1 }, files: { multiple: true }, receipts: { multiple: true, required: true, minFiles: 0 },
  invoices: { multiple: true, minFiles: 2 }, archive: { multiple: true, minFiles: 64, maxFiles: 64 },
} });
type Attachments = DecodedContractInputWithUploads<typeof attachments, 'save'>;

test('literal upload paths merge with fields and retain minimum counts and row types', () => {
  expectTypeOf<DecodedContractInput<typeof attachments>>().toBeUnknown();
  expectTypeOf<DecodedContractInputWithUploads<typeof contract>>().toEqualTypeOf<Decoded>();
  expectTypeOf<Attachments['title']>().toBeString();
  expectTypeOf<Attachments['order']['lines'][number]['qty']>().toBeNumber();
  expectTypeOf<Attachments['contact']['newsletter']>().toBeBoolean();
  expectTypeOf<Attachments['contact']['proof']>().toEqualTypeOf<UploadedFile>();
  expectTypeOf<Attachments['quote']>().toEqualTypeOf<UploadedFile>();
  expectTypeOf<NonNullable<Attachments['person']>['avatar']>().toEqualTypeOf<UploadedFile | undefined>();
  expectTypeOf<Attachments['optional']>().toMatchTypeOf<{ readonly photo?: UploadedFile } | undefined>();
  expectTypeOf<Attachments['files']>().toEqualTypeOf<readonly UploadedFile[]>();
  expectTypeOf<Attachments['receipts']>().toEqualTypeOf<readonly [UploadedFile, ...UploadedFile[]]>();
  expectTypeOf<Attachments['invoices']>().toEqualTypeOf<readonly [UploadedFile, UploadedFile, ...UploadedFile[]]>();
  expectTypeOf<Attachments['archive'][63]>().toEqualTypeOf<UploadedFile>();
});

test('widened and indexed upload shapes remain unknown', () => {
  const dynamic = (uploads: Record<string, { multiple: true }>) => defineFormContract({ ...schema, multipart: {}, uploads });
  const counts = (minFiles: number) => defineFormContract({ ...schema, multipart: {}, uploads: { docs: { multiple: true, minFiles } } });
  const mode = (multiple: boolean) => defineFormContract({ ...schema, multipart: {}, uploads: { docs: { multiple } } });
  const indexed = defineFormContract({ ...schema, multipart: {}, uploads: { 'docs[0].file': {} } });
  expectTypeOf<DecodedContractInputWithUploads<ReturnType<typeof dynamic>>>().toBeUnknown();
  expectTypeOf<DecodedContractInputWithUploads<ReturnType<typeof counts>>>().toBeUnknown();
  expectTypeOf<DecodedContractInputWithUploads<ReturnType<typeof mode>>>().toBeUnknown();
  expectTypeOf<DecodedContractInputWithUploads<typeof indexed>>().toBeUnknown();
  expectTypeOf<DecodedContractInputWithUploads<DefinedFormContract>>().toBeUnknown();
});

test('typed upload validation runs only after successful multipart decoding and preserves the handler lifetime', async () => {
  const form = defineFormContract({ ...schema, fields: { 'order.title': { type: 'string', required: true } },
    multipart: {}, uploads: { 'order.quote': { minFiles: 1 }, optional: {}, extras: { multiple: true },
      receipts: { multiple: true, minFiles: 2 } } });
  bindContractAction(form, 'save', { validateDecoded(input) {
    expectTypeOf(input).toBeUnknown();
    return { value: input };
  } });
  let calls = 0;
  let captured: UploadedFile | undefined;
  const saved = bindContractAction(form, 'save', { inferUploads: true, validateDecoded: async input => {
    expectTypeOf(input).toEqualTypeOf<DecodedContractInputWithUploads<typeof form, 'save'>>();
    calls++;
    captured = input.order.quote;
    expect(input.optional).toBeUndefined();
    expect(input.extras).toEqual([]);
    expect(input.order.lines).toEqual([]);
    return { value: { title: input.order.title, file: input.receipts[1], quote: input.order.quote } };
  } });
  expectTypeOf<SchemaFormInput<typeof saved>['file']>().toEqualTypeOf<UploadedFile>();
  expect((await saved.input['~standard'].validate({})).issues).toBeDefined();
  const post = createContractFormRouter(form, {
    allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => 'decoded-test-token',
  }, action => ({ save: action(saved, {
    authorize: () => true,
    execute: async ({ input }) => {
      expect(input.title).toBe('Pens');
      expect(await new Response(input.file.stream()).text()).toBe('second');
      return input.quote.size;
    },
    project: total => ({ total }),
    success: ({ total }) => ({ location: '/done/' + total }),
  }) }));
  function submit(second: boolean) {
    const body = new FormData();
    body.set('_bc_csrf', 'decoded-test-token');
    body.set('order.title', 'Pens');
    body.set('order.quote', new Blob(['abc']), 'quote.txt');
    body.append('receipts', new Blob(['first']), 'first.txt');
    if (second) body.append('receipts', new Blob(['second']), 'second.txt');
    return post(new Request(origin + '/save', { method: 'POST', headers: { Origin: origin }, body }));
  }
  expect((await submit(false)).status).toBe(422);
  expect(calls).toBe(0);
  const response = await submit(true);
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe('/done/3');
  expect(calls).toBe(1);
  expect(captured?.name).toBe('quote.txt');
  expect(() => captured?.stream()).toThrow();
});
