import { singleHead } from '../render/document-style.ts';
import { VERSION } from '../version.ts';
import type { Definition } from './graph.ts';

const definition = {
  format: 'typehtml-form/3',
  id: 'purchase',
  fields: { quantity: { type: 'integer', minimum: 1, required: true } },
  actions: { send: { path: '/purchase', output: 'opaque' } },
} satisfies Definition;

export function starter(runtime: 'node' | 'bun', vendored: boolean, verify: boolean) {
  const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n';
  const scripts = {
    start: runtime + ' server.mjs',
    dev: runtime + ' server.mjs',
    generate: runtime + ' generate.mjs',
    check:
      'typehtml generate v2 --contract form.json --to generated/check.json --check && typehtml doctor v2 --contract form.json --html generated/index.html',
    ...(verify && {
      verify:
        runtime +
        ' generate.mjs && typehtml verify v2 --config generated/verify.json --environment ' +
        runtime +
        ' && ' +
        runtime +
        ' submit.mjs',
    }),
  };
  return {
    'package.json': json({
      name: 'purchase-v2',
      type: 'module',
      private: true,
      scripts,
      dependencies: { '@0disoft/typehtml': vendored ? 'file:./vendor/typehtml.tgz' : '^' + VERSION },
    }),
    'form.json': json(definition),
    '.gitignore': 'node_modules/\ngenerated/\n',
    'app.mjs': `import {readFile} from 'node:fs/promises';
import {defineForm,createRouter} from '@0disoft/typehtml/v2';
import {escapeHtml} from '@0disoft/typehtml';
export const definition=JSON.parse(await readFile(new URL('./form.json',import.meta.url),'utf8'));
export const graph=await defineForm(definition);
export const origin='http://127.0.0.1:3000';
export const csrf=crypto.randomUUID();
export function page(token,message='') {
 return '<!doctype html><html lang="en"><meta charset="utf-8">'+${JSON.stringify(singleHead)}+'<title>Purchase</title><main><h1>Purchase request</h1><p>Enter a whole number of 1 or more.</p><p role="alert">'+escapeHtml(message)+'</p><form id="single-request" method="post" action="'+escapeHtml(graph.plans.send.url)+'"><input type="hidden" name="_bc_csrf" value="'+escapeHtml(token)+'"><label>Quantity <input type="number" min="1" name="quantity" required></label><button>Send</button></form></main></html>';
}
// Local demonstration only. Replace this principal and token with your session implementation.
const route=createRouter(graph,{allowedOrigins:[origin],authenticate:()=>({id:'demo'}),csrfToken:()=>csrf,authorize:()=>true,
 execute:({input})=>input,success:()=>({location:'/received'}),invalid:()=>page(csrf,'Enter a positive quantity.')});
export function handle(request) {
 const path=new URL(request.url).pathname;
 if(request.method==='GET' && path==='/')return Promise.resolve(new Response(page(csrf),{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}}));
 if(request.method==='GET' && path==='/received')return Promise.resolve(new Response('Request received'));
 return route(request);
}`,
    'server.mjs':
      `import {handle,origin} from './app.mjs';
` +
      (runtime === 'node'
        ? `import {createServer} from 'node:http';
import {toNodeListener} from '@0disoft/typehtml/adapters/node';
createServer(toNodeListener(handle,{origin})).listen(3000,'127.0.0.1');`
        : `Bun.serve({hostname:'127.0.0.1',port:3000,fetch:handle});`) +
      '\nconsole.log(origin);',
    'generate.mjs': `import {mkdir,writeFile} from 'node:fs/promises';
import {projectV2} from '@0disoft/typehtml/doctor';
import {page,definition,graph} from './app.mjs';
await mkdir('generated',{recursive:true});
const html=page('fixture');
await writeFile('generated/index.html',html);
await writeFile('generated/check.json',JSON.stringify(projectV2(graph),null,2)+'\\n');
await writeFile('generated/verify.json',JSON.stringify({format:'typehtml-verify/6',projects:[{id:definition.id,definition,checks:[
 {kind:'template',id:'html',action:'send',html},{kind:'scenario',id:'missing',action:'send',entries:[],issues:['REQUIRED']}
]}]}));`,
    ...(verify && {
      'submit.mjs': `import {handle,origin,graph,csrf} from './app.mjs';
import assert from 'node:assert/strict';
for(const [quantity,status] of [['2',303],['0',422]]) {
 const response=await handle(new Request(origin+graph.plans.send.url,{method:'POST',headers:{origin},body:new URLSearchParams({_bc_csrf:csrf,quantity})}));
 assert.equal(response.status,status);
}`,
    }),
    'README.md':
      'Local demo only. Install dependencies, run generate, check, then dev. Replace the demo session and authorization before deployment.\n',
  };
}
