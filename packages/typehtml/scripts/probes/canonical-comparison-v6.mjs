import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

const output = { type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'string' } } };
const before = {
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'send', fields: {},
  actions: {
    send: { path: '/purchase', label: 'Send', output },
    draft: { path: '/purchase', label: 'Draft', output, formNoValidate: true },
  },
  collections: { items: { maxItems: 2, rowKey: 'id', fields: {
    id: { type: 'string', required: true, minLength: 1, maxLength: 64 },
    description: { type: 'string', maxLength: 80 },
  } } },
};
const after = { ...before, actions: { ...before.actions, send: { ...before.actions.send,
  validation: { requiredRowFields: { items: ['description'] } },
} } };
await Promise.all([
  writeFile('replay-before.json', JSON.stringify(before)),
  writeFile('replay-after.json', JSON.stringify(after)),
]);
function compare(profile, action, exitCode) {
  const result = spawnSync(process.execPath, ['node_modules/@0disoft/typehtml/dist/cli.js', 'compare',
    '--before', 'replay-before.json', '--after', 'replay-after.json', '--format', profile, '--action', action, '--fail-on', 'breaking',
  ], { encoding: 'utf8', timeout: 10_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, exitCode, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}
const legacy = compare('v5', 'send', 0);
assert.equal(legacy.changes[0].replay.reason, 'out-of-scope');
const draft = compare('v6', 'draft', 0);
assert.equal(draft.status, 'compatible');
assert.deepEqual(draft.changes, []);
const result = compare('v6', 'send', 1);
assert.equal(result.format, 'typehtml-form-diff/6');
assert.equal(result.status, 'breaking');
assert.equal(result.changes.length, 1);
const change = result.changes[0];
assert.equal(change.path, '/collections/items/fields/description');
assert.equal(change.transportWitness.before, 'accepted');
assert.equal(change.transportWitness.after.code, 'REQUIRED');
assert.match(change.transportWitness.bodySha256, /^[a-f0-9]{64}$/);
const uploads = { ...before, multipart: {}, uploads: { quotes: { multiple: true } } };
await writeFile('replay-before.json', JSON.stringify(uploads));
await writeFile('replay-after.json', JSON.stringify({ ...uploads, actions: { ...uploads.actions,
  send: { ...before.actions.send, validation: { minFiles: { quotes: 2 } } } } }));
assert.equal(compare('v6', 'send', 0).status, 'unknown');
assert.equal(compare('v7', 'draft', 0).status, 'compatible');
const files = compare('v7', 'send', 1);
assert.equal(files.format, 'typehtml-form-diff/7');
assert.equal(files.status, 'breaking');
assert.equal(files.changes[0].path, '/uploads/quotes/files');
assert.equal(files.changes[0].transportWitness.after.code, 'MIN_FILES');
assert.match(files.changes[0].transportWitness.contentType, /^multipart\/form-data;/);
console.log(JSON.stringify({ passed: true }));
