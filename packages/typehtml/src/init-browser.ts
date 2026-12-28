import type { StarterRuntime } from './init.ts';
import { CONTRACT_STARTER_SCENARIOS, NAMED_ACTIONS } from './init-verify.ts';

export function starterBrowserFiles(runtime: StarterRuntime, canonical = false, shared = false) {
  return { 'client.ts': starterClient(canonical), 'verify-browser.ts': browserVerify(runtime, canonical, shared) };
}

export function starterBrowserReadme(run: string, canonical = false): string {
  return `\n## Verify both browser paths\n\nRun \`${run} install:browser\` once, then \`${run} verify:browser\` to test native and enhanced submissions for both buttons${canonical ? ' in Chromium, Firefox, and WebKit' : ''}. The command starts a loopback fixture, saves redacted evidence in a new \`.typehtml-browser-*\` directory, and uses the installed TypeHTML CLI to check it. Each run prints its evidence path. Use synthetic values in this verification.\n\nThe browser module is built locally and served at \`/client.js\`. It uses the rendered form's actions and keeps value updates and error rendering in the application. With JavaScript disabled, the same buttons submit native HTML.\n`;
}

function starterClient(canonical: boolean): string {
  return `import { ${canonical ? 'createContractActionResolver, ' : ''}createNativeFormFeedback, createSubmissionTask,
  type StructuredSubmissionResult } from '@0disoft/typehtml/browser';${canonical ? "\nimport { formActions } from './generated/form-actions.ts';" : ''}

const scope = document.querySelector<HTMLElement>('[data-submission-scope]');
const form = scope?.querySelector('form');
if (scope && form) {
  const actions = new Set([form.action, ...Array.from(form.querySelectorAll<HTMLButtonElement>('button[formaction]'), button => button.formAction)]);
  const task = createSubmissionTask<StructuredSubmissionResult>();
  const mount = document.createElement('div');
  scope.prepend(mount);
  const feedback = createNativeFormFeedback(form, mount, { title: 'Check the submitted form'${canonical ? ", rowKeys: { lines: 'key' }" : ''} });${canonical ? "\n  const resolveAction = createContractActionResolver(formActions, 'greeting.create');" : ''}
  form.addEventListener('submit', event => {
    const sent = feedback.submit(event, task, { allowAction: url => actions.has(url), failureDetails: true${canonical ? ', resolveAction' : ''} });
    void sent?.then(result => {
      if (result.status === 'success') location.assign(result.location);
    }).catch(() => feedback.showMessage('Submission interrupted. Review the form before trying again.'));
  });
  form.dataset.enhanced = 'ready';
}
`;
}

const CONTRACT_SCENARIOS = `const paired = defineContractBrowserVerification(formContract, {
  source: 'form.json', outDir: 'generated', baseline: 'baselines/form.json',
  requiredEngines: ['chromium', 'firefox', 'webkit'], stableIds: true,
  scenarios: ${CONTRACT_STARTER_SCENARIOS},
});`;

const CONTRACT_REDIRECTS = `const redirectHeaders = ['location', 'typehtml-form', 'typehtml-action', 'typehtml-contract'] as const;
const redirectTokenHeader = 'x-typehtml-fixture-redirect';
type RedirectObservation = { url: string; headers: Headers };
type Redirects = Map<string, RedirectObservation[]>;

function confirmWebKitRedirect(observed: Awaited<ReturnType<typeof observePlaywrightResponse>>, redirects: RedirectObservation[]) {
  // Playwright's WebKit navigation redirect retains Location but can omit the custom action headers.
  assert.equal(redirects.length, 1, 'expected one matching loopback redirect');
  const sent = redirects[0]!;
  assert.equal(observed.request.url, sent.url);
  assert.equal(observed.response.status, 303);
  assert.equal(observed.response.headers.get('location'), sent.headers.get('location'));
  for (const name of redirectHeaders.slice(1)) {
    const value = sent.headers.get(name);
    assert.ok(value, 'missing action header on the loopback redirect: ' + name);
    const fromBrowser = observed.response.headers.get(name);
    if (fromBrowser !== null) assert.equal(fromBrowser, value);
    observed.response.headers.set(name, value);
  }
}`;

function browserVerify(runtime: StarterRuntime, canonical: boolean, shared: boolean): string {
  const media = canonical ? 'CONTRACT_SUBMISSION_MEDIA_TYPE' : 'STRUCTURED_SUBMISSION_MEDIA_TYPE';
  return `import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile${canonical ? '' : ', writeFile'} } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium${canonical ? ', firefox, webkit' : ''}, type Browser${canonical ? '' : ', type Response as BrowserResponse'} } from 'playwright';
import { ${media}${canonical ? ', encodeRowKey, keyedFieldName, rowOrderName' : ''} } from '@0disoft/typehtml/browser';
import { toNodeListener } from '@0disoft/typehtml/adapters/node';
import { ${canonical ?
    (shared ? '' : 'defineContractBrowserVerification, ') + 'observePlaywrightResponse, observePlaywrightInvalidDom, trackPlaywrightPosts, writeContractPlaywrightEvidence, type ContractPlaywrightRecording' :
    'defineNativeFormVerification, definePairedBrowserVerification, writeBrowserSubmissionEvidence'} } from '@0disoft/typehtml/testing';
import { createApp, nativeActions } from './app.ts';
${canonical ? "import { formContract } from './generated/form-definition.ts';" : "import { wireForm } from './generated/form-definition.ts';\nimport { wireForm as preview } from './generated-preview/form-definition.ts';"}

const root = fileURLToPath(new URL('${runtime === 'node' ? '../' : './'}', import.meta.url));
${shared ? `import { plan, cases } from './verification.ts';
const paired = plan.browser({ requiredEngines: ['chromium', 'firefox', 'webkit'], scenarios: cases });` : canonical ? CONTRACT_SCENARIOS : NAMED_ACTIONS + '\nconst paired = definePairedBrowserVerification(plan);'}
type Scenario = (typeof paired.scenarios)[number];
${canonical ? '\n' + CONTRACT_REDIRECTS + '\n' : ''}
${canonical ? '' : `async function observe(response: BrowserResponse, keepHtml = false) {
  const headers = new Headers();
  for (const name of ['content-type', 'location']) {
    const value = await response.headerValue(name);
    if (value !== null) headers.set(name, value);
  }
  return { request: { method: response.request().method(), url: response.url() },
    response: new Response(keepHtml ? await response.text() : null, { status: response.status(), headers }) };
}

`}async function exercise(browser: Browser, origin: string, scenario: Scenario, javascript: boolean${canonical ? ', redirects: Redirects' : ''}) {
  const page = await browser.newPage({ javaScriptEnabled: javascript });${canonical ? `
  const redirectToken = !javascript && browser.browserType().name() === 'webkit' ? crypto.randomUUID() : undefined;` : ''}
  ${canonical ? 'const posts = trackPlaywrightPosts(page);' : `const { captureIds } = scenario;
  let posts = 0;
  page.on('request', request => { if (request.method() === 'POST') posts++; });`}
  try {${canonical ? `
    if (redirectToken !== undefined) {
      redirects.set(redirectToken, []);
      await page.setExtraHTTPHeaders({ [redirectTokenHeader]: redirectToken });
    }` : ''}
    if (javascript) await page.addInitScript(media => {
      window.fetch = new Proxy(window.fetch, {
        async apply(fetch, receiver: Window, args: Parameters<Window['fetch']>) {
          const response = await fetch.apply(receiver, args);
          if (response.status === 200 && response.headers.get('content-type')?.split(';')[0] === media) {
            const { format, status, location${canonical ? ', action' : ''} } = await response.clone().json();
            sessionStorage.setItem('typehtml-fixture-success', JSON.stringify({ format, status, location${canonical ? ', action' : ''} }));
          }
          return response;
        },
      });
    }, ${media});

    const opened = await page.goto(new URL(${canonical ? "'/'" : 'scenario.initial.path'}, origin).href);
    assert.ok(opened);
    const initial = ${canonical ? 'await observePlaywrightResponse(opened)' :
    '{ ...await observe(opened, true), stateId: javascript ? captureIds.enhancedInitialStateId : captureIds.nativeInitialStateId }'};
    if (javascript) await page.locator('form[data-enhanced="ready"]').waitFor();
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    const button = page.getByRole('button', { name: ${canonical ? "scenario.action.id === formContract.definition.primaryActionId" : "scenario.submitter === 'primary'"} ? 'Send greeting' : 'Preview greeting', exact: true });
    const responseForAction = () => page.waitForResponse(response => response.url() === origin + scenario.action.path && response.request().method() === 'POST');
    await name.fill('${canonical ? 'Fixture' : '   '}');${canonical ? `
    const quantity = page.getByRole('textbox', { name: 'First line quantity', exact: true });
    const otherQuantity = page.getByRole('textbox', { name: 'Second line quantity', exact: true });
    await quantity.fill('0');
    await otherQuantity.fill('0');
    const first = keyedFieldName('lines', 'sample-line', 'quantity');
    const second = keyedFieldName('lines', 'other-line', 'quantity');
    const order = rowOrderName('lines');
    if (javascript) await page.route(origin + scenario.action.path, async route => {
      const response = await route.fetch({ maxRedirects: 0 });
      await page.evaluate(({ first, second, order }) => {
        const form = document.querySelector('form')!;
        const orders = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="' + order + '"]'));
        orders[0]!.before(orders[1]!);
        const original = form.elements.namedItem(first) as HTMLInputElement;
        const edited = form.elements.namedItem(second) as HTMLInputElement;
        original.closest('p')!.before(edited.closest('p')!);
        edited.value = '3';
      }, { first, second, order });
      await route.fulfill({ response });
    }, { times: 1 });` : ''}
    const invalidReply = responseForAction();
    await button.click();
    const invalidResponse = await invalidReply;
    assert.equal(invalidResponse.status(), 422);
    if (javascript) await page.locator('[data-typehtml-error-summary]:focus').waitFor();
    else await page.waitForURL(origin + scenario.action.path);
    assert.equal(await name.inputValue(), '${canonical ? 'Fixture' : '   '}');${canonical ? '' : "\n    assert.equal(await name.getAttribute('aria-invalid'), 'true');"}
    ${canonical ? `assert.equal(await quantity.inputValue(), '0');
    assert.equal(await quantity.getAttribute('aria-invalid'), 'true');
    assert.equal(await otherQuantity.inputValue(), javascript ? '3' : '0');
    assert.equal(await otherQuantity.getAttribute('aria-invalid'), javascript ? null : 'true');
    if (javascript) {
      assert.deepEqual(await page.locator('input[name="' + order + '"]').evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value)),
        [encodeRowKey('other-line'), encodeRowKey('sample-line')]);
      const id = await quantity.getAttribute('id');
      assert.ok(id);
      assert.deepEqual(await page.locator('[data-typehtml-error-summary] a').evaluateAll(links => links.map(link => link.getAttribute('href'))), ['#' + encodeURIComponent(id)]);
    }
    const invalid = await observePlaywrightResponse(invalidResponse);` : 'const invalid = await observe(invalidResponse, !javascript);'}
    ${canonical ? `const dom = javascript ? await observePlaywrightInvalidDom(page) : undefined;
    const invalidPosts = posts.count();` : `const enhancedSummaryFocused = javascript && await page.locator('[data-typehtml-error-summary]:focus').count() === 1;
    const dom = { stateId: captureIds.enhancedDomStateId, url: page.url(), html: javascript ? await page.content() : '' };
    const invalidPosts = posts;`}

    await name.fill('Fixture');${canonical ? "\n    await quantity.fill('2');\n    if (!javascript) await otherQuantity.fill('3');" : ''}
    const successReply = responseForAction();
    await button.click();
    const successResponse = await successReply;
    assert.equal(successResponse.status(), javascript ? 200 : 303);
    await page.waitForURL(origin + scenario.location);
    ${canonical ? 'let capturedBody: string | undefined;' : 'const success = { ...await observe(successResponse), destinationUrl: page.url() };'}
    let location = scenario.location;
    if (javascript) {
      const declared = await page.evaluate(() => JSON.parse(sessionStorage.getItem('typehtml-fixture-success') ?? 'null'));
      assert.equal(declared?.format, 'typehtml-submission-result/${canonical ? '2' : '1'}');
      assert.equal(declared?.status, 'success');
      assert.equal(typeof declared?.location, 'string');
      location = declared.location;${canonical ? '\n      capturedBody = JSON.stringify(declared);' : ''}
    }
    ${canonical ? `const success = { ...await observePlaywrightResponse(successResponse, capturedBody), destinationUrl: page.url() };
    if (redirectToken !== undefined) confirmWebKitRedirect(success, redirects.get(redirectToken)!);
    return { initial, invalid, success, location, dom, invalidPosts, successPosts: posts.count() - invalidPosts };` :
    'return { initial, invalid, success, location, dom, invalidPosts, successPosts: posts - invalidPosts, enhancedSummaryFocused };'}
  } finally { ${canonical ? 'if (redirectToken !== undefined) redirects.delete(redirectToken); posts.dispose(); ' : ''}await page.close(); }
}

async function verifyBrowser(): Promise<number> {
  const [template, client] = await Promise.all([readFile(join(root, 'index.html'), 'utf8'), readFile(join(root, 'public/client.js'), 'utf8')]);
  const server = createServer();
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  ${canonical ? '' : 'let browser: Browser | undefined;\n  '}try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = 'http://127.0.0.1:' + address.port;
    ${canonical ? `const redirects: Redirects = new Map();
    const listener = toNodeListener(createApp(template, client, origin), { origin });
    server.on('request', (request, response) => {
      const token = request.headers[redirectTokenHeader];
      const selected = request.method === 'POST' && typeof token === 'string' ? redirects.get(token) : undefined;
      if (selected !== undefined) response.once('finish', () => {
        if (response.statusCode !== 303) return;
        const headers = new Headers();
        for (const name of redirectHeaders) {
          const value = response.getHeader(name);
          if (typeof value === 'string') headers.set(name, value);
        }
        selected.push({ url: new URL(request.url!, origin).href, headers });
      });
      void listener(request, response);
    });
    const browserTypes = { chromium, firefox, webkit };
    const recordings: ContractPlaywrightRecording[] = [];
    for (const engine of paired.requiredEngines) {
      const browserType = browserTypes[engine];
      const browser = await browserType.launch({ headless: true,
        ...(engine === 'chromium' && process.env.TYPEHTML_BROWSER_CHANNEL ? { channel: process.env.TYPEHTML_BROWSER_CHANNEL } : {}) });
      try {
        const observedEngine = browser.browserType().name();
        assert.equal(observedEngine, engine);
        for (const scenario of paired.scenarios) {
          const native = await exercise(browser, origin, scenario, false, redirects);
          const enhanced = await exercise(browser, origin, scenario, true, redirects);
          assert.equal(enhanced.location, scenario.location);
          assert.ok(enhanced.dom);
          recordings.push({ id: scenario.id, engine: observedEngine, binding: nativeActions.binding, native,
            enhanced: { ...enhanced, dom: enhanced.dom } });
        }
      } finally { await browser.close(); }
    }
    const workspace = await mkdtemp(join(root, '.typehtml-browser-'));
    const { configPath: config } = await writeContractPlaywrightEvidence(paired, {
      origin, redactFields: ['contact.name', 'quantity', 'lines[].quantity'], recordings,
    }, { root, directory: join(workspace, 'capture'), configPath: join(workspace, 'verify.json') });` :
    `server.on('request', toNodeListener(createApp(template, client, origin), { origin }));
    browser = await chromium.launch({ headless: true, channel: process.env.TYPEHTML_BROWSER_CHANNEL || undefined });
    const scenarios = [];
    for (const scenario of paired.scenarios) {
      const native = await exercise(browser, origin, scenario, false);
      const enhanced = await exercise(browser, origin, scenario, true);
      scenarios.push({ id: scenario.id, binding: nativeActions.binding, action: scenario.action,
        native: { initial: native.initial, invalid: { ...native.invalid, stateId: scenario.captureIds.nativeInvalidStateId }, success: native.success },
        enhanced: { initial: enhanced.initial, invalid: { ...enhanced.invalid, dom: enhanced.dom },
          success: { ...enhanced.success, location: enhanced.location } },
        hostObservations: { nativeInvalidPosts: native.invalidPosts, nativeSuccessPosts: native.successPosts,
          enhancedInvalidPosts: enhanced.invalidPosts, enhancedSuccessPosts: enhanced.successPosts, enhancedSummaryFocused: enhanced.enhancedSummaryFocused },
      });
    }
    const workspace = await mkdtemp(join(root, '.typehtml-browser-'));
    const saved = await writeBrowserSubmissionEvidence({ format: 'typehtml-browser-submission/3', origin,
      redactFields: ['contact.name', 'quantity'], scenarios,
    }, { root, directory: join(workspace, 'capture'), inputs: paired.inputs });
    const config = join(workspace, 'verify.json');
    await writeFile(config, JSON.stringify(paired.config({ root: '..', doctorConfig: saved.configPath, browserReport: saved.reportPath }), null, 2));`}
    const manifestPath = createRequire(import.meta.url).resolve('@0disoft/typehtml/package.json');
    const manifest: { bin: { typehtml: string } } = JSON.parse(await readFile(manifestPath, 'utf8'));
    const cli = resolve(dirname(manifestPath), manifest.bin.typehtml);
    console.log('Browser evidence: ' + workspace);
    const result = spawnSync(process.execPath, [cli, 'verify', '--config', config${canonical ? ", '--format', 'text'" : ''}], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 2;
  } finally {
    ${canonical ? 'await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });' :
    `try { await browser?.close(); }
    finally { await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); }`}
  }
}

process.exitCode = await verifyBrowser();
`;
}
