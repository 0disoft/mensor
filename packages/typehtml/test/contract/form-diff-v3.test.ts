import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareFormFiles, formDiffFailsGate } from '../../src/contract/form-diff.ts';
import { bindTypedSchemaForm } from '../../src/form/schema-form.ts';
import { readSchemaRequest } from '../../src/form/schema-request.ts';
import { defineWireForm, type WireFormDefinition } from '../../src/form/wire-manifest.ts';
import { bindContractAction, defineFormContract, getKeyedRowProps, type FormContractDefinition } from '../../src/index.ts';

const identity = { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value }) } };
const base = { id: 'order.save', path: '/save', fields: { owner: { type: 'string', required: true, minLength: 1 } } } as const;
const key = { type: 'string', required: true, minLength: 1, maxLength: 16 } as const;
const row = { maxItems: 3, rowKey: 'key', fields: { key, alternate: key } };
const withRows = (minItems: number, maxItems: number): WireFormDefinition =>
  ({ ...base, collections: { rows: { ...row, minItems, maxItems } } });
const withFiles = (upload: NonNullable<WireFormDefinition['uploads']>[string]): WireFormDefinition =>
  ({ ...base, multipart: {}, uploads: { files: upload } });

async function fixture(run: (compare: ReturnType<typeof fixtures>) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-compare-v3-'));
  try { await run(fixtures(directory)); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

function fixtures(directory: string) {
  const before = join(directory, 'before.json');
  const after = join(directory, 'after.json');
  const compare = async (a: WireFormDefinition, b: WireFormDefinition) => {
    await Promise.all([writeFile(before, JSON.stringify(defineWireForm(a).definition)), writeFile(after, JSON.stringify(defineWireForm(b).definition))]);
    return compareFormFiles(before, after, 'v3');
  };
  return Object.assign(compare, { before, after });
}

function rowRequest(count: number) {
  const body = new URLSearchParams([['_bc_csrf', 'fixture'], ['owner', 'x']]);
  for (let index = 0; index < count; index++) {
    body.set(`rows[${index}].key`, String(index));
    body.set(`rows[${index}].alternate`, 'x');
  }
  return new Request('https://example.test/save', { method: 'POST', body });
}

function fileRequest(files: Readonly<Record<string, number>>) {
  const body = new FormData();
  body.append('_bc_csrf', 'fixture');
  body.append('owner', 'x');
  for (const [name, count] of Object.entries(files)) {
    for (let index = 0; index < count; index++) body.append(name, new Blob(['x'], { type: 'text/plain' }), 'fixture.txt');
  }
  return new Request('https://example.test/save', { method: 'POST', body });
}

async function decode(definition: WireFormDefinition, request: Request) {
  const form = bindTypedSchemaForm(defineWireForm(definition), { input: identity, output: identity });
  const input = await readSchemaRequest(form, request, false);
  try { return await input.validate(); }
  finally { await input.dispose?.(); }
}

const canonicalAction = { path: '/save', label: 'Save', output: 'opaque' } as const;
const canonical = {
  format: 'typehtml-form/2', formId: 'order', primaryActionId: 'save', fields: {},
  actions: { save: canonicalAction, draft: { ...canonicalAction, label: 'Draft' } },
} as const satisfies FormContractDefinition;

async function decodeCanonical(definition: FormContractDefinition, action: string, body: URLSearchParams | FormData) {
  const form = bindContractAction(defineFormContract(definition), action, { input: identity, output: identity });
  const request = new Request('https://example.test/save', { method: 'POST', body });
  const input = await readSchemaRequest(form, request, false);
  try { return await input.validate(); }
  finally { await input.dispose?.(); }
}

test('v3 counts required keyed-row entries at the exact canonical budget', async () => fixture(async ({ before, after }) => {
  const rows = { maxItems: 1, rowKey: 'key', fields: { key } };
  const previous = { ...canonical, collections: { rows }, limits: { maxEntries: 3 } };
  const narrowed = { ...previous, collections: { rows: { ...rows, maxItems: 0 } } };
  const { order, identity: rowKey } = getKeyedRowProps('rows', '0', 'key');
  const request = new URLSearchParams([['_bc_csrf', 'fixture'], [order.name, order.value], [rowKey.name, rowKey.value]]);
  await writeFile(before, JSON.stringify(previous));
  await writeFile(after, JSON.stringify(narrowed));

  expect(await decodeCanonical(previous, 'save', request)).toMatchObject({ ok: true });
  await expect(decodeCanonical(narrowed, 'save', request)).rejects.toMatchObject({ code: 'INVALID_ROW_ORDER' });
  expect((await compareFormFiles(before, after, 'v3', 'save')).changes).toMatchObject([
    { path: '/collections/rows/items', wireEffect: 'breaking', counts: { witnessCount: 1 } },
  ]);

  const capped = { ...previous, limits: { maxEntries: 2 } };
  await writeFile(before, JSON.stringify(capped));
  await writeFile(after, JSON.stringify({ ...narrowed, limits: capped.limits }));
  await expect(decodeCanonical(capped, 'save', request)).rejects.toMatchObject({ code: 'TOO_MANY_ENTRIES' });
  const report = await compareFormFiles(before, after, 'v3', 'save');
  expect(report.changes).toMatchObject([{ path: '/collections/rows/items', wireEffect: 'unknown' }]);
  expect(report.changes[0]).not.toHaveProperty('counts.witnessCount');
  expect(formDiffFailsGate(report, 'breaking')).toBe(false);
}));

test('v3 accounts for the secondary canonical action selector in file count witnesses', async () => fixture(async ({ before, after }) => {
  const previous = { ...canonical, uploads: { files: { multiple: true, maxFiles: 2 } },
    limits: { maxEntries: 3 }, multipart: { maxFiles: 2 } };
  const narrowed = { ...previous, uploads: { files: { multiple: true, maxFiles: 1 } }, multipart: { maxFiles: 1 } };
  await writeFile(before, JSON.stringify(previous));
  await writeFile(after, JSON.stringify(narrowed));
  const body = new FormData();
  body.append('_bc_csrf', 'fixture');
  body.append('files', new Blob(['x']), 'a.txt');
  body.append('files', new Blob(['x']), 'b.txt');
  expect(await decodeCanonical(previous, 'save', body)).toMatchObject({ ok: true });
  expect((await compareFormFiles(before, after, 'v3', 'save')).changes).toMatchObject([
    { path: '/multipart/maxFiles', wireEffect: 'breaking' }, { path: '/uploads/files/files', wireEffect: 'breaking' },
  ]);
  body.append('_bc_action', 'draft');
  await expect(decodeCanonical(previous, 'draft', body)).rejects.toMatchObject({ code: 'TOO_MANY_ENTRIES' });
  expect((await compareFormFiles(before, after, 'v3', 'draft')).changes).toMatchObject([
    { path: '/multipart/maxFiles', wireEffect: 'unknown' }, { path: '/uploads/files/files', wireEffect: 'unknown' },
  ]);
}));

test('v3 reports previous accepted row counts for tighter lower and upper bounds', async () => fixture(async (compare) => {
  const before = withRows(1, 3);
  const higherMin = withRows(2, 3);
  const lowerMax = withRows(1, 1);
  const minimum = await compare(before, higherMin);
  expect(minimum.changes).toMatchObject([{ path: '/collections/rows/items', wireEffect: 'breaking', decodedShape: 'unchanged',
    counts: { before: { min: 1, max: 3 }, after: { min: 2, max: 3 }, witnessCount: 1 } }]);
  expect(await decode(before, rowRequest(1))).toMatchObject({ ok: true });
  expect(await decode(higherMin, rowRequest(1))).toMatchObject({ ok: false, issues: [{ code: 'MIN_ITEMS' }] });
  const maximum = await compare(before, lowerMax);
  expect(maximum.changes).toMatchObject([{ path: '/collections/rows/items', wireEffect: 'breaking', counts: { witnessCount: 2 } }]);
  expect(await decode(before, rowRequest(2))).toMatchObject({ ok: true });
  await expect(decode(lowerMax, rowRequest(2))).rejects.toMatchObject({ code: 'INVALID_KEY' });
  expect((await compare(lowerMax, withRows(0, 3))).changes).toMatchObject([
    { wireEffect: 'compatible', decodedShape: 'unchanged', counts: { before: { min: 1, max: 1 }, after: { min: 0, max: 3 } } },
  ]);
}));

test('v3 keeps coupled bounds, member changes and row-key replacement open', async () => fixture(async (compare) => {
  const before = withRows(0, 3);
  const after = withRows(0, 1);
  const caps = { maxEntries: 4 };
  const coupled = await compare({ ...before, limits: caps }, { ...after, limits: caps });
  expect(coupled.changes).toMatchObject([{ path: '/collections/rows/items', wireEffect: 'unknown' }]);
  expect(coupled.changes[0]).not.toHaveProperty('counts.witnessCount');
  await expect(decode({ ...before, limits: caps }, rowRequest(2))).rejects.toMatchObject({ code: 'TOO_MANY_ENTRIES' });
  const changed = await compare(before, { ...after, collections: {
    rows: { ...row, maxItems: 1, rowKey: 'alternate', fields: { ...row.fields, flag: { type: 'boolean' } } },
  } });
  expect(changed.changes.map(({ path, wireEffect, decodedShape }) => [path, wireEffect, decodedShape])).toEqual([
    ['/collections/rows/rowKey', 'unknown', 'unknown'], ['/collections/rows/fields', 'unknown', 'unknown'], ['/collections/rows/items', 'unknown', 'unknown'],
  ]);
  const opaqueFields = { ...base.fields, owner: { ...base.fields.owner, pattern: '^x$' } };
  expect((await compare({ ...before, fields: opaqueFields }, { ...after, fields: opaqueFields })).status).toBe('unknown');
}));

test('v3 normalizes upload counts and keeps shape-only changes separate from wire breakage', async () => fixture(async (compare) => {
  const single = withFiles({ maxFiles: 1, accept: ['.txt'] });
  const array = withFiles({ multiple: true, maxFiles: 1, accept: ['.zip'] });
  const shape = await compare(single, array);
  expect(shape).toMatchObject({ format: 'typehtml-form-diff/3', status: 'compatible', decodedShape: 'changed', applicationBehavior: 'not-evaluated' });
  expect(shape.changes.map(({ path, wireEffect, decodedShape }) => [path, wireEffect, decodedShape])).toEqual([
    ['/uploads/files/multiple', 'compatible', 'changed'], ['/uploads/files/accept', 'compatible', 'unchanged'],
  ]);
  expect(formDiffFailsGate(shape, 'breaking')).toBe(false);
  expect(formDiffFailsGate(shape, 'any-risk')).toBe(true);
  expect(await decode(single, fileRequest({ files: 1 }))).toMatchObject({ ok: true, value: { files: { kind: 'typehtml-upload/1' } } });
  expect(await decode(array, fileRequest({ files: 1 }))).toMatchObject({ ok: true, value: { files: [{ kind: 'typehtml-upload/1' }] } });
  expect(await decode(array, fileRequest({}))).toMatchObject({ ok: true, value: { files: [] } });
  const before = withFiles({ multiple: true });
  const lowerMax = withFiles({ multiple: true, maxFiles: 1 });
  const higherMin = withFiles({ multiple: true, required: true });
  const counts = await compare(before, lowerMax);
  expect(counts.changes).toMatchObject([{ path: '/uploads/files/files', wireEffect: 'breaking',
    counts: { before: { min: 0, max: 4 }, after: { min: 0, max: 1 }, witnessCount: 2 } }]);
  expect(await decode(before, fileRequest({ files: 2 }))).toMatchObject({ ok: true });
  expect(await decode(lowerMax, fileRequest({ files: 2 }))).toMatchObject({ ok: false, issues: [{ code: 'MAX_FILES' }] });
  expect((await compare(before, higherMin)).changes).toMatchObject([{ wireEffect: 'breaking', counts: { witnessCount: 0 } }]);
  expect(await decode(before, fileRequest({})).then(({ ok }) => ok)).toBe(true);
  expect(await decode(higherMin, fileRequest({}))).toMatchObject({ ok: false, issues: [{ code: 'REQUIRED' }] });
  expect((await compare(higherMin, withFiles({ multiple: true, minFiles: 1, maxFiles: 4 }))).changes).toEqual([]);
  const coupled = await compare({ ...before, multipart: { maxFiles: 1 } }, { ...lowerMax, multipart: { maxFiles: 1 } });
  expect(coupled.status).toBe('unknown');
}));

test('v3 proves a total multipart limit with a submission spanning file fields', async () => fixture(async (compare) => {
  const before = { ...base, multipart: { maxFiles: 2 }, uploads: { first: { required: true }, second: { required: true } } };
  const after = { ...before, multipart: { maxFiles: 1 } };
  const report = await compare(before, after);
  expect(report.changes).toMatchObject([{ path: '/multipart/maxFiles', wireEffect: 'breaking', counts: { witnessCount: 2 } }]);
  expect(await decode(before, fileRequest({ first: 1, second: 1 }))).toMatchObject({ ok: true });
  await expect(decode(after, fileRequest({ first: 1, second: 1 }))).rejects.toMatchObject({ code: 'TOO_MANY_FILES' });
  const one = withFiles({ maxFiles: 1 });
  expect((await compare(one, { ...one, multipart: { maxFiles: 1 } })).status).toBe('unknown');
  expect((await compare({ ...one, multipart: { maxFiles: 1 } }, one)).status).toBe('compatible');
  const additional = { ...base, multipart: {}, uploads: { toString: { multiple: true } } };
  expect((await compare({ ...base, multipart: {} }, additional)).changes).toMatchObject([{ path: '/uploads/toString', wireEffect: 'unknown' }]);
}));

test('CLI opts in to v3 and retains the legacy collection and upload report formats', async () => fixture(async (compare) => {
  const report = await compare(withRows(0, 3), withRows(0, 1));
  const args = [process.execPath, join(import.meta.dir, '../../src/cli.ts'), 'compare', '--before', compare.before, '--after', compare.after];
  const v3 = Bun.spawnSync([...args, '--format', 'v3', '--fail-on', 'breaking']);
  expect(v3.exitCode).toBe(1);
  expect(JSON.parse(v3.stdout.toString())).toEqual(report);
  for (const [format, flags] of [['typehtml-form-diff/1', []], ['typehtml-form-diff/2', ['--format', 'v2']]] as const) {
    const legacy = Bun.spawnSync([...args, ...flags, '--fail-on', 'breaking']);
    expect(legacy.exitCode).toBe(0);
    expect(JSON.parse(legacy.stdout.toString())).toMatchObject({ format, status: 'unknown', changes: [{ path: '/collections' }] });
  }
  const invalid = Bun.spawnSync([...args, '--format', 'v3', '--fail-on', 'bad']);
  expect(invalid.exitCode).toBe(2);
  expect(JSON.parse(invalid.stdout.toString())).toMatchObject({ format: 'typehtml-form-diff/3', status: 'error' });
}));
