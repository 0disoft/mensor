import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceSha256 } from '../../src/contract/behavior.ts';
import { compareFormFiles, formDiffFailsGate } from '../../src/contract/form-diff.ts';
import type { FormContractDefinition } from '../../src/index.ts';

const base = {
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'draft', fields: {},
  actions: {
    draft: { path: '/purchase', label: 'Draft', output: 'opaque' },
    send: { path: '/purchase', label: 'Send', output: 'opaque' },
  },
  uploads: { quote: {}, receipts: { multiple: true, maxFiles: 3 } },
  multipart: { maxFiles: 4, maxFileBytes: 12, maxTotalFileBytes: 24, maxParts: 12 },
} as const satisfies FormContractDefinition;

async function compare(before: FormContractDefinition, after: FormContractDefinition, action = 'send') {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-v7-'));
  const left = join(root, 'before.json');
  const right = join(root, 'after.json');
  try {
    await Promise.all([writeFile(left, JSON.stringify(before)), writeFile(right, JSON.stringify(after))]);
    const legacy = await compareFormFiles(left, right, 'v6', action);
    const current = await compareFormFiles(left, right, 'v7', action);
    return { legacy, current };
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('v7 confirms action-specific upload requirements on identical bytes without changing v6 or drafts', async () => {
  const after = { ...base, actions: { ...base.actions, send: { ...base.actions.send,
    validation: { requiredUploads: ['quote'], minFiles: { receipts: 2 } },
  } } };
  const { current, legacy } = await compare(base, after);
  const body = ['_bc_csrf', '_bc_action'].map((key, i) =>
    '--typehtml-compatibility-v4\r\nContent-Disposition: form-data; name="' + key + '"\r\n\r\n' + (i ? 'send' : 'fixture') + '\r\n'
  ).join('') + '--typehtml-compatibility-v4--\r\n';
  const witness = { bodySha256: sourceSha256(Buffer.from(body)), bodyBytes: body.length, files: 0, count: 0,
    contentType: 'multipart/form-data; boundary=typehtml-compatibility-v4', entries: 2, before: 'accepted' };
  expect(current).toMatchObject({ status: 'breaking', format: 'typehtml-form-diff/7', applicationBehavior: 'not-evaluated', changes: [
    { path: '/uploads/quote/files', transportWitness: { ...witness, after: { code: 'REQUIRED' } } },
    { path: '/uploads/receipts/files', transportWitness: { ...witness, after: { code: 'MIN_FILES' } } },
  ] });
  expect(legacy.status).toBe('unknown');
  expect(legacy.changes.every(change => 'replay' in change && change.replay.reason === 'out-of-scope')).toBe(true);
  expect((await compare(base, after, 'draft')).current).toMatchObject({ status: 'compatible', changes: [] });
  expect(formDiffFailsGate(current, 'breaking')).toBe(true);
  expect(formDiffFailsGate(legacy, 'breaking')).toBe(false);
});

test('v7 proves a slot maximum independently of multipart transport limits', async () => {
  const after = { ...base, uploads: { ...base.uploads, receipts: { multiple: true, maxFiles: 1 } } };
  const { current } = await compare(base, after);
  expect(current.changes).toMatchObject([{ path: '/uploads/receipts/files', wireEffect: 'breaking',
    transportWitness: { files: 2, count: 2, after: { code: 'MAX_FILES' } } }]);
  const limited = { ...base.multipart, maxFiles: 1 };
  const blocked = (await compare({ ...base, multipart: limited }, { ...after, multipart: limited })).current;
  expect(blocked.changes).toMatchObject([{ wireEffect: 'unknown', replay: { reason: 'no-candidate' } }]);
  expect(blocked.changes[0]).not.toHaveProperty('transportWitness');
});

test('v7 isolates per-file and aggregate byte limits and file count rejections', async () => {
  const { current } = await compare(base, { ...base, multipart: { ...base.multipart, maxFileBytes: 5, maxTotalFileBytes: 9, maxFiles: 2 } });
  expect(current.changes).toMatchObject([
    { path: '/multipart/maxFileBytes', transportWitness: { files: 1, after: { code: 'FILE_TOO_LARGE', httpStatus: 413 } } },
    { path: '/multipart/maxFiles', transportWitness: { files: 3, after: { code: 'TOO_MANY_FILES', httpStatus: 413 } } },
    { path: '/multipart/maxTotalFileBytes', transportWitness: { files: 2, after: { code: 'TOTAL_FILES_TOO_LARGE', httpStatus: 413 } } },
  ]);
  const conflict = await compare(base, { ...base, multipart: { ...base.multipart, maxFileBytes: 5, maxTotalFileBytes: 9, maxFiles: 1 } });
  expect(conflict.current.changes.at(-1)).toMatchObject({ wireEffect: 'unknown', replay: { reason: 'no-confirmed-rejection' } });
});

test('v7 can combine text and files to exceed the actual multipart part budget', async () => {
  const before = { ...base, fields: { title: { type: 'string' } } } as const;
  const { current } = await compare(before, { ...before, multipart: { ...before.multipart, maxParts: 6 } });
  expect(current.changes).toMatchObject([{ path: '/multipart/maxParts', wireEffect: 'breaking',
    transportWitness: { files: 4, entries: 7, after: { code: 'TOO_MANY_PARTS', httpStatus: 413 } } }]);
});

test('v7 leaves unsupported or oversized candidates unknown and keeps URL-encoded replay', async () => {
  const large = { ...base, multipart: { maxFileBytes: 400000 } };
  const oversized = await compare(large, { ...large, multipart: { maxFileBytes: 300000 } });
  expect(oversized.current.status).toBe('unknown');
  expect(oversized.current.changes[0]).not.toHaveProperty('transportWitness');
  const renamed = await compare(base, { ...base, formId: 'renamed', multipart: { ...base.multipart, maxFiles: 2 } });
  expect(renamed.current.changes.at(-1)).toMatchObject({ wireEffect: 'unknown', replay: { reason: 'out-of-scope' } });
  const plain = { ...base, fields: { title: { type: 'string' } }, uploads: undefined, multipart: undefined } as const;
  const encoded = await compare(plain, { ...plain, limits: { maxEntries: 1 } });
  expect(encoded.legacy.status).toBe('breaking');
  expect(encoded.current).toEqual({ ...encoded.legacy, format: 'typehtml-form-diff/7' });
});

test('v7 never promotes an upload change after exhausting the shared replay budget', async () => {
  const names = Array.from({ length: 65 }, (_, index) => 'file' + index.toString().padStart(2, '0'));
  const before = { ...base, uploads: Object.fromEntries(names.map(name => [name, {}])),
    limits: { maxEntries: 100 }, multipart: { maxFiles: 70, maxParts: 100 } };
  const { current } = await compare(before, { ...before, actions: { ...base.actions,
    send: { ...base.actions.send, validation: { requiredUploads: names } } } });
  expect(current.changes.filter(change => 'transportWitness' in change)).toHaveLength(64);
  expect(current.changes.at(-1)).toMatchObject({ path: '/uploads/file64/files', wireEffect: 'unknown', replay: { reason: 'budget-exhausted' } });
}, 60000);
