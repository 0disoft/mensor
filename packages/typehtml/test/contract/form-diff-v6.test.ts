import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareFormFiles, formDiffFailsGate } from '../../src/contract/form-diff.ts';
import { sourceSha256 } from '../../src/contract/behavior.ts';
import { encodeRowKey, keyedFieldName, rowOrderName, type FormContractDefinition } from '../../src/index.ts';

const output = { type: 'object', additionalProperties: false, properties: { receipt: { type: 'string' } }, required: ['receipt'] } as const;
const collections = { items: { maxItems: 3, rowKey: 'id', fields: {
  id: { type: 'string', required: true, minLength: 1, maxLength: 64 },
  description: { type: 'string', maxLength: 80 },
} } } as const;
const shared = {
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'send',
  fields: { reason: { type: 'string', maxLength: 80 } }, collections,
  actions: { send: { path: '/purchase', label: 'Send', output }, draft: { path: '/purchase', label: 'Draft', output, formNoValidate: true } },
} as const satisfies FormContractDefinition;
const required = { ...shared, actions: { ...shared.actions,
  send: { ...shared.actions.send, validation: { requiredRowFields: { items: ['description'] } } },
} } as const satisfies FormContractDefinition;

async function withFiles(run: (write: (before: FormContractDefinition, after: FormContractDefinition) => Promise<readonly [string, string]>) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-v6-'));
  const files = [join(directory, 'before.json'), join(directory, 'after.json')] as const;
  try {
    await run(async (before, after) => {
      await Promise.all([writeFile(files[0], JSON.stringify(before)), writeFile(files[1], JSON.stringify(after))]);
      return files;
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('v6 proves a required row member from its exact encoded request and leaves the draft and v5 unchanged', async () => withFiles(async write => {
  const files = await write(shared, required);
  const request = new URLSearchParams([
    ['_bc_csrf', 'fixture'], ['_bc_action', 'send'],
    [rowOrderName('items'), encodeRowKey('0')], [keyedFieldName('items', '0', 'id'), '0'],
  ]).toString();
  const v6 = await compareFormFiles(...files, 'v6', 'send');
  expect(v6).toMatchObject({ format: 'typehtml-form-diff/6', status: 'breaking', decodedShape: 'unchanged', applicationBehavior: 'not-evaluated',
    changes: [{ path: '/collections/items/fields/description', wireEffect: 'breaking', transportWitness: {
      contentType: 'application/x-www-form-urlencoded', bodySha256: sourceSha256(Buffer.from(request)), bodyBytes: request.length,
      entries: 4, files: 0, before: 'accepted', after: { code: 'REQUIRED' },
    } }],
  });
  expect(v6.changes).toHaveLength(1);
  expect(JSON.stringify(v6)).not.toContain(request);
  expect(await compareFormFiles(...files, 'v6', 'send')).toEqual(v6);
  expect(await compareFormFiles(...files, 'v6', 'draft')).toMatchObject({ status: 'compatible', changes: [] });
  expect(await compareFormFiles(...files, 'v5', 'send')).toMatchObject({ format: 'typehtml-form-diff/5', status: 'unknown',
    changes: [{ path: '/collections/items/fields', replay: { reason: 'out-of-scope' } }],
  });
  expect(formDiffFailsGate(v6, 'breaking')).toBe(true);
  await expect(compareFormFiles(...files, 'v6')).rejects.toThrow('select an action ID');
}));

test('v6 attributes blank-but-present members and supports an opaque output and the existing request key', async () => withFiles(async write => {
  const row = { ...collections.items, fields: {
    ...collections.items.fields, description: { ...collections.items.fields.description, required: true },
  } } as const;
  const before = { ...shared, protocol: { requestKey: 'required' }, collections: { items: row }, actions: {
    ...shared.actions, send: { ...shared.actions.send, output: 'opaque' },
  } } as const;
  const after = { ...before, actions: { ...before.actions, send: { ...before.actions.send, validation: required.actions.send.validation } } };
  const result = await compareFormFiles(...await write(before, after), 'v6', 'send');
  expect(result).toMatchObject({ status: 'breaking', changes: [
    { path: '/collections/items/fields/description', transportWitness: { entries: 6, after: { code: 'MIN_LENGTH' } } },
  ] });
  expect(result.changes).toHaveLength(1);
}));

test('v6 proves row minima, row maxima, and both declared URL-encoded request budgets', async () => withFiles(async write => {
  const limits = { maxBytes: 512, maxEntries: 32 };
  const before = { ...shared, limits };
  const after = { ...before, collections: { items: { ...collections.items, maxItems: 1 } }, actions: {
    ...shared.actions, send: { ...shared.actions.send, validation: { minRows: { items: 1 } } },
  } };
  const rows = await compareFormFiles(...await write(before, after), 'v6', 'send');
  expect(rows).toMatchObject({ status: 'breaking', changes: [
    { path: '/collections/items/items', counts: { before: { min: 0, max: 3 }, after: { min: 1, max: 1 }, witnessCount: 0 },
      transportWitness: { count: 0, entries: 2, after: { code: 'MIN_ITEMS' } } },
  ] });
  const maximum = await compareFormFiles(...await write(before, { ...after, actions: shared.actions }), 'v6', 'send');
  expect(maximum).toMatchObject({ status: 'breaking', changes: [
    { path: '/collections/items/items', transportWitness: { count: 2, entries: 6, after: { code: 'INVALID_ROW_ORDER', httpStatus: 400 } } },
  ] });
  const caps = await compareFormFiles(...await write(before, { ...before, limits: { maxBytes: 50, maxEntries: 4 } }), 'v6', 'send');
  expect(caps.changes).toMatchObject([
    { path: '/limits/maxBytes', wireEffect: 'breaking', transportWitness: { after: { code: 'BODY_TOO_LARGE', httpStatus: 413 } } },
    { path: '/limits/maxEntries', wireEffect: 'unknown', replay: { reason: 'no-confirmed-rejection' } },
  ]);
  const entries = await compareFormFiles(...await write(before, { ...before, limits: { ...limits, maxEntries: 4 } }), 'v6', 'send');
  expect(entries).toMatchObject({ status: 'breaking', changes: [
    { path: '/limits/maxEntries', transportWitness: { entries: 6, after: { code: 'TOO_MANY_ENTRIES', httpStatus: 413 } } },
  ] });
}));

test('v6 never assigns a row maximum rejection to the wrong collection', async () => withFiles(async write => {
  const group = { ...collections.items, minItems: 2, maxItems: 2 };
  const next = { ...group, minItems: 0, maxItems: 1 };
  const before = { ...shared, collections: { first: group, second: group } };
  const after = { ...shared, collections: { first: next, second: next } };
  const report = await compareFormFiles(...await write(before, after), 'v6', 'send');
  expect(report.changes).toMatchObject([
    { path: '/collections/first/items', wireEffect: 'breaking', transportWitness: { count: 2, after: { code: 'INVALID_ROW_ORDER' } } },
    { path: '/collections/second/items', wireEffect: 'unknown', replay: { reason: 'no-confirmed-rejection' } },
  ]);
  expect(report.changes[1]).not.toHaveProperty('transportWitness');
}));

test('v6 keeps unconstructable rows and unsupported canonical profiles unknown', async () => withFiles(async write => {
  const empty = { items: { ...collections.items, maxItems: 0 } };
  const noRows = await compareFormFiles(...await write({ ...shared, collections: empty }, { ...required, collections: empty }), 'v6', 'send');
  expect(noRows).toMatchObject({ status: 'unknown', changes: [
    { path: '/collections/items/fields/description', replay: { reason: 'no-candidate' } },
  ] });
  const multipart = await compareFormFiles(...await write({ ...shared, multipart: {} }, { ...required, multipart: {} }), 'v6', 'send');
  expect(multipart).toMatchObject({ status: 'unknown', changes: [{ path: '/collections/items/fields', replay: { reason: 'out-of-scope' } }] });
  const renamed = await compareFormFiles(...await write(shared, { ...required, formId: 'new.purchase' }), 'v6', 'send');
  expect(renamed.changes[0]).toMatchObject({ path: '/formId', wireEffect: 'breaking' });
  expect(renamed.changes[1]).toMatchObject({ path: '/collections/items/fields', replay: { reason: 'out-of-scope' } });
  expect(formDiffFailsGate(noRows, 'breaking')).toBe(false);
  expect(formDiffFailsGate(noRows, 'any-risk')).toBe(true);
}));

test('v6 applies the shared replay budget to canonical member witnesses', async () => withFiles(async write => {
  const groups = Array.from({ length: 66 }, (_, index) => 'group' + String(index).padStart(2, '0'));
  const before = { ...shared, collections: Object.fromEntries(groups.map(name => [name, { ...collections.items, maxItems: 1 }])) };
  const after = { ...before, actions: { ...before.actions, send: { ...before.actions.send, validation: {
    requiredRowFields: Object.fromEntries(groups.map(name => [name, ['description']])),
  } } } };
  const report = await compareFormFiles(...await write(before, after), 'v6', 'send');
  expect(report.changes).toHaveLength(groups.length);
  expect(report.changes.filter(change => 'transportWitness' in change)).toHaveLength(64);
  expect(report.changes.slice(64)).toMatchObject(groups.slice(64).map(name => ({
    path: `/collections/${name}/fields/description`, wireEffect: 'unknown', replay: { reason: 'budget-exhausted' },
  })));
}));
