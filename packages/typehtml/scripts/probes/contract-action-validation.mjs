// Run with Node 22+ in a disposable consumer with the candidate archive and Playwright installed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium, firefox, webkit } from 'playwright';
import { bindContractAction, createContractFormRouter, defineContractFormView, defineFormContract } from '@0disoft/typehtml/v1';
import { toNodeListener } from '@0disoft/typehtml/adapters/node';

const output = { type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'string' } } };
const contract = defineFormContract({
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'save',
  fields: { reason: { type: 'string', maxLength: 80 } },
  actions: {
    save: { path: '/purchase', label: 'Send request', output, validation: { requiredFields: ['reason'] } },
    preview: { path: '/purchase', label: 'Preview', formNoValidate: true, output },
  },
});
const save = bindContractAction(contract, 'save', { validateDecoded: value => ({ value }) });
const preview = bindContractAction(contract, 'preview', { validateDecoded: value => ({ value }) });
const actions = Object.fromEntries(Object.values(contract.actions).map(({ formId, actionId, contractSha256, wire }) =>
  [actionId, { formId, actionId, contractSha256, path: wire.path }]));
await writeFile('action-client.mjs', `
import {createContractActionResolver,createNativeFormFeedback,createSubmissionTask} from '@0disoft/typehtml/browser';
const form = document.querySelector('form');
const mount = document.querySelector('#feedback');
const feedback = createNativeFormFeedback(form,mount,{title:'Review the request'});
const task = createSubmissionTask();
const resolveAction = createContractActionResolver(${JSON.stringify(actions)}, 'save');
form.addEventListener('submit',event => {
  void feedback.submit(event,task,{resolveAction})?.then(result => {
    if (result.status === 'success') location.assign(result.location);
  });
});
form.dataset.enhanced = 'ready';
`);
execFileSync('bun', ['build', 'action-client.mjs', '--target=browser', '--outfile=action-client.js'], { stdio: 'pipe' });
const client = await readFile('action-client.js');
const { view } = defineContractFormView(contract, save, {
  document: markup => '<!doctype html><html lang="en"><meta charset="utf-8"><title>Purchase request</title><main><div id="feedback"></div>' +
    markup + '</main><script type="module" src="/client.js"></script></html>',
});
const server = createServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const csrf = 'browser-fixture-token';
const executed = [];
const configure = receipt => ({
  authorize: () => true,
  execute: () => { executed.push(receipt); return { receipt }; },
  project: value => value, success: ({ receipt }) => ({ location: '/done/' + receipt }),
  errors: { view }, structuredSubmission: { fields: ['reason'] },
});
const post = createContractFormRouter(contract, { allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => csrf },
  action => ({ save: action(save, configure('save')), preview: action(preview, configure('preview')) }));
server.on('request', toNodeListener(request => {
  const { pathname } = new URL(request.url);
  if (pathname === '/client.js') return new Response(client, { headers: { 'content-type': 'text/javascript' } });
  if (pathname.startsWith('/done/')) return new Response(pathname);
  if (request.method === 'POST') return post(request);
  return new Response(view.render(csrf), { headers: { 'content-type': 'text/html; charset=utf-8' } });
}, { origin }));

try {
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      for (const javaScriptEnabled of [false, true]) {
        const page = await browser.newPage({ javaScriptEnabled });
        try {
          const ready = async () => {
            await page.goto(origin);
            if (javaScriptEnabled) await page.locator('form[data-enhanced=ready]').waitFor();
          };
          const submit = async (button, status) => {
            const pending = page.waitForResponse(response => response.request().method() === 'POST' && response.url() === origin + '/purchase');
            await button.click();
            assert.equal((await pending).status(), status);
          };
          const completed = executed.length;
          await ready();
          await submit(page.getByRole('button', { name: 'Preview', exact: true }), javaScriptEnabled ? 200 : 303);
          await page.waitForURL(origin + '/done/preview');
          await ready();
          const send = page.getByRole('button', { name: 'Send request' });
          const reason = page.getByRole('textbox');
          assert.notEqual(await reason.getAttribute('required'), null);
          // Bypass local constraint validation to observe the server's response to the same blank reason.
          await send.evaluate(button => { button.formNoValidate = true; });
          await submit(send, 422);
          await page.locator('[name=reason][aria-invalid=true]').waitFor();
          if (javaScriptEnabled) await page.locator('[data-typehtml-error-summary]:focus').waitFor();
          await reason.fill('Office supplies');
          await submit(send, javaScriptEnabled ? 200 : 303);
          await page.waitForURL(origin + '/done/save');
          assert.deepEqual(executed.slice(completed), ['preview', 'save']);
          console.log(`${engine.name()} JS ${javaScriptEnabled ? 'on' : 'off'} passed`);
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally { server.close(); }
