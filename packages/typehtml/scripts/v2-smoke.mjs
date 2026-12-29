import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const cwd = await mkdtemp(join(tmpdir(), 'typehtml-219-fixture-'));
const run = (tool, args, code = 0) => {
  const result = spawnSync(tool, args, { cwd, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, code, result.stderr + ' ' + result.stdout);
  return result.stdout;
};
const write = (name, data) => writeFile(join(cwd, name), typeof data === 'string' ? data : JSON.stringify(data));
try {
  await write('package.json', { type: 'module', private: true });
  run('bun', [
    'add',
    '--ignore-scripts',
    resolve(
      process.env.TYPEHTML_SMOKE_ARCHIVE ??
        'artifacts/0disoft-typehtml-' + JSON.parse(await readFile('package.json', 'utf8')).version + '.tgz',
    ),
  ]);
  const cli = (...args) => run('node', ['node_modules/@0disoft/typehtml/dist/cli.js', ...args]);
  await write(
    'test.ts',
    `import {bindFields,defineForm,defineActions} from '@0disoft/typehtml/v2';
import {type StandardSchemaV1} from '@0disoft/typehtml';
const g=await defineForm({format:'typehtml-form/3',id:'p',fields:{qty:{type:'integer',required:true},name:{type:'string',required:true}},actions:{
save:{path:'/save',input:['qty'],output:{type:'object',additionalProperties:false,properties:{total:{type:'integer'}},required:['total']}},
draft:{path:'/draft',output:'opaque',binding:'trim'}}});
const bound=bindFields(g,'save')
bound.qty.props()
// @ts-expect-error name is absent from projected controls
bound.name.props()
declare const trim:StandardSchemaV1<unknown,{normalized:string}>;
defineActions(g,{validators:{trim},allowedOrigins:['https://x.test'],authenticate:()=>({id:1}),csrfToken:()=>'token'},{
save:{authorize:ctx=>ctx.principal.id===1,execute:ctx=>{
// @ts-expect-error name is absent from save
ctx.input.name;
return {total:ctx.input.qty+1}},success:o=>({location:'/ok/'+o.total.toFixed()})},
draft:{authorize:()=>true,execute:ctx=>ctx.input.normalized.trim(),success:()=>({location:'/ok'})}
});`,
  );
  await write('current.ts', `import { defineForm, defineActions, bindFields } from '@0disoft/typehtml/v3';
const form = await defineForm({
  format: 'typehtml-form/4', id: 'p', retired: [],
  fields: { f17: { name: 'qty', required: true, type: 'integer' } },
  actions: { save: { path: '/save', output: 'opaque', executionVersion: '1' } }
});
bindFields(form,'save').qty.props();
defineActions(form,{allowedOrigins:['https://x.test'],authenticate:()=>({id:1}),csrfToken:()=>'token'},{
  save:{authorize:()=>true, execute:ctx=>{
    // @ts-expect-error a wire ID is not an application property
    ctx.input.f17;
    return ctx.input.qty.toFixed();
  },success:()=>({location:'/ok'})}
});`);
  await write('tsconfig.json', {
    compilerOptions: {
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      target: 'ESNext',
      module: 'NodeNext',
      types: [],
      lib: ['ESNext', 'DOM', 'DOM.Iterable'],
    },
    files: ['test.ts', 'current.ts'],
  });
  run('bun', [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json']);
  console.log('installed consumer type inference passed');
  const def = {
    format: 'typehtml-form/3',
    id: 'p',
    fields: { qty: { type: 'integer', required: true } },
    actions: { save: { path: '/save', output: 'opaque' } },
  };
  await write('form.json', def);
  const migrated = JSON.parse(cli('migrate','v3','--from','form.json','--execution-version','1',
    '--validation-version','1','--to','modern.json'));
  const field = migrated.ids['shared/qty'];
  assert.equal(migrated.definition.fields[field].name,'qty');
  migrated.definition.fields[field].name = 'amount';
  await write('renamed.json',migrated.definition);
  assert.equal(JSON.parse(cli('impact','v3','--from','modern.json','--to','renamed.json')).renamed[0].to,'amount');
  await write('aliases.json', [{ id:field, from:'qty', to:'amount' }]);
  const rename = ['rename','v3','--contract','modern.json'];
  const preview = JSON.parse(cli(...rename,'--changes','aliases.json','--to','review.json'));
  assert.equal(preview.dynamicReferences,'unverified');
  cli(...rename,'--apply','review.json','--to','applied.json');
  assert.deepEqual(JSON.parse(await readFile(join(cwd,'applied.json'),'utf8')),migrated.definition);
  cli('rename','v3','--contract','applied.json','--reverse','review.json','--to','rollback.json');
  assert.deepEqual(JSON.parse(await readFile(join(cwd,'rollback.json'),'utf8')),
    JSON.parse(await readFile(join(cwd,'modern.json'),'utf8')));
  const args3 = ['manifest','v3','--contract','modern.json','--build','web1'];
  run('node', ['node_modules/@0disoft/typehtml/dist/cli.js', ...args3, '--enforce'], 2);
  const modern = JSON.parse(cli(...args3,'--to','v3manifest.json'));
  assert.equal(modern.format,'typehtml-manifest/2');
  assert.equal(JSON.parse(cli(...args3,'--inventory','v3manifest.json','--enforce')).matches,true);
  await write('modern.html','<form method="post" action="'+modern.routes[0]+'"><input type="hidden" name="_bc_csrf"><input required type="number" name="'+field+'"><button>Save</button></form>');
  assert.equal(JSON.parse(cli('doctor','v3','--contract','modern.json','--html','modern.html')).format,'typehtml-html-check/4');
  const manifestArgs = ['manifest', 'v2', '--contract', 'form.json', '--build', 'web1'];
  const manifest = JSON.parse(cli(...manifestArgs, '--to', 'manifest.json'));
  assert.equal(migrated.sourcePlans.save, manifest.actions.find(action => action.id === 'save').digest);
  assert.equal(JSON.parse(cli(...manifestArgs, '--inventory', 'manifest.json', '--enforce')).matches, true);
  await write('partial.json', {build: 'web1', routes: []});
  run('node', ['node_modules/@0disoft/typehtml/dist/cli.js', ...manifestArgs, '--inventory', 'partial.json', '--enforce'], 2);
  await write('edit.mjs', `import assert from 'node:assert/strict';
  import { defineForm } from '@0disoft/typehtml/v2';
  import { v2 } from '@0disoft/typehtml/browser';
  import { createEditHook } from '@0disoft/typehtml/adapters/react';
  import { editStore } from '@0disoft/typehtml/adapters/svelte';
  import { postgresReceipts, postgresReceiptSchema } from '@0disoft/typehtml/postgres/idempotency';
  assert.equal(typeof postgresReceipts,'function');
  assert.match(postgresReceiptSchema,/CREATE TABLE/);
  const graph=await defineForm({format:'typehtml-form/3',id:'p',fields:{qty:{type:'integer'}},actions:{save:{path:'/save',output:'opaque',patch:true}}});
  const session=v2.createEditSession(graph.plans.save,{revision:'1',entries:[]});
  const states=[];
  const stop=editStore(session,s=>s.dirty).subscribe(value=>states.push(value));
  session.set('qty','2');
  assert.equal(createEditHook((subscribe,read)=>read())(session,s=>s.dirty),true);
  assert.equal(session.prepare().kind,'patch');
  session.reject();
  session.undo();
  stop();
  assert.deepEqual(states,[false,true,false]);`);
  for (const runtime of ['node', 'bun']) run(runtime, ['edit.mjs']);
  console.log('installed manifest, edit bindings and PostgreSQL exports passed');
  const { actions } = JSON.parse(cli('generate', 'v2', '--contract', 'form.json', '--to', 'projection.v2.json'));
  await write('ws.json', {
    format: 'typehtml-verify/6',
    projects: [
      {
        id: 'p',
        definition: def,
        checks: [
          {
            id: 'x',
            action: 'save',
            kind: 'request',
            entries: [{ key: 'qty', value: '1' }],
            expect: { executions: 1, status: 200 },
          },
        ],
      },
    ],
  });
  const args = ['verify', 'v2', '--config', 'ws.json', '--environment', 'test', '--jobs', '2'];
  assert.equal(JSON.parse(cli(...args, '--checkpoint', 'a.json')).passed, true);
  assert.deepEqual(JSON.parse(cli(...args, '--previous', 'a.json')).projects[0].reused, ['x']);
  assert.ok(
    JSON.parse(
      cli('contract', 'impact', '--from', 'form.json', '--to', 'form.json', '--workspace', 'ws.json', '--directional'),
    ).directions,
  );
  await write('meta.json', []);
  assert.equal(JSON.parse(cli('receipts', 'inspect', '--contract', 'form.json', '--metadata', 'meta.json')).review, 0);
  await write('deployment.json', {
    environment: 'e',
    baseline: { build: 'a', routes: actions },
    candidate: { build: 'b', routes: actions },
    scenarios: { save: ['submit'] },
  });
  await write(
    'probe.mjs',
    `import {createRouter,MEDIA} from '@0disoft/typehtml/v2';
export function fixture({server}){const origin='https://demo.test';const h=createRouter(server,{allowedOrigins:[origin],authenticate:()=>({}),csrfToken:()=>'test',authorize:()=>true,execute:()=>({}),success:()=>({location:'/ok'})});return {origin,send:t=>h(new Request(origin+t.url,{method:'POST',headers:{origin,accept:MEDIA},body:new URLSearchParams('_bc_csrf=test&qty=3')})),check:r=>r.status==='success'}}`,
  );
  const check = [
    'verify',
    'release',
    '--baseline',
    'form.json',
    '--candidate',
    'form.json',
    '--deployment',
    'deployment.json',
    '--enforce',
  ];
  assert.equal(JSON.parse(cli(...check, '--probe', 'probe.mjs', '--save', 'evidence.json')).decision, 'ready');
  assert.equal(JSON.parse(await readFile(join(cwd, 'evidence.json'))).length, 4);
  for (const format of ['html', 'text'])
    assert.match(cli(...check, '--evidence', 'evidence.json', '--format', format), /decision ready/);
  const journal = ['--journal', '--fixture-digest', 'a'.repeat(64), '--ttl-ms', '60000'];
  cli(...check, ...journal, '--probe', 'probe.mjs', '--save', 'first.jsonl');
  cli(...check, ...journal, '--probe', 'probe.mjs', '--resume', 'first.jsonl', '--save', 'second.jsonl');
  assert.equal(await readFile(join(cwd, 'first.jsonl'), 'utf8'), await readFile(join(cwd, 'second.jsonl'), 'utf8'));
  await write('fleet.json', {
    complete: true,
    environment: 'e',
    builds: ['a', 'b'].map((build) => ({ build, graph: 'form.json', routes: actions })),
    clients: ['a', 'b'],
    servers: ['b'],
    rollback: ['a'],
    scenarios: { save: ['submit'] },
  });
  assert.equal(
    JSON.parse(
      cli(
        'verify',
        'release',
        '--matrix',
        'fleet.json',
        ...journal,
        '--journal-input',
        'second.jsonl',
        '--workspace',
        'ws.json',
        '--enforce',
      ),
    ).decision,
    'READY',
  );
  console.log('isolated CLI jobs, inspection, directional impact, rollout probe and reports passed');
  if (process.argv.includes('--browser')) {
    run('bun', ['add', '--ignore-scripts', 'playwright@1.66.0']);
    await write('probe.mjs', await readFile('scripts/probes/v2-browser.mjs', 'utf8'));
    await write('browser.mjs', "import {v2} from '@0disoft/typehtml/browser';export const enhanceForm=v2.enhanceForm;");
    run('bun', ['build', 'browser.mjs', '--target', 'browser', '--outfile', 'client.js']);
    console.log(run('node', ['probe.mjs']));
    await write('browser.mjs', "export { enhanceForm, captureDraft, reconcileVersions, snapshot, resumeDraft } from '@0disoft/typehtml/v3/browser';");
    run('bun', ['build', 'browser.mjs', '--target', 'browser', '--outfile', 'client.js']);
    console.log(run('node', ['probe.mjs', '--v3']));
    console.log(run('node', ['probe.mjs', '--v3', '--forward']));
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
