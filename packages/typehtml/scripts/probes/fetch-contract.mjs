// Run through scripts/fetch-contract-smoke.ts in a disposable consumer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { encodeRowKey, keyedFieldName, rowOrderName, CONTRACT_SUBMISSION_MEDIA_TYPE } from '@0disoft/typehtml/fetch';

const resolveTools = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = resolveTools('miniflare');
const { build } = resolveTools('esbuild');
const cli = './node_modules/@0disoft/typehtml/dist/cli.js';
for (const [form, directory] of [['form.json', 'generated'], ['fetch-multipart.json', 'generated-multipart']]) {
  const generateArgs = [cli, 'generate', '--form', form, '--out-dir', directory, '--with-fetch'];
  assert.equal(JSON.parse(execFileSync(process.execPath, generateArgs, { encoding: 'utf8' })).status, 'written');
  assert.equal(JSON.parse(execFileSync(process.execPath, [...generateArgs, '--check'], { encoding: 'utf8' })).status, 'current');
}
const tsc = './node_modules/typescript/bin/tsc';
execFileSync(process.execPath, [tsc, '--project', 'tsconfig.json'], { stdio: 'inherit' });

const original = await readFile('fetch-contract-fixture.mjs', 'utf8');
async function buildServer(contents, path) {
  const server = await build({
    stdin: { contents, resolveDir: process.cwd(), loader: 'js' },
    bundle: true, format: 'esm', platform: 'node', packages: 'external', write: false,
  });
  await writeFile(path, server.outputFiles[0].text);
}
await Promise.all([
  buildServer(original.replace('@0disoft/typehtml/fetch', '@0disoft/typehtml/v1')
    .replaceAll('form-definition.fetch.ts', 'form-definition.ts'), 'fetch-contract-node.mjs'),
  buildServer(original, 'fetch-contract-portable.mjs'),
]);
const { default: node, origin, token, row, definition } = await import('./fetch-contract-node.mjs');
const { default: portable } = await import('./fetch-contract-portable.mjs');

const descriptionKey = keyedFieldName('items', row, 'description');
const form = (action, reason, csrf = token, item) => {
  const body = new URLSearchParams({ _bc_action: action, _bc_csrf: csrf, reason });
  if (item !== undefined) {
    body.append(rowOrderName('items'), encodeRowKey(row));
    body.append(keyedFieldName('items', row, 'id'), row);
    body.append(keyedFieldName('items', row, 'quantity'), '2');
    if (item.description !== undefined) body.append(descriptionKey, item.description);
  }
  return body.toString();
};
const headers = { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' };
const post = (body, extra = {}) => ({ method: 'POST', headers: { ...headers, ...extra }, body });
const enhanced = { Accept: CONTRACT_SUBMISSION_MEDIA_TYPE };
const preview = form('preview', '');
const named = { description: 'Clips' };
const exact = preview + 'x'.repeat(definition.limits.maxBytes - preview.length);
const cases = [
  ['idempotency', '/probe/idempotency', {}, 200],
  ['digests', '/probe/digests', {}, 200],
  ['preview blank', '/purchase', post(preview), 303],
  ['save missing reason and rows', '/purchase', post(form('save', '')), 422],
  ['preview missing description', '/purchase', post(form('preview', '', token, {})), 303],
  ['save missing description', '/purchase', post(form('save', '물품 구매', token, {})), 422],
  ['enhanced blank description', '/purchase', post(form('save', '물품 구매', token, { description: '' }), enhanced), 422],
  ['save keyed row', '/purchase', post(form('save', '물품 구매', token, named)), 303],
  ['enhanced invalid', '/purchase', post(form('save', '', token, named), enhanced), 422],
  ['enhanced success', '/purchase', post(form('save', '물품 구매', token, named), enhanced), 200],
  ['bad CSRF', '/purchase', post(form('preview', '', 'different')), 403],
  ['bad origin', '/purchase', post(preview, { Origin: 'https://different.test' }), 403],
  ['exact byte limit', '/purchase', post(exact), 303],
  ['above byte limit', '/purchase', post(exact + 'x'), 413],
  ['multipart transport', '/purchase', post(preview, { 'Content-Type': 'multipart/form-data; boundary=fixture' }), 415],
  ['chunked overflow', '/probe/stream/overflow', {}, 413],
  ['cancel pending body', '/probe/stream/cancel', {}, 400],
  ['body read timeout', '/probe/stream/timeout', {}, 408],
];
const multipartCases = [
  ['success', 303, null, 1],
  ['draft', 303, null, 0],
  ['missing', 422, null, 0],
  ['size', 413, 'FILE_TOO_LARGE', 1],
  ['count', 413, 'TOO_MANY_FILES', 1],
  ['cancel', 400, 'BODY_READ_ABORTED', 1],
  ['timeout', 408, 'BODY_READ_TIMEOUT', 1],
  ['storage', 500, 'INTERNAL_ERROR', 1],
  ['selector', 400, 'ACTION_MISMATCH', 1],
  ['csrf', 403, 'CSRF_INVALID', 1],
  ['forbidden', 404, 'NOT_FOUND', 1],
  ['unauthenticated', 401, 'UNAUTHENTICATED', 0],
];
cases.push(...multipartCases.map(([mode, status]) => ['multipart ' + mode, '/probe/multipart/' + mode, {}, status]));
const selected = ['content-type', 'location', 'typehtml-form', 'typehtml-action', 'typehtml-contract', 'vary', 'x-stream-released', 'x-stream-cancelled'];
await writeFile('fetch-contract-cases.json', JSON.stringify({ origin, cases, selected }));
await writeFile('fetch-contract-bun.mjs', `
import { readFile } from 'node:fs/promises';
const { default: app } = await import(process.argv[2]);
const { origin, cases, selected } = JSON.parse(await readFile('fetch-contract-cases.json', 'utf8'));
const answers = await Promise.all(cases.map(async ([name, path, init]) => {
  const response = await app.fetch(new Request(origin + path, init));
  return { name, status: response.status, headers: selected.map(header => response.headers.get(header)), body: await response.text() };
}));
console.log(JSON.stringify(answers));
`);

const bundle = await build({
  stdin: { contents: "export { default } from './fetch-contract-fixture.mjs';", resolveDir: process.cwd() },
  bundle: true, format: 'esm', platform: 'browser', write: false, metafile: true,
});
assert.deepEqual(Object.values(bundle.metafile.outputs).flatMap(output => output.imports), []);
const compatibilityDate = '2026-12-04';
const compatibilityFlags = ['no_nodejs_compat', 'no_nodejs_compat_v2'];
const runtimeOptions = { modules: true, script: bundle.outputFiles[0].text, compatibilityDate, compatibilityFlags };
const worker = new Miniflare(convertV4MiniflareOptions?.(runtimeOptions) ?? runtimeOptions);
const run = dispatch => Promise.all(cases.map(async ([name, path, init]) => {
  const response = await dispatch(origin + path, { ...init, redirect: 'manual' });
  return { name, status: response.status, headers: selected.map(header => response.headers.get(header)), body: await response.text() };
}));
try {
  const globals = await worker.dispatchFetch(origin + '/probe/globals');
  assert.deepEqual(await globals.json(), { node: 'undefined', buffer: 'undefined' });
  const [nodeReport, nodeFetchReport, workerReport] = await Promise.all([
    run((url, init) => node.fetch(new Request(url, init))),
    run((url, init) => portable.fetch(new Request(url, init))),
    run((url, init) => worker.dispatchFetch(url, init)),
  ]);
  const bunReport = module => JSON.parse(execFileSync('bun', ['fetch-contract-bun.mjs', module], { encoding: 'utf8' }));
  const bunNodeReport = bunReport('./fetch-contract-node.mjs');
  const bunFetchReport = bunReport('./fetch-contract-portable.mjs');
  for (const [index, reference] of nodeReport.entries()) {
    assert.deepEqual(nodeFetchReport[index], reference, 'Node Fetch: ' + reference.name);
    assert.deepEqual(bunNodeReport[index], reference, 'Bun: ' + reference.name);
    assert.deepEqual(bunFetchReport[index], reference, 'Bun Fetch: ' + reference.name);
    assert.deepEqual(workerReport[index], reference, 'workerd: ' + reference.name);
  }
  assert.deepEqual(workerReport.map(({ status }) => status), cases.map(([, , , status]) => status));
  const checked = JSON.parse(workerReport.find(({ name }) => name === 'idempotency').body);
  assert.deepEqual(checked.results, [[303, '/receipt/1'], [303, '/receipt/1'], [409, null], [404, null]]);
  assert.equal(checked.effects, 1);
  assert.equal(checked.authorizations, 4);
  assert.equal(checked.store, 'passed');
  const blank = workerReport.find(({ name }) => name === 'enhanced blank description');
  assert.deepEqual(JSON.parse(blank.body).issues.map(issue => issue.field), [descriptionKey]);
  const aborted = workerReport.find(({ name }) => name === 'cancel pending body');
  assert.match(aborted.body, /BODY_READ_ABORTED/);
  assert.deepEqual(aborted.headers.slice(-2), ['true', 'true']);
  for (const [mode, , code, acquired] of multipartCases) {
    const result = JSON.parse(workerReport.find(({ name }) => name === 'multipart ' + mode).body);
    assert.equal(result.opened, acquired, mode);
    assert.equal(result.disposed, acquired, mode);
    assert.equal(result.released, true, mode);
    assert.equal(result.bytes, mode === 'success' ? '12345678' : null, mode);
    assert.equal(result.canReadAfterResponse, mode === 'success' ? false : null, mode);
    assert.equal(result.location, mode === 'success' ? '/done/attachment' : mode === 'draft' ? '/done/draft' : null, mode);
    assert.equal(result.originalStorageCause, mode === 'storage' ? true : null, mode);
    if (code !== null) assert.ok(result.response.includes(code), mode + ': ' + result.response);
    if (mode === 'cancel' || mode === 'timeout') assert.equal(result.cancelled, true, mode);
  }
  console.log(JSON.stringify({ status: 'passed', domTypes: 'passed', cases: workerReport.map(({ name, status }) => ({ name, status })),
    compatibilityDate, compatibilityFlags, bundleBytes: bundle.outputFiles[0].contents.length }));
} finally { await worker.dispose(); }
