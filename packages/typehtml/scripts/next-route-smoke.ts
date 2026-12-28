import { copyFile, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const archive = resolve(process.env.TYPEHTML_SMOKE_ARCHIVE || join(root, 'artifacts', `0disoft-typehtml-${version}.tgz`));
const mode = process.argv[2] ?? '--development';
if (process.argv.length > 3 || !['--development', '--production', '--sveltekit'].includes(mode)) {
  throw new Error('usage: bun scripts/next-route-smoke.ts [--production|--sveltekit]');
}
const sveltekit = mode === '--sveltekit';
const production = mode !== '--development';
const framework = sveltekit ? 'SvelteKit' : 'Next.js';
const archiveDigest = createHash('sha256').update(await readFile(archive)).digest('hex');
if (process.env.TYPEHTML_SMOKE_SHA256 !== undefined && archiveDigest !== process.env.TYPEHTML_SMOKE_SHA256) {
  throw new Error('framework archive SHA-256 differs from the build artifact');
}
const node = Bun.which('node');
const npmPath = Bun.which(process.platform === 'win32' ? 'npm.cmd' : 'npm');
const installer = process.env.TYPEHTML_FRAMEWORK_INSTALLER ?? (production ? 'bun' : 'npm');
if (installer !== 'bun' && installer !== 'npm') throw new TypeError('TYPEHTML_FRAMEWORK_INSTALLER must be bun or npm');
const useBun = installer === 'bun';
if (!node || !useBun && !npmPath) throw new Error('Node and the selected package manager are required');
const npm = npmPath === null ? [] : process.platform === 'win32' ? [node, join(dirname(npmPath), 'node_modules/npm/bin/npm-cli.js')] : [npmPath];
const parent = await realpath(tmpdir());
const fixture = await mkdtemp(join(parent, 'typehtml-framework-route-'));

async function run(label: string, command: string[], timeoutMs: number): Promise<string> {
  const child = Bun.spawn(command, {
    cwd: fixture, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, CI: '1', NEXT_TELEMETRY_DISABLED: '1', NO_COLOR: '1' },
  });
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    if (process.platform === 'win32') {
      void Bun.spawn(['taskkill', '/PID', String(child.pid), '/T', '/F'], { stdout: 'ignore', stderr: 'ignore' }).exited;
    } else child.kill('SIGKILL');
  }, timeoutMs);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (expired || exitCode !== 0) throw new Error(`${framework} ${label} ${expired ? 'timed out' : 'failed'}\n${(stdout + stderr).slice(-6500)}`);
    return stdout;
  } finally { clearTimeout(timer); }
}

const route = `import { bindSchemaForm, createSchemaFormHandler, createTemporaryUploadStore, defineNativeFormActions, defineNativeFormView, defineWireForm, renderNativeForm } from '@0disoft/typehtml/v1';
const validator = { '~standard': { version: 1, vendor: 'fixture', validate: (value) => ({value}) } };
const fields = { name: { type: 'string', required: true, minLength: 2 } };
export const profileWire = defineWireForm({ id: 'profile.save', path: '/profile', fields });
export const draftWire = defineWireForm({ id: 'profile.draft', path: '/draft', fields });
export const newsletterWire = defineWireForm({ id: 'newsletter.save', path: '/newsletter', fields });
const bind = (wire) => bindSchemaForm(wire, { input: validator, output: validator });
const profile = bind(profileWire);
const draft = bind(draftWire);
const newsletter = bind(newsletterWire);
export const nativeActions = defineNativeFormActions(profile, { additionalActions: [{ form: draft, label: 'Save draft' }] });
export const newsletterActions = defineNativeFormActions(newsletter);
const view = defineNativeFormView(profile, { ...nativeActions.viewOptions, submitLabel: 'Save' });
const newsletterView = defineNativeFormView(newsletter, newsletterActions.viewOptions);
export function fixtureRoute(path, multipart) {
  const shown = path === '/newsletter' ? newsletterView : view;
  const form = path === '/draft' ? draft : path === '/profile' ? profile : path === '/newsletter' ? newsletter : bind(defineWireForm({
    id: 'attachments.save', path, fields, multipart: {}, uploads: { attachment: { required: true } },
  }));
  const submit = createSchemaFormHandler(form, {
    allowedOrigins: [process.env.TYPEHTML_FIXTURE_ORIGIN ?? 'http://127.0.0.1:3000'], authenticate: () => ({id:'fixture'}),
    csrfToken: () => 'local-fixture', authorize: ({ request }) => path !== '/draft' || request.headers.get('x-fixture-draft') === 'yes',
    ...(!multipart ? { errors: { view: shown } } : {}),
    ...(multipart ? { uploadStore: createTemporaryUploadStore({ directory: process.env.TYPEHTML_UPLOAD_DIR }) } : {}),
    execute: async ({input}) => {
      if (multipart && (!input.attachment || input.attachment.size !== 5)) throw new Error('file missing');
      if (multipart && await new Response(input.attachment.stream()).text() !== 'hello') throw new Error('file contents mismatch');
      return { name: input.name };
    }, project: (result) => result,
    success: ({name}) => ({location: (path === '/draft' ? '/draft-saved' : '/done') + '?name=' + encodeURIComponent(name)}),
  });
  return { submit, render: () => new Response(multipart ? renderNativeForm(form, 'local-fixture') : shown.render('local-fixture'),
    { headers: {'Content-Type':'text/html; charset=utf-8'} }) };
}
`;

const runner = `import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { composeNativeFormVerification, defineNativeFormVerification, runFormSubmissionSuite, writeFormSubmissionSuite } from '@0disoft/typehtml/testing';
import { profileWire, draftWire, nativeActions, newsletterWire, newsletterActions } from './fixture-route.js';
const require = createRequire(import.meta.url);
let handle;
const server = createServer((req, res) => { void Promise.resolve().then(() => handle(req, res)).catch(error => { console.error(error); res.statusCode = 500; res.end(); }); });
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const port = server.address().port;
const origin = process.env.TYPEHTML_FIXTURE_ORIGIN = 'http://127.0.0.1:' + port;
process.env.ORIGIN = origin;
const uploadDir = process.env.TYPEHTML_UPLOAD_DIR = resolve('uploads');
await mkdir(uploadDir);
let closeApp;
let result;
try {
  ${sveltekit
    ? "handle = (await import('./build/handler.js')).handler;"
    : `const { default: next } = await import('next');
  const app = next({ dev: ${!production}, turbopack: false, webpack: true, hostname: '127.0.0.1', port });
  closeApp = () => app.close();
  await app.prepare();
  handle = app.getRequestHandler();`}
  const request = (path, options) => fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(90000), ...options });
  const initial = await request('/profile');
  assert.equal(initial.status, 200);
  const markup = await initial.text();
  assert.match(markup, /<form.+method="post"/i);
  assert.ok(markup.includes('<button type="submit">Save</button><button type="submit" formaction="/draft"'));
  const submit = (name) => request('/profile', { method: 'POST', headers: { origin, accept: 'text/html' },
    body: new URLSearchParams({ _bc_csrf: 'local-fixture', name }) });
  const rejected = await submit('A');
  assert.equal(rejected.status, 422);
  assert.match(await rejected.text(), /name="name"[^>]*value="A"/);
  const saved = await submit('Ada');
  assert.equal(saved.status, 303);
  assert.equal(new URL(saved.headers.get('location'), origin).pathname, '/done');
  const saveDraft = (headers = {}, token = 'local-fixture') => request('/draft', { method: 'POST', headers: { origin, ...headers },
    body: new URLSearchParams({ _bc_csrf: token, name: 'Ada' }) });
  const denied = await saveDraft();
  assert.equal(denied.status, 404);
  assert.match(await denied.text(), /NOT_FOUND/);
  assert.equal((await saveDraft({ 'x-fixture-draft': 'yes' }, 'wrong-token')).status, 403);
  const savedDraft = await saveDraft({ 'x-fixture-draft': 'yes' });
  assert.equal(savedDraft.status, 303);
  assert.equal(new URL(savedDraft.headers.get('location'), origin).pathname, '/draft-saved');
  const upload = (name) => {
    const body = new FormData();
    body.set('_bc_csrf', 'local-fixture'); body.set('name', name);
    body.set('attachment', new Blob(['hello'], {type:'text/plain'}), 'fixture.txt');
    return request('/attachments', { method: 'POST', headers: { origin, accept: 'text/html' }, body });
  };
  const invalidUpload = await upload('A');
  assert.equal(invalidUpload.status, 422);
  await invalidUpload.text();
  assert.deepEqual(await readdir(uploadDir), []);
  const uploaded = await upload('Ada');
  assert.equal(uploaded.status, 303);
  assert.deepEqual(await readdir(uploadDir), []);
  const profilePlan = defineNativeFormVerification(profileWire, nativeActions, {
    contracts: {
      [profileWire.id]: { source: 'profile.json', baseline: 'profile.json', outDir: 'generated-profile' },
      [draftWire.id]: { source: 'draft.json', baseline: 'draft.json', outDir: 'generated-draft' },
    },
    scenarios: [
      { id: 'save', actionId: profileWire.id, initial: { id: 'save-initial', path: '/profile' },
        invalid: { id: 'save-invalid', entries: [['name', 'A']] }, corrected: { entries: [['name', 'Ada']], location: '/done?name=Ada' } },
      { id: 'draft', actionId: draftWire.id, initial: { id: 'draft-initial', path: '/profile' },
        invalid: { id: 'draft-invalid', entries: [['name', 'A']] }, corrected: { entries: [['name', 'Ada']], location: '/draft-saved?name=Ada' } },
    ],
  });
  const newsletterPlan = defineNativeFormVerification(newsletterWire, newsletterActions, {
    contracts: { [newsletterWire.id]: { source: 'newsletter.json', baseline: 'newsletter.json', outDir: 'generated-newsletter' } },
    scenarios: [{ id: 'newsletter', actionId: newsletterWire.id, initial: { id: 'newsletter-initial', path: '/newsletter' },
      invalid: { id: 'newsletter-invalid', entries: [['name', 'A']] }, corrected: { entries: [['name', 'Ada']], location: '/done?name=Ada' } }],
  });
  const plan = composeNativeFormVerification({ profile: profilePlan, newsletter: newsletterPlan });
  await Promise.all([writeFile('profile.json', JSON.stringify(profileWire.definition)), writeFile('draft.json', JSON.stringify(draftWire.definition)),
    writeFile('newsletter.json', JSON.stringify(newsletterWire.definition))]);
  const cli = resolve('node_modules/@0disoft/typehtml/dist/cli.js');
  const callCli = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' }));
  const config = plan.config({ doctorConfig: 'capture/doctor.config.json', submissionReport: 'capture/submission-fixture.json' });
  for (const { source, outDir } of config.generation) callCli('generate', '--contract', source, '--out-dir', outDir);
  const suite = await runFormSubmissionSuite({
    origin, scenarios: plan.scenarios, redactFields: ['name'],
    handler(request) {
      if (new URL(request.url).pathname === '/draft') request.headers.set('x-fixture-draft', 'yes');
      return fetch(request, { redirect: 'manual' });
    },
  });
  assert.equal(suite.report.status, 'passed', JSON.stringify(suite.report));
  await writeFormSubmissionSuite(suite, { root: process.cwd(), directory: resolve('capture'), inputs: plan.inputs, portable: true });
  await writeFile('verify.json', JSON.stringify(config));
  const verified = callCli('verify', '--config', 'verify.json');
  assert.equal(verified.status, 'passed');
  assert.deepEqual(verified.steps.filter(({kind}) => kind === 'generation').map(({id}) => id), ['profile-action-1', 'profile-action-2', 'newsletter-action-1']);
  assert.equal(verified.links.length, 10);
  assert.ok(verified.links.every(({ status }) => status === 'verified'));
  assert.deepEqual(verified.steps.find(({kind}) => kind === 'submission-suite').result.scenarios.map(({id}) => id), ['save', 'draft', 'newsletter']);
  result = { framework: '${framework}', version: require('${sveltekit ? '@sveltejs/kit' : 'next'}/package.json').version,
    mode: '${production ? 'production' : 'development'}', typehtml: require('@0disoft/typehtml/package.json').version,
    initial: 200, invalid: 422, valid: 303, draftDenied: 404, draftCsrfRejected: 403, draftSaved: 303, multipartInvalid: 422, multipart: 303, uploadCleanup: true,
    verifiedActions: verified.steps.find(({kind}) => kind === 'submission-suite').result.scenarios.map(({id}) => id), verifiedContractLinks: verified.links.length };
} finally {
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  await closeApp?.();
}
await new Promise((resolve) => process.stdout.write('TYPEHTML_ROUTE_OK ' + JSON.stringify(result) + '\\n', resolve));
// The fixture owns this process. Next dev can retain background timers after close().
process.exit(0);
`;

try {
  await writeFile(join(fixture, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const localArchive = `./${basename(archive)}`;
  await copyFile(archive, join(fixture, localArchive));
  const dependencies = sveltekit ? ['@sveltejs/kit@3', '@sveltejs/adapter-node@6', '@sveltejs/vite-plugin-svelte@7', 'svelte@5', 'vite@8']
    : ['next@16', 'react@19', 'react-dom@19'];
  console.log(`Installing ${framework} fixture with ${useBun ? 'Bun' : 'npm'} (${archiveDigest})`);
  const install = useBun ? [process.execPath, 'add', localArchive, ...dependencies, '--ignore-scripts']
    : [...npm, 'install', localArchive, ...dependencies, '--ignore-scripts', '--no-audit', '--no-fund'];
  await run('dependency installation', install, 420_000);
  if (sveltekit) {
    await mkdir(join(fixture, 'src'), { recursive: true });
    await writeFile(join(fixture, 'src', 'app.html'), '<!doctype html><html lang="en"><head>%sveltekit.head%</head><body>%sveltekit.body%</body></html>');
    await writeFile(join(fixture, 'vite.config.js'), `import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
export default { plugins: [sveltekit({ adapter: adapter() })] };
`);
  } else {
    await writeFile(join(fixture, 'next.config.mjs'), 'export default { experimental: { cpus: 2 } };\n');
  }
  for (const path of ['profile', 'attachments', 'draft', 'newsletter']) {
    const directory = sveltekit ? join(fixture, 'src/routes', path) : join(fixture, 'app', path);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, sveltekit ? '+server.js' : 'route.js'), sveltekit
      ? `import { toSvelteKit } from '@0disoft/typehtml/adapters/web';
import { fixtureRoute } from '../../../fixture-route.js';
const route = fixtureRoute('/${path}', ${path === 'attachments'});
export const GET = toSvelteKit(route.render);
export const POST = toSvelteKit(route.submit);
`
      : `import { fixtureRoute } from '../../fixture-route.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const route = fixtureRoute('/${path}', ${path === 'attachments'});
export const GET = route.render;
export const POST = route.submit;
`);
  }
  await writeFile(join(fixture, 'fixture-route.js'), route);
  await writeFile(join(fixture, 'runner.mjs'), runner);
  if (production) {
    const build = sveltekit ? ['node_modules/vite/bin/vite.js', 'build'] : ['node_modules/next/dist/bin/next', 'build', '--webpack'];
    console.log(`Building ${framework} production fixture`);
    await run('production build', [node, ...build], 240_000);
  }
  const output = await run('Route Handler probe', [node, 'runner.mjs'], 210_000);
  const result = output.split(/\r?\n/).find((line) => line.startsWith('TYPEHTML_ROUTE_OK '));
  if (result === undefined) throw new Error(`${framework} verification did not report a result`);
  console.log(result);
} finally {
  if (dirname(fixture) !== parent || await realpath(fixture) !== fixture) throw new Error('unexpected fixture cleanup path');
  await rm(fixture, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
