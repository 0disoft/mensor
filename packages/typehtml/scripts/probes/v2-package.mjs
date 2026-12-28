import assert from 'node:assert/strict';
import { v2, v3, v4, defineForm as rootForm } from '@0disoft/typehtml';
import { defineForm as current } from '@0disoft/typehtml/v3';
import { browserTarget as targetV3 } from '@0disoft/typehtml/v3/browser';
import { defineForm as next } from '@0disoft/typehtml/v4';
assert.equal(rootForm, v4.defineForm);
assert.equal(rootForm, next);
assert.equal(current, v3.defineForm);
assert.notEqual(current, rootForm);
assert.equal(v2.defineForm, defineForm);
const purchase = await current({
  format: 'typehtml-form/4', id: 'purchase', retired: [],
  fields: { f17: { name: 'qty', type: 'integer', required: true } },
  actions: { save: { path: '/save', output: 'opaque', executionVersion: '1' } },
});
await assert.rejects(rootForm(purchase.definition));
assert.equal(targetV3(purchase, 'save').protocol, 'typehtml-transport/3');
assert.equal(v3.decode(purchase.plans.save, [{key:'f17',value:'5'}]).value.qty, 5);
import { v2 as portable } from '@0disoft/typehtml/fetch';
import { v2 as browser } from '@0disoft/typehtml/browser';
import { v2 as react } from '@0disoft/typehtml/adapters/react';
import { v2 as svelte } from '@0disoft/typehtml/adapters/svelte';
import { defineForm, createRouter } from '@0disoft/typehtml/v2';
import { inspectV2Html } from '@0disoft/typehtml/doctor';
const definition = {
  format: 'typehtml-form/3',
  id: 'example',
  fields: { n: { type: 'integer', required: true } },
  actions: { send: { path: '/v2', output: 'opaque' } },
};
await assert.rejects(rootForm(definition));
const graph = await defineForm(definition);
assert.equal(graph.digest, (await portable.defineForm(definition)).digest);
assert.equal(graph.digest, (await v2.defineForm(definition)).digest);
const target = browser.browserTarget(graph, 'send');
const origin = 'https://app.test';
const before = await current({ ...purchase.definition, actions: {
  save: { ...purchase.definition.actions.save, patch: true }
}});
const after = await current({ ...before.definition, fields: {
  f17: { ...before.definition.fields.f17, name: 'amount' },
  f18: before.definition.fields.f17,
}, actions: { save: { ...before.definition.actions.save, rules: { verify: ['f18'] }, validationVersion: '2' } } }, before);
const prior = value => ({ graph: before, draft: v3.captureDraft(before, v3.snapshot(before.plans.save, '1', [{key:'f17',value}])) });
const latest = v3.snapshot(after.plans.save,'2',[{key:'f17',value:'1'},{key:'f18',value:'8'}]);
const migrated = v3.reconcileVersions(prior('1'),prior('3'),{graph:after,draft:v3.captureDraft(after,latest)});
assert.equal(migrated.kind,'resolved');
const prepared = v3.resumeDraft(after, migrated).prepare({csrfToken:'token'});
assert.equal(prepared.kind,'patch');
let checked = 0, runs = 0;
const save = v3.createRouter(after, {
  allowedOrigins:[origin],authenticate:()=>({}),csrfToken:()=>'token',authorize:()=>true,
  snapshot:()=>latest, rules:{verify:()=>{checked++;return []}},
  execute:({input,revision})=>{
    assert.equal(input.amount,3);
    assert.equal(input.qty,8);
    assert.equal(revision,'2');
    runs++;
    return {};
  },
  success:()=>({location:'/done'}),
});
const postPatch = patch => save(new Request(origin+after.plans.save.url,{
  method:'POST',headers:{origin},body:new URLSearchParams({
    _bc_csrf:'token',_bc_revision:patch.revision,_bc_patch:JSON.stringify(patch)
  })
}));
assert.equal((await postPatch({...prepared.patch,revision:'1'})).status,409);
assert.equal((await postPatch(prepared.patch)).status,303);
assert.equal(checked,1);
assert.equal(runs,1);
const passes = v3.createRuleCache();
let checks = 0;
const verified = v3.createRouter(after, {
  allowedOrigins:[origin],authenticate:()=>({}),csrfToken:()=>'token',authorize:()=>true,
  snapshot:()=>latest, rules:{verify:()=>{checks++;return []}},
  validationReuse:{cache:passes,deterministic:{verify:{version:'1',mode:'reuse'}},
    context:()=>({scope:'tenant:user',source:migrated})},
  execute:()=>({}),success:()=>({location:'/done'}),
});
for (let i=0;i<3;i++) {
  const res = await verified(new Request(origin+after.plans.save.url,{
    method:'POST',headers:{origin},body:new URLSearchParams({
      _bc_csrf:'token',_bc_revision:'2',_bc_patch:JSON.stringify(prepared.patch)
    })
  }));
  assert.equal(res.status,303);
}
assert.equal(checks,2);
assert.equal(passes.stats().hits,1);
const switched = await current({
  ...purchase.definition,
  fields: {f17:{name:'amount',type:'integer',required:true,maximum:8}},
  actions: {save:{...purchase.definition.actions.save,path:'/v34/save'}},
},purchase);
const approval=JSON.parse(JSON.stringify(await v3.reviewForward(purchase,switched,'save')));
let forwards=0;
const transition=await v3.createTransitionRouter(switched,{
  allowedOrigins:[origin],authenticate:()=>({}),csrfToken:()=>'token',authorize:()=>true,
  execute:({input,plan})=>{assert.equal(input.amount,7);assert.equal(plan,switched.plans.save);forwards++;return {}},
  success:()=>({location:'/ok'}),
},[{source:purchase,approval}]);
const sendOld=value=>transition(new Request(origin+purchase.plans.save.url,{
  method:'POST',headers:{origin,accept:v3.MEDIA},body:new URLSearchParams({_bc_csrf:'token',f17:value})
}));
const rejected=await sendOld('9');
assert.equal(rejected.status,422);
const result=await v3.readResult(rejected,targetV3(purchase,'save'),origin);
assert.deepEqual(result.issues[0].address,[Object.assign(Object.create(null),{field:'f17'})]);
const accepted=await sendOld('7');
assert.equal(accepted.status,200);
assert.equal(accepted.headers.get('TypeHTML-Forward'),approval.digest);
assert.equal(forwards,1);
const router = createRouter(graph, {
  allowedOrigins: [origin],
  authenticate: () => ({}),
  csrfToken: () => 'token',
  authorize: () => true,
  execute: ({ input }) => input.n,
  success: (n) => ({ location: '/done/' + n }),
});
const send = (req) => {
  req.headers.set('Origin', origin);
  return router(req);
};
for (const api of [react, svelte]) {
  const result = await api.submit(target, new URLSearchParams('_bc_csrf=token&n=2'), { send, origin });
  assert.equal(result.location, '/done/2');
}
const report = await inspectV2Html(
  graph,
  '<form method="post" action="' + target.url + '"><input name="_bc_csrf"><input name="n"></form>',
);
assert.deepEqual(report.problems, []);
console.log(graph.digest);
