import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {hash} from "@0disoft/typehtml/v4";
import {buildRevision,observeProviders,observeProvidersWithin} from "@0disoft/mensor-compiler";

const baseline=JSON.parse(readFileSync("order.json","utf8"));
const action=baseline.features[0].actions[0];
baseline.features=Array.from({length:100},(_,i)=>({id:"feature"+i,version:3,actions:[{
  ...action,atomicGroup:"group"+i,persistentId:"act_"+String(i).padStart(8,"0"),
  formId:"form"+i,path:"/orders/"+i,fields:[{...action.fields[0],id:"qty"+i}]
}]}));
const source={...baseline,generation:2};
const {providers:{slots}}=await buildRevision(source,baseline);
const bindings=await Promise.all(slots.map(async({action,role,side})=>({
  action,role,side,provider:"shop",storage:null,authority:await hash([action,role,side]),
  recovery:await hash([action,role,side,"restore"])
})));
const {providers,marker:{order:{forward}}}=await buildRevision(source,baseline,{schemaVersion:1,bindings,dependencies:[]});
assert.equal(forward.length,100);
const expected=await observeProviders(providers,forward,async row=>[row]);
assert.equal(expected.routes.length,600);
async function sample(wait){
  let probeMs=0,calls=0;
  const start=performance.now();
  const result=await observeProvidersWithin(providers,forward,async (row,signal)=>{
    const begin=performance.now();
    calls++;
    if(wait) await delay(1,undefined,{signal});
    probeMs+=performance.now()-begin;
    return [row];
  },{timeoutMs:60000});
  const elapsed=performance.now()-start;
  assert.equal(result.status,"complete");
  assert.deepEqual(result.proof,expected);
  assert.equal(calls,600);
  return {internalMs:elapsed-probeMs,probeMs,elapsed};
}
await sample(false);
const runs=[];
for(let i=0;i<30;i++) runs.push(await sample(false));
const times=runs.map(r=>r.internalMs).sort((a,b)=>a-b);
console.log(JSON.stringify({node:process.version,groups:100,routes:600,samples:runs.length,
  internalMedianMs:(times[14]+times[15])/2,internalP95Ms:times[28],delayed:await sample(true)}));
