import { createHash } from 'node:crypto';
import { greetingHead, greetingStyle } from './render/document-style.ts';
import { mkdir, mkdtemp, open, readdir, rename, rm, rmdir, writeFile, lstat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { isStarterProfile, profileNames, requireFeature, type StarterProfile } from './init-profiles.ts';
import { VERSION } from './version.ts';
import { bindSchemaForm } from './form/schema-form.ts';
import { defineNativeFormActions } from './form/native-actions.ts';
import { defineNativeFormView } from './form/native-view.ts';
import { createFormState } from './form/state.ts';
import { defineWireForm, WIRE_FORM_FORMAT } from './form/wire-manifest.ts';
import { starterVerificationPlan, starterCanonicalVerifyScript, starterVerifyScript } from './init-verify.ts';
import { starterBrowserFiles, starterBrowserReadme } from './init-browser.ts';
import { bindContractAction, defineContractFormView } from './form/bind-contract.ts';
import { defineFormContract, FORM_CONTRACT_FORMAT } from './form/contract.ts';
import { contractProjectionFile } from './form/contract-projection.ts';

export type PackageManager = 'bun' | 'npm';
export type StarterRuntime = 'bun' | 'node';
export type InitOptions = Readonly<{
  directory: string; packageManager?: PackageManager; packageSource?: string; runtime?: StarterRuntime; profile?: StarterProfile; withVerify?: boolean;
  withScenarios?: boolean;
  withBrowser?: boolean;
  withVerificationPlan?: boolean;
}>;
export type InitResult = Readonly<{
  format: 'typehtml-init/1';
  status: 'created';
  directory: string;
  files: readonly string[];
  runtime: 'Bun >=1.4.0' | 'Node.js >=22.0.0';
  packageManager: PackageManager;
  nextCommands: readonly (readonly string[])[];
}>;

const VENDORED_PACKAGE = 'vendor/typehtml.tgz';
const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;

/** Create a standalone local example without installing dependencies or starting a server. */
export async function initProject(options: InitOptions): Promise<InitResult> {
  const directory = resolve(options.directory);
  const parent = dirname(directory);
  if (directory === parent) throw new Error('the filesystem root cannot be a starter directory');
  const packageManager = options.packageManager ?? 'bun';
  if (packageManager !== 'bun' && packageManager !== 'npm') throw new Error('package manager must be bun or npm');
  const runtime = options.runtime ?? 'bun';
  if (runtime !== 'bun' && runtime !== 'node') throw new Error('runtime must be bun or node');
  const profile = options.profile === undefined ? 'plain' : options.profile;
  if (!isStarterProfile(profile)) throw new Error('profile must be ' + profileNames.join(' or '));
  if (options.withVerify !== undefined && typeof options.withVerify !== 'boolean') throw new TypeError('withVerify must be a boolean');
  if (options.withScenarios !== undefined && typeof options.withScenarios !== 'boolean') throw new TypeError('withScenarios must be a boolean');
  if (options.withBrowser !== undefined && typeof options.withBrowser !== 'boolean') throw new TypeError('withBrowser must be a boolean');
  const withBrowser = options.withBrowser === true;
  const canonical = options.profile === 'contract';
  if (withBrowser) requireFeature(profile, 'browser');
  const withScenarios = withBrowser && !canonical || options.withScenarios === true;
  const shared = options.withVerificationPlan ?? false;
  if (typeof shared !== 'boolean') throw new TypeError('withVerificationPlan must be a boolean');
  if (shared) requireFeature(profile, 'verification-plan');
  const withVerify = shared || withScenarios || options.withVerify === true;
  if (withScenarios) requireFeature(profile, 'scenarios');
  if (withVerify) requireFeature(profile, 'verify');
  let existed = false;
  try {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('starter target must be a real directory');
    if ((await readdir(directory)).length !== 0) throw new Error('starter target is not empty; no files were changed');
    existed = true;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const archive = options.packageSource === undefined ? undefined : await readPackageSource(options.packageSource);
  const files: Readonly<Record<string, string | Uint8Array>> = {
    ...profile === 'v3' ? (await import('./v3/starter.ts')).starter(runtime, packageManager, archive !== undefined, withVerify)
      : profile === 'v2' ? (await import('./v2/starter.ts')).starter(runtime,archive!==undefined,withVerify) : starterFiles(directory, packageManager, runtime, archive !== undefined, options.profile === 'rich' || canonical, withVerify, withScenarios, withBrowser, canonical, shared),
    ...(archive === undefined ? {} : { [VENDORED_PACKAGE]: archive }),
  };
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(resolve(parent, '.typehtml-init-'));
  let removedEmptyTarget = false;
  try {
    for (const [name, contents] of Object.entries(files)) {
      const file = resolve(stage, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, contents, { flag: 'wx' });
    }
    if (existed) {
      // rmdir refuses a target populated while the starter was being prepared.
      if ((await lstat(directory)).isSymbolicLink()) throw new Error('starter target changed while preparing files');
      await rmdir(directory);
      removedEmptyTarget = true;
    }
    try {
      await rename(stage, directory);
    } catch (error) {
      if (removedEmptyTarget) await mkdir(directory).catch(() => undefined);
      throw error;
    }
  } finally {
    // stage was created exclusively above; the user target is never recursively removed.
    await rm(stage, { recursive: true, force: true });
  }
  return {
    format: 'typehtml-init/1', status: 'created', directory, files: Object.keys(files),
    runtime: runtime === 'bun' ? 'Bun >=1.4.0' : 'Node.js >=22.0.0', packageManager,
    nextCommands: [[packageManager, 'install'], [packageManager, 'run', 'generate'], [packageManager, 'run', canonical && withVerify ? 'verify:fast' : 'check'],
      ...(withVerify && !canonical ? [[packageManager, 'run', 'verify']] : []),
      ...(withBrowser ? [[packageManager, 'run', 'install:browser'], [packageManager, 'run', 'verify:browser']] : []), [packageManager, 'run', 'dev']],
  };
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** Copy bytes only: npm/Bun validates the package manifest when the user installs it. */
async function readPackageSource(source: string): Promise<Uint8Array> {
  if (typeof source !== 'string' || source.trim() === '' || /[\u0000-\u001f]/u.test(source) || !/\.tgz$/iu.test(source)) {
    throw new TypeError('package source must be a local .tgz file path');
  }
  const file = await open(resolve(source), 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new TypeError('package source must be a regular file');
    if (info.size < 2 || info.size > MAX_PACKAGE_BYTES) throw new RangeError('package source must contain 2 bytes through 64 MiB');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) throw new Error('package source changed while it was being read');
      offset += bytesRead;
    }
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new TypeError('package source must be a gzip-compressed .tgz file');
    const { bytesRead } = await file.read(Buffer.alloc(1), 0, 1, bytes.length);
    if (bytesRead !== 0) throw new Error('package source changed while it was being read');
    return bytes;
  } finally {
    await file.close();
  }
}

function starterFiles(directory: string, packageManager: PackageManager, runtime: StarterRuntime, vendored: boolean, rich: boolean,
  withVerify: boolean, withScenarios: boolean, withBrowser: boolean, canonical: boolean, shared: boolean,
): Readonly<Record<string, string>> {
  const name = basename(directory).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '') || 'typehtml-app';
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const generate = 'typehtml generate --form form.json --out-dir generated --root .';
  const generatePreview = 'typehtml generate --form preview.form.json --out-dir generated-preview --root .';
  const run = `${packageManager} run`;
  const buildClient = withBrowser ? `${run} build:client && ` : '';
  const scripts = {
    dev: runtime === 'bun' ? `bun run generate && ${buildClient}bun server.ts` : `${run} build && node build/server.js`,
    start: runtime === 'bun' ? `bun run generate && ${buildClient}bun server.ts` : `${run} build && node build/server.js`,
    ...(runtime === 'node' ? { build: `${run} generate && ${buildClient}tsc` } : {}),
    generate: rich && !canonical ? `${generate} && ${generatePreview}` : generate,
    'generate:check': rich && !canonical ? `${generate} --check && ${generatePreview} --check` : `${generate} --check`,
    typecheck: 'tsc --noEmit',
    doctor: 'typehtml doctor --config doctor.config.json',
    check: `${run} generate:check && ${run} typecheck && ${run} doctor`,
    ...(withVerify && canonical ? {
      'verify:fast': `${shared ? '' : run + ' generate:check && '}${runtime === 'bun' ? 'tsc --noEmit && bun verify-fast.ts' : 'tsc && node build/verify-fast.js'}`,
    } : {}),
    ...(withVerify && !canonical ? { verify: runtime === 'bun' ? 'bun verify.ts' : 'tsc && node build/verify.js' } : {}),
    ...(withBrowser ? {
      'build:client': 'esbuild client.ts --bundle --platform=browser --format=esm --outfile=public/client.js',
      'install:browser': canonical ? 'playwright install chromium firefox webkit' : 'playwright install chromium',
      'verify:browser': `${run} generate && ${buildClient}${runtime === 'bun' ? 'bun verify-browser.ts' : 'tsc && node build/verify-browser.js'}`,
    } : {}),
  };
  const server = runtime === 'bun' ? BUN_SERVER_TS : NODE_SERVER_TS;
  const clientPath = runtime === 'bun' ? './public/client.js' : '../public/client.js';
  const contractSnapshot = canonical ? starterContractSnapshot() : undefined;
  const files = {
    'package.json': json({ name, version: '0.0.0', private: true, type: 'module',
      engines: runtime === 'bun' ? { bun: '>=1.4.0' } : { node: '>=22.0.0' }, scripts,
      dependencies: { '@0disoft/typehtml': vendored ? `file:./${VENDORED_PACKAGE}` : `^${VERSION}` },
      devDependencies: { typescript: '^7', ...(runtime === 'bun' ? { '@types/bun': '^1' } : { '@types/node': '^22' }),
        ...(withBrowser ? { esbuild: '0.28.2', playwright: '1.65.2' } : {}) },
    }),
    'tsconfig.json': json({ compilerOptions: {
      target: 'ES2022', module: runtime === 'bun' ? 'ESNext' : 'NodeNext',
      moduleResolution: runtime === 'bun' ? 'bundler' : 'NodeNext',
      lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: [runtime === 'bun' ? 'bun' : 'node'], strict: true, skipLibCheck: true,
      ...(runtime === 'bun' ? { noEmit: true, allowImportingTsExtensions: true } : { outDir: 'build', rootDir: '.', rewriteRelativeImportExtensions: true }),
    }, include: ['server.ts', 'app.ts', 'generated/**/*.ts', ...(rich && !canonical ? ['generated-preview/**/*.ts'] : []), ...(withVerify ? [canonical ? 'verify-fast.ts' : 'verify.ts'] : []),
      ...(withBrowser ? ['client.ts', 'verify-browser.ts'] : [])] }),
    'form.json': json(canonical ? STARTER_CONTRACT.definition : rich ? RICH_MANIFEST : { format: 'typehtml-form/1', id: 'greeting.create', path: '/greet', input: {
      type: 'object', additionalProperties: false, required: ['name', 'quantity'], properties: {
        name: { type: 'string', minLength: 1, maxLength: 80 }, quantity: { type: 'integer', minimum: 1, maximum: 20 },
      },
    }, output: { type: 'object', additionalProperties: false, required: ['message'], properties: { message: { type: 'string', minLength: 1, maxLength: 200 } } } }),
    ...(rich && !canonical ? { 'preview.form.json': json(RICH_PREVIEW) } : {}),
    ...(shared ? { 'verification.ts': starterVerificationPlan } : {}),
    ...(canonical && (withBrowser || shared) ? { 'baselines/form.json': json(STARTER_CONTRACT.definition) } : {}),
    ...(withVerify && canonical ? { 'verify-fast.ts': starterCanonicalVerifyScript(runtime, shared) } : {}),
    ...(withVerify && !canonical ? {
      'baselines/form.json': json(RICH_MANIFEST),
      'baselines/preview.form.json': json(RICH_PREVIEW),
      'verify.ts': starterVerifyScript(runtime, withScenarios),
    } : {}),
    'doctor.config.json': json({ format: 'boundary-doctor/0.5-draft', root: '.', inputs: canonical ? Object.keys(STARTER_CONTRACT.actions).map(actionId => ({ kind: 'form-projection', path: 'generated/' + contractProjectionFile(actionId) })) : [
      { kind: 'form-projection', path: 'generated/form-check.generated.json' },
      ...(rich ? [{ kind: 'form-projection', path: 'generated-preview/form-check.generated.json' }] : []),
    ], documents: [{
      path: 'index.html', documentUrl: 'http://127.0.0.1:3000/', sourceKind: 'template-snapshot', executionAssumption: 'native-no-script-by-example',
      bindings: [contractSnapshot !== undefined ? contractSnapshot.binding : withScenarios ? defineNativeFormActions(RICH_MANIFEST, {
        additionalActions: [{ form: RICH_PREVIEW, label: 'Preview greeting', formNoValidate: true }],
      }).binding : {
        formId: rich ? RICH_MANIFEST.id : 'greeting', actionId: 'greeting.create', required: true, submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning',
        ...(rich ? { additionalActionIds: [RICH_PREVIEW.id] } : {}),
      }],
    }] }),
    'index.html': contractSnapshot?.html ?? (rich ? richSnapshot(withScenarios) : INDEX_HTML),
    'app.ts': starterApp(rich, withScenarios, withBrowser, canonical),
    'server.ts': withBrowser ? server.replace('const server = ',
      `const client = await readFile(new URL('${clientPath}', import.meta.url), 'utf8');\nconst server = `)
      .replace('createApp(template)', 'createApp(template, client)') : server,
    ...(withBrowser ? starterBrowserFiles(runtime, canonical, shared) : {}),
    '.gitignore': 'node_modules/\nbuild/\n.env\n.env.*\n.DS_Store\n' + (withVerify ? '.typehtml-verify-*/\n' : '') +
      (withBrowser ? '.typehtml-browser-*/\npublic/client.js\n' : ''),
    'README.md': `# ${name}\n\nA native HTML form using TypeHTML. ${runtime === 'bun' ? 'Bun 1.4+' : 'Node.js 22+'} runs the server; ${packageManager} installs dependencies and runs the scripts.\n\n\`\`\`sh\n${packageManager} install\n${packageManager} run generate\n${packageManager} run ${canonical && withVerify ? 'verify:fast' : 'check'}\n${packageManager} run dev\n\`\`\`\n\nOpen http://127.0.0.1:3000/. Set PORT and ALLOWED_ORIGIN together when changing the local address.\n\n${canonical ? 'Edit form.json to change either action, the shared fields, or the line collection. The native form and Doctor projections use the same declaration. Keep index.html in sync with the rendered form. Use synthetic opaque keys for the line rows in verification.' : rich ? 'Edit form.json and preview.form.json together for shared wire fields. Edit app.ts for Standard Schema validation. Run generate after wire changes and keep the index.html snapshot up to date for Doctor. Click Preview greeting with a whitespace-only name to see the same page with an HTML 422 error and both submit buttons. Follow the error link, correct the name, and submit again. Doctor checks the declared wire format and snapshot structure.' : 'Edit form.json as the single source of input/output constraints. Run generate after schema changes. The check command verifies generated artifacts, TypeScript, and the HTML contract. Doctor compares index.html with the generated form projection; it does not test authentication or database behavior.'}\n\n${runtime === 'node' ? 'The build command compiles TypeScript to ESM JavaScript in build/. The Node server runs this JavaScript and does not require native TypeScript stripping.\n\n' : ''}The local example uses anonymous in-memory sessions and synchronizer CSRF tokens. It has no user accounts, persistent storage, transaction coordinator, or idempotency protection. Connect real application ports before handling durable writes. The server binds to 127.0.0.1.\n` + (withVerify ? canonical ? canonicalVerifyReadme(run) + (shared ? '\nEdit `verification.ts` to change the comparison profile and action scenarios. Review changes before updating `baselines/form.json`. Both verification scripts use the same plan when browser checks are enabled.\n' : '') : `\n## Verify ${withScenarios ? 'both form actions' : 'the preview form'}\n\nRun \`${run} verify\` after generation to exercise ${withScenarios ? 'final submission and preview' : 'the preview form'} in-process and run TypeHTML's verification gate. Commit the accepted wire contracts in \`baselines/\`. Update them deliberately after reviewing a change. Verification checks the generated files and baselines and cleans up its temporary redacted evidence.\n` : ''),
  };
  return withBrowser ? { ...files, 'README.md': files['README.md'] + starterBrowserReadme(run, canonical) } : files;
}

function canonicalVerifyReadme(run: string): string {
  return `

## Run the in-process checks

After generating files, run \`${run} verify:fast\`. It checks generation, runs
both native actions through the local handler, and runs Doctor on the initial
and 422 HTML. It uses synthetic data and needs no browser or listening server.
`;
}

const INDEX_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">${greetingHead}<title>TypeHTML starter</title></head>
<body><main><h1>Send a greeting</h1>
<p>Enter a name and choose how many greetings to send.</p>
{{summary}}
<form id="greeting" method="post" action="/greet" enctype="application/x-www-form-urlencoded" accept-charset="UTF-8">
<input type="hidden" name="_bc_csrf" value="{{csrf}}">
<p><label for="name">Name</label><input id="name" name="name" required maxlength="80" value="{{name}}" aria-describedby="name-error"></p>
<p id="name-error">{{name-error}}</p>
<p><label for="quantity">Quantity</label><input id="quantity" name="quantity" type="text" inputmode="numeric" pattern="([1-9]|1[0-9]|20)" maxlength="2" required value="{{quantity}}" aria-describedby="quantity-hint quantity-error"></p>
<p id="quantity-hint">Enter an integer from 1 to 20.</p><p id="quantity-error">{{quantity-error}}</p>
<button type="submit">Send greeting</button>
</form></main></body></html>
`;

const RICH_MANIFEST = { format: WIRE_FORM_FORMAT, id: 'greeting.create', path: '/greet', fields: {
  'contact.name': { type: 'string', required: true, minLength: 1, maxLength: 80 },
  quantity: { type: 'integer', required: true, minimum: 1, maximum: 20 },
} } as const;
const RICH_PREVIEW = { ...RICH_MANIFEST, id: 'greeting.preview', path: '/preview' } as const;
const RICH_LABELS = { 'contact.name': { label: 'Name' }, quantity: { label: 'Quantity' } };
const RICH_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">${greetingHead}<title>TypeHTML starter</title></head>
<body><main><h1>Send a greeting</h1>
<!-- typehtml:form -->
</main></body></html>
`;

function richSnapshot(withScenarios: boolean): string {
  const identity = { '~standard': { version: 1 as const, vendor: 'typehtml-starter', validate: (value: unknown) => ({ value }) } };
  const form = bindSchemaForm(defineWireForm(RICH_MANIFEST), { input: identity, output: identity });
  const preview = bindSchemaForm(defineWireForm(RICH_PREVIEW), { input: identity, output: identity });
  const view = defineNativeFormView(form, {
    fields: RICH_LABELS, submitLabel: 'Send greeting',
    ...(withScenarios ? defineNativeFormActions(form, {
      additionalActions: [{ form: preview, label: 'Preview greeting', formNoValidate: true }],
    }).viewOptions : { additionalActions: [{ form: preview, label: 'Preview greeting' }] }),
    document: (markup) => RICH_HTML.replace('<!-- typehtml:form -->', () => '<!-- typehtml:form -->' + markup + '<!-- /typehtml:form -->'),
  });
  return view.render('snapshot-token', { state: createFormState({ quantity: '2' }, []) });
}

const RICH_VALIDATORS = `
type Greeting = { contact: { name: string }; quantity: number };
type Receipt = { message: string };
const input: StandardSchemaV1<unknown, Greeting> = { '~standard': {
  version: 1, vendor: 'starter', validate(value) {
    const candidate = value as Partial<Greeting> | null;
    if (typeof candidate?.contact?.name !== 'string' || typeof candidate.quantity !== 'number') return { issues: [{ message: 'Enter a name and quantity' }] };
    const name = candidate.contact.name.trim();
    if (!name) return { issues: [{ message: 'Enter a name', path: ['contact', 'name'] }] };
    return { value: { contact: { name }, quantity: candidate.quantity } };
  },
} };
const output: StandardSchemaV1<Receipt> = { '~standard': {
  version: 1, vendor: 'starter', validate(value) {
    const message = (value as Partial<Receipt> | null)?.message;
    return typeof message === 'string' && message.length <= 200 ? { value: { message } } : { issues: [{ message: 'Invalid receipt' }] };
  },
} };
`;
const RICH_SETUP = `import { bindTypedSchemaForm, createSchemaFormHandler, createFormState, defineNativeFormView, type DefinedSchemaForm, type FormFields, type StandardSchemaV1 } from '@0disoft/typehtml/v1';
import { wireForm } from './generated/form-definition.ts';
import { wireForm as wirePreview } from './generated-preview/form-definition.ts';
${RICH_VALIDATORS}const form = bindTypedSchemaForm(wireForm, { input, output });
const preview = bindTypedSchemaForm(wirePreview, { input, output });
`;

const STARTER_CONTRACT = defineFormContract({ format: FORM_CONTRACT_FORMAT, formId: 'greeting', primaryActionId: RICH_MANIFEST.id,
  fields: RICH_MANIFEST.fields, limits: { maxEntries: 32 }, actions: {
    [RICH_MANIFEST.id]: { path: RICH_MANIFEST.path, label: 'Send greeting', output: 'opaque' },
    [RICH_PREVIEW.id]: { path: RICH_MANIFEST.path, label: 'Preview greeting', formNoValidate: true, output: 'opaque' },
  },
  collections: { lines: { rowKey: 'key', minItems: 1, maxItems: 4, fields: {
    key: { type: 'string', required: true, minLength: 1, maxLength: 32 }, quantity: { type: 'integer', required: true, minimum: 1, maximum: 20 },
  } } },
});
const CONTRACT_LABELS = { ...RICH_LABELS, 'lines[0].quantity': { label: 'First line quantity' }, 'lines[1].quantity': { label: 'Second line quantity' } };
const STARTER_ROWS = { lines: [{ key: 'sample-line', value: { quantity: '2' } }, { key: 'other-line', value: { quantity: '3' } }] };

function starterContractSnapshot() {
  const identity = { '~standard': { version: 1 as const, vendor: 'starter-snapshot', validate: (value: unknown) => ({ value }) } };
  const form = bindContractAction(STARTER_CONTRACT, 'greeting.create', { input: identity, output: identity });
  const { view, binding } = defineContractFormView(STARTER_CONTRACT, form, { fields: CONTRACT_LABELS, collectionRows: () => STARTER_ROWS,
    document: (markup) => RICH_HTML.replace('<!-- typehtml:form -->', () => '<!-- typehtml:form -->' + markup + '<!-- /typehtml:form -->'),
  });
  return { binding, html: view.render('fixture-csrf', { state: createFormState({ quantity: '2' }, []) }) };
}

const CONTRACT_SETUP = `import { bindContractAction, createContractFormRouter, createFormState, defineContractFormView, type ContractRouteActionOptions, type StandardSchemaV1 } from '@0disoft/typehtml/v1';
import { formContract } from './generated/form-definition.ts';
${RICH_VALIDATORS}const form = bindContractAction(formContract, 'greeting.create', { input, output });
const preview = bindContractAction(formContract, 'greeting.preview', { input, output });
export const nativeActions = defineContractFormView(formContract, form);
`;

const richRender = (withScenarios: boolean, withBrowser: boolean, canonical: boolean) => `${canonical ? 'const { view } = defineContractFormView(formContract, form, {' : 'const view = defineNativeFormView(form, {'}
  fields: ${JSON.stringify(canonical ? CONTRACT_LABELS : RICH_LABELS)},
  ${canonical ? `collectionRows: ({ mode }) => mode === 'initial' ? ${JSON.stringify(STARTER_ROWS)} : {},` : `submitLabel: 'Send greeting',
  ${withScenarios ? '...nativeActions.viewOptions,' : "additionalActions: [{ form: preview, label: 'Preview greeting' }],"}
  `.trimEnd()}
  summaryAutofocus: true,
  document: (markup) => template.replace(/<!-- typehtml:form -->[\\s\\S]*?<!-- \\/typehtml:form -->/, () => ${withBrowser
    ? "'<div data-submission-scope>' + markup + '</div><script type=\"module\" src=\"/client.js\"></script>'" : 'markup'}),
});
function render(csrfToken: string): string {
  return view.render(csrfToken, { state: createFormState({ quantity: '2' }, []) });
}
`;

const PLAIN_RENDER = `function render(csrfToken: string, raw: Readonly<Record<string, string>> = {}, issues: readonly { field: string | null; message: string }[] = []): string {
  const values: Record<string, string> = {
    csrf: escape(csrfToken), name: escape(raw.name ?? ''), quantity: escape(raw.quantity ?? '2'),
    summary: issues.length === 0 ? '' : '<section role="alert"><h2>Please check your input</h2><ul>' + issues.map((issue) => '<li>' + escape(issue.message) + '</li>').join('') + '</ul></section>',
    'name-error': issues.filter((issue) => issue.field === 'name').map((issue) => escape(issue.message)).join(', '),
    'quantity-error': issues.filter((issue) => issue.field === 'quantity').map((issue) => escape(issue.message)).join(', '),
  };
  return template.replace(/\\{\\{([a-z-]+)\\}\\}/g, (_match, key: string) => values[key] ?? '');
}
`;

const PLAIN_SETUP = `import { createFormHandler } from '@0disoft/typehtml/v1';
import { form } from './generated/form-definition.ts';
`;

function starterApp(rich: boolean, withScenarios: boolean, withBrowser: boolean, canonical: boolean): string {
  const name = rich ? 'input.contact.name' : 'input.name';
  const invalid = rich ? '  errors: { view },' : '  invalid: ({ rawValues, issues, csrfToken }) => render(csrfToken, rawValues, issues),';
  const handler = canonical ? `const routeOptions = (isPreview: boolean): ContractRouteActionOptions<Greeting, Receipt, Session, Receipt & { internal: string }> => ({` : rich
    ? 'const forAction = (target: DefinedSchemaForm<FormFields, typeof input, typeof output>, isPreview: boolean) => createSchemaFormHandler(target, {'
    : 'const submit = createFormHandler(form, {';
  const setup = canonical ? CONTRACT_SETUP : rich && withScenarios ? RICH_SETUP.replace('defineNativeFormView,', 'defineNativeFormView, defineNativeFormActions,') + `export const nativeActions = defineNativeFormActions(form, {
  additionalActions: [{ form: preview, label: 'Preview greeting', formNoValidate: true }],
});
` : rich ? RICH_SETUP : PLAIN_SETUP;
  return `${setup}

export const port = Number(process.env.PORT ?? 3000);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
export const origin = process.env.ALLOWED_ORIGIN ?? 'http://127.0.0.1:' + port;

export function createApp(template: string${withBrowser ? ', clientSource?: string, appOrigin = origin' : ''}): (request: Request) => Promise<Response> {
type Session = { id: string; csrfToken: string; expiresAt: number };
const sessions = new Map<string, Session>();

function escape(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
function sessionFor(request: Request): Session | null {
  const id = request.headers.get('cookie')?.match(/(?:^|;\\s*)typehtml_session=([^;]+)/)?.[1];
  if (id === undefined) return null;
  const session = sessions.get(id);
  if (session === undefined || session.expiresAt <= Date.now()) { sessions.delete(id); return null; }
  return session;
}
const starterHead = ${JSON.stringify(greetingHead)};
function html(body: string, status = 200): Response {
  if (body.startsWith('<h1>')) {
    body = '<!doctype html><html lang="en"><meta charset="utf-8">' + starterHead +
      '<title>TypeHTML starter</title><main>' + body + '<a href="/">Start again</a></main></html>';
  }
  return new Response(body, { status, headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; style-src 'sha256-${createHash('sha256').update(greetingStyle).digest('base64')}'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'${withBrowser ? "; script-src 'self'; connect-src 'self'" : ''}",
  } });
}
${rich ? richRender(withScenarios, withBrowser, canonical) : PLAIN_RENDER}

${handler}
${canonical ? '' : `  allowedOrigins: [${withBrowser ? 'appOrigin' : 'origin'}],
  authenticate: (request) => sessionFor(request),
  csrfToken: ({ principal }) => principal.csrfToken,`}
  authorize: () => true, // This local example is an anonymous public form, not user authentication.
  execute: ({ input }) => ({ message: 'Hello ' + ${name} + '! Quantity: ' + input.quantity, internal: 'not public' }),
  project: (result) => ({ message: result.message }),
  success: (output) => ({ location: '/thanks?message=' + encodeURIComponent(output.message)${rich ? " + (isPreview ? '&preview=1' : '')" : ''} }),
${invalid}${withBrowser ? `\n  structuredSubmission: { fields: ['contact.name', 'quantity'${canonical ? ", 'lines[].quantity'" : ''}], values: ['contact.name', 'quantity'${canonical ? ", 'lines[].quantity'" : ''}] },` : ''}
});${canonical ? `
const submit = createContractFormRouter(formContract, {
  allowedOrigins: [${withBrowser ? 'appOrigin' : 'origin'}], authenticate: sessionFor, csrfToken: ({ principal }) => principal.csrfToken,
}, action => ({
  'greeting.create': action(form, routeOptions(false)), 'greeting.preview': action(preview, routeOptions(true)),
}));` : rich ? '\nconst submit = forAction(form, false);\nconst submitPreview = forAction(preview, true);' : ''}

return async (request: Request): Promise<Response> => {
  const url = new URL(request.url);${withBrowser ? `
  if (request.method === 'GET' && url.pathname === '/client.js' && clientSource !== undefined) {
    return new Response(clientSource, { headers: {
      'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    } });
  }` : ''}
  if (request.method === 'GET' && url.pathname === '/') {
    let session = sessionFor(request);
    if (session === null) {
      for (const [id, existing] of sessions) if (existing.expiresAt <= Date.now()) sessions.delete(id);
      if (sessions.size >= 1024) return html('<h1>Please try again later</h1>', 503);
      session = { id: crypto.randomUUID(), csrfToken: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'), expiresAt: Date.now() + 3_600_000 };
      sessions.set(session.id, session);
    }
    const response = html(render(session.csrfToken));
    response.headers.set('Set-Cookie', 'typehtml_session=' + session.id + '; Path=/; HttpOnly; SameSite=Strict' + (new URL(${withBrowser ? 'appOrigin' : 'origin'}).protocol === 'https:' ? '; Secure' : ''));
    return response;
  }
  if (url.pathname === form.path) return submit(request);${rich && !canonical ? '\n  if (url.pathname === preview.path) return submitPreview(request);' : ''}
  if (request.method === 'GET' && url.pathname === '/thanks') {
    if (sessionFor(request) === null) return html('<h1>Session expired</h1>', 401);
    const message = (url.searchParams.get('message') ?? '').slice(0, 200);
    return html('<!doctype html><html lang="en"><meta charset="utf-8">'+starterHead+'<title>Greeting sent</title><main><h1>' + ${rich ? "(url.searchParams.get('preview') === '1' ? 'Preview: ' : '') + " : ''}escape(message) + '</h1><a href="/">Start again</a></main></html>');
  }
  return html('<h1>Not found</h1>', 404);
};
}
`;
}

const BUN_SERVER_TS = `import { readFile } from 'node:fs/promises';
import { createApp, port, origin } from './app.ts';

const template = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const server = Bun.serve({ hostname: '127.0.0.1', port, fetch: createApp(template) });
console.log('TypeHTML starter: ' + origin);
const shutdown = () => { server.stop(true); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
`;

const NODE_SERVER_TS = `import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { toNodeListener } from '@0disoft/typehtml/adapters/node';
import { createApp, port, origin } from './app.ts';

const template = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const server = createServer(toNodeListener(createApp(template), { origin, onError: console.error }));
server.listen(port, '127.0.0.1', () => console.log('TypeHTML starter: ' + origin));
const shutdown = () => { server.close(); server.closeAllConnections(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
`;
