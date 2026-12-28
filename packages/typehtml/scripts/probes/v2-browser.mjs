import { chromium, firefox, webkit } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { v2, v3 } from '@0disoft/typehtml';
const modern = process.argv.includes('--v3');
const { defineForm, createRouter, browserTarget } = modern ? v3 : v2;
import { createTemporaryUploadStore } from '@0disoft/typehtml';
import { toNodeListener } from '@0disoft/typehtml/adapters/node';
import assert from 'node:assert/strict';
const graph = await defineForm(modern ? {
  format: 'typehtml-form/4',
  id: 'g', retired: [],
  fields: {
    quantity: { name: 'total', type: 'integer', minimum: 1 },
    items: {
      name: 'lines', type: 'collection', key: 'id', maxItems: 5,
      fields: {
        id: { name: 'key', type: 'string', required: true },
        qty: { name: 'amount', type: 'integer', minimum: 1 },
      },
    },
  },
  actions: {
    save: { path: '/save', output: 'opaque', executionVersion: '1' },
    edit: { path: '/edit', output: 'opaque', executionVersion: '1', patch: true },
    upload: { path: '/upload', output: 'opaque', executionVersion: '1', multipart: {},
      fields: { doc: { name: 'attachment', type: 'file', required: true } } },
  },
} : {
  format: 'typehtml-form/3',
  id: 'g',
  fields: {
    quantity: { type: 'integer', minimum: 1 },
    items: {
      type: 'collection',
      key: 'id',
      maxItems: 5,
      fields: { id: { type: 'string', required: true }, qty: { type: 'integer', minimum: 1 } },
    },
  },
  actions: {
    save: { path: '/save', output: 'opaque' },
    upload: { path: '/upload', output: 'opaque', multipart: {}, fields: { doc: { type: 'file', required: true } } },
  },
});
const target = browserTarget(graph, 'save');
const server = createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
let posts = 0;
// Existing browser targets and markup must still work against the renamed server.
const serverGraph = modern ? await v3.applyRename(graph, (await v3.previewRename(graph, [
  { id: 'id', from: 'key', to: 'amount' },
  { id: 'qty', from: 'amount', to: 'key' },
])).history) : graph;
assert.equal(serverGraph.plans.save.url, target.url);
const forwarding = process.argv.includes('--forward');
const current = forwarding ? await v3.defineForm({
  ...serverGraph.definition, actions: {
    ...serverGraph.definition.actions,
    save: {...serverGraph.definition.actions.save, path:'/current-save'},
  },
},serverGraph) : serverGraph;
const approval = forwarding ? await v3.reviewForward(graph,current,'save') : null;
const hooks = {
  allowedOrigins: [origin],
  ...(modern && { snapshot: () => v3.snapshot(serverGraph.plans.edit, '2', []) }),
  uploadStore: createTemporaryUploadStore(),
  authenticate: () => ({}),
  csrfToken: () => 'token',
  authorize: () => true,
  execute: ({input, plan}) => {
    if (modern && plan.id === 'save') {
      assert.equal(typeof input.lines[0].key, 'number');
      assert.ok(['A','B'].includes(input.lines[0].amount));
    }
    return {};
  },
  success: () => ({ location: '/done' }),
  onError: console.error,
};
const router = forwarding
  ? await v3.createTransitionRouter(current,hooks,[{source:graph,approval}])
  : createRouter(current,hooks);
server.on(
  'request',
  toNodeListener(
    async (request) => {
      if (request.method === 'POST') {
        posts++;
        const response = await router(request);
        if (forwarding && new URL(request.url).pathname === target.url)
          assert.equal(response.headers.get('TypeHTML-Forward'), approval.digest);
        return response;
      }
      if (request.url.endsWith('/client.js'))
        return new Response(readFileSync(new URL('./client.js', import.meta.url)), {
          headers: { 'Content-Type': 'application/javascript' },
        });
      return new Response(
        '<form method=post action="' +
          target.url +
          '"><input name=_bc_csrf value=token><div id="one"><input type=hidden name="items{QQ}.id" value=A><input aria-describedby="hint" name="items{QQ}.qty" value=0></div><div id="two"><input type=hidden name="items{Qg}.id" value=B><input name="items{Qg}.qty" value=2></div><span id="hint">Quantity</span><button>Send</button></form><script type=module>import {enhanceForm} from "/client.js";window.ctrl=enhanceForm(document.querySelector("form"),{actions:[' +
          JSON.stringify(target) +
          '],errors:{container:document.body,message:i=>i.code,focus:"first"},onInvalid:i=>window.invalid=i.length,onSuccess:()=>window.ok=true,onError:e=>window.err=e.message})</script>',
        { headers: { 'Content-Type': 'text/html' } },
      );
    },
    { origin },
  ),
);
let failures = 0;
for (const engine of [chromium, firefox, webkit]) {
  let browser;
  try {
    browser = await engine.launch({ headless: true });
    const p = await browser.newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => console.error(e.message));
    await p.goto(origin);
    await p.waitForFunction(() => window.ctrl);
    if (modern) {
      const prepared = await p.evaluate(async ({before,after})=>{
        const api = await import('/client.js');
        function draft(graph,value,rev) {
          const entries = [{key:'items{QQ}.id',value:'A'},{key:'items{QQ}.qty',value}];
          return {graph,draft:api.captureDraft(graph,api.snapshot(graph.plans.edit,rev,entries))};
        }
        const result = api.reconcileVersions(draft(before,'1','1'),draft(before,'3','1'),draft(after,'1','2'));
        return api.resumeDraft(after,result).prepare().patch;
      },{before:graph,after:serverGraph});
      assert.equal(prepared.revision,'2');
      assert.deepEqual(prepared.changes,[{op:'set',name:'items{QQ}.qty',values:['3']}]);
    }
    const intercepted = await p.evaluate(() => {
      const form = document.querySelector('form');
      const button = form.querySelector('button');
      const base = document.createElement('base');
      base.target = 'result';
      document.head.append(base);
      const states = [];
      const observe = event => {
        states.push(event.defaultPrevented);
        event.preventDefault();
      };
      form.addEventListener('submit', observe);
      form.requestSubmit();
      button.formTarget = '_self';
      form.requestSubmit(button);
      window.ctrl.cancel();
      form.removeEventListener('submit', observe);
      button.removeAttribute('formtarget');
      base.remove();
      return states;
    });
    assert.deepEqual(intercepted, [false, true]);
    await p.waitForFunction(() => window.ctrl.getSnapshot().status === 'cancelled');
    const imageSubmissions = await p.evaluate(() => {
      const form = document.querySelector('form');
      const input = document.createElement('input');
      form.append(input);
      const states = [];
      for (const type of ['image', 'IMAGE', 'Image']) {
        input.setAttribute('type', type);
        form.addEventListener('submit', event => {
          states.push(event.defaultPrevented);
          event.preventDefault();
        }, { once: true });
        form.requestSubmit(input);
      }
      input.remove();
      return states;
    });
    assert.deepEqual(imageSubmissions, [false, false, false]);
    const n = posts;
    await p.evaluate(() => {
      const f = document.querySelector('form');
      f.requestSubmit();
      f.requestSubmit();
      f.prepend(document.querySelector('#two'));
    });
    await p.waitForFunction(() => window.invalid === 1);
    assert.equal(posts, n + 1);
    const first=p.locator('#one input:not([type=hidden])');
    assert.equal(await first.evaluate(el=>el===document.activeElement),true);
    const id=await p.locator('[data-typehtml-error-summary] li').getAttribute('id');
    assert.equal(await first.getAttribute('aria-describedby'),'hint '+id);
    assert.equal(await p.locator('#one input:not([type=hidden])').getAttribute('aria-invalid'), 'true');
    await p.evaluate(() => {
      window.invalid = -1;
      document.querySelector('form').requestSubmit();
      document.querySelector('#one input:not([type=hidden])').value = '2';
    });
    await p.waitForFunction(() => window.invalid === 0);
    assert.equal(await first.getAttribute('aria-describedby'),'hint');
    assert.equal(await p.locator('[data-typehtml-error-summary]').count(),0);
    await p.evaluate(() => {
      document.querySelector('form').requestSubmit();
      window.ctrl.cancel();
    });
    await p.waitForFunction(() => window.ctrl.getSnapshot().status === 'cancelled');
    await p.evaluate(() => {
      window.invalid = -1;
      const button = document.querySelector('button');
      button.name = 'quantity';
      button.value = '0';
    });
    await p.click('button');
    await p.waitForFunction(() => window.invalid === 1);
    assert.equal(await p.locator('button').getAttribute('aria-invalid'), 'true');
    await p.evaluate(() => {
      window.invalid = -1;
      const button = document.querySelector('button');
      button.form.requestSubmit(button);
      button.value = '1';
    });
    await p.waitForFunction(() => window.invalid === 0);
    assert.equal(await p.locator('button').getAttribute('aria-invalid'), null);
    await p.click('button');
    await p.waitForFunction(() => window.ok);
    await p.evaluate(() => window.ctrl.dispose());
    const outcomes = await p.evaluate(async action => {
      const { enhanceForm } = await import('/client.js');
      const form = document.querySelector('form');
      const result = [];
      for (const status of [409, 429, 0]) {
        const ctrl = enhanceForm(form, {
          actions: [action],
          send: async () => {
            if (!status) throw Error('offline');
            return new Response(null, { status });
          },
          onConflict: r => result.push(r.kind),
          onRateLimited: r => result.push(r.kind),
          onTransportError: r => result.push(r.kind),
        });
        form.requestSubmit();
        await new Promise(resolve => setTimeout(resolve, 0));
        ctrl.dispose();
      }
      return result;
    }, target);
    assert.deepEqual(outcomes, ['conflict', 'rate-limited', 'transport-error']);
    const errors = await p.evaluate(async (action) => {
      const { enhanceForm } = await import('/client.js');
      const form = document.querySelector('form');
      const seen = [];
      const ctrl = enhanceForm(form, {
        actions: [action],
        onState(state) {
          if (state.status === 'cancelled' && state.sequence === 1) queueMicrotask(() => form.requestSubmit());
        },
        send: async () => { throw new Error('second submission'); },
        onError: error => seen.push(error.message),
      });
      form.requestSubmit();
      ctrl.cancel();
      await new Promise(resolve => setTimeout(resolve, 0));
      ctrl.dispose();
      return seen;
    }, target);
    assert.deepEqual(errors, ['second submission']);
    await p.evaluate(async (upload) => {
      const { enhanceForm } = await import('/client.js');
      const form = document.createElement('form');
      form.action = upload.url;
      form.method = 'post';
      form.enctype = 'multipart/form-data';
      form.innerHTML = '<input type=hidden name=_bc_csrf value=token><input type=file name=doc>';
      document.body.append(form);
      window.upload = enhanceForm(form, {
        actions: [upload],
        onInvalid: (issues, response) => {
          window.uploadResult = [issues.map(i => i.code), response.issues.map(i => i.code)];
        },
      });
      form.requestSubmit();
    }, browserTarget(graph, 'upload'));
    await p.waitForFunction(() => window.uploadResult);
    assert.deepEqual(await p.evaluate(() => window.uploadResult), [['REQUIRED'], ['REQUIRED']]);
    assert.equal(await p.locator('input[type=file]').getAttribute('aria-invalid'), 'true');
    await p.evaluate(() => window.upload.dispose());
    const native = await browser.newPage({ javaScriptEnabled: false });
    await native.goto(origin);
    await native.fill('#one input:not([type=hidden])', '2');
    await native.click('button');
    await native.waitForURL(origin + '/done', { timeout: 8000 });
    console.log(engine.name(), 'passed');
  } catch (e) {
    failures++;
    console.error(engine.name(), String(e).slice(0, 450));
  } finally {
    await browser?.close();
  }
}
server.close();
process.exitCode = failures ? 1 : 0;
