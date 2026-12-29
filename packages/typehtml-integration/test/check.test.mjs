import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineForm,doctor } from "@0disoft/typehtml/v4";
import { checkProject } from "@0disoft/mensor-compiler";
import { createLink,inspectProject } from "../dist/index.js";

import {fixture} from "./fixture.mjs";
test("installed public analysis and Doctor outputs survive the optional command",async t=>{
  const request=await fixture(t);
  const {root,graph,file,html,write}=request;
  const cli=(...args)=>execFileSync(process.execPath,[fileURLToPath(new URL("../cli.mjs",import.meta.url)),args[0],root,"input.json",...args.slice(1)],{encoding:"utf8"});
  const link=cli("link");
  assert.deepEqual(JSON.parse(link),JSON.parse(request.artifact));
  await write("link.json",link);
  const result=JSON.parse(cli("check","link.json"));
  assert.equal(result.status,"checked");
  assert.deepEqual(result.mensor,await checkProject({root}));
  assert.deepEqual(result.typehtml,[{file,report:await doctor(graph,html)}]);
  const changed=html.replace('name="title"','name="extra"');
  await write(file,changed);
  const errors=await inspectProject(request);
  assert.equal(errors.status,"blocked");
  assert.deepEqual(errors.mensor,await checkProject({root}));
  assert.deepEqual(errors.typehtml[0].report,await doctor(graph,changed));
  assert.ok(errors.typehtml[0].report.problems.length);
  assert.ok(errors.mensor.diagnostics.length);
  const raw=errors.typehtml[0].report;
  assert.equal(errors.typehtmlDiagnostics.length,raw.problems.length+raw.findings.length);
  for (const item of errors.typehtmlDiagnostics) {
    assert.equal(item.file,file);
    assert.equal(item.code,item.stream==="problems"?raw.problems[item.index]:raw.findings[item.index].code);
  }
  assert.equal(errors.diagnostics.reduce((n,row)=>n+row.count,0),errors.mensor.diagnostics.length);
});

import {buildRevision} from "@0disoft/mensor-compiler";
import {changes} from "../dist/index.js";
test("lineage requires pinned endpoints and never infers identity by name",async t=>{
  const req=await fixture(t);
  const {root,write,graph,build}=req;
  const mapping=[{actionId:"save",persistentId:"act_00000002"}];
  const replaced={...req,mapping,artifact:JSON.stringify(createLink(graph,build,mapping))};
  const missing=await changes(req,replaced);
  assert.equal(missing.status,"manual");
  assert.equal(missing.rows[0].kind,"name-reuse");
  assert.equal(missing.retired.length,1);
  await write(req.file, req.html.replace('name="title"', 'name="title" type="hidden" value="sample"')
    .replace('name="_bc_csrf" type="hidden">', 'name="_bc_csrf" type="hidden" value="fixture">'));
  const baseline={directory:"old",id:(await buildRevision({root,output:"old",parent:null})).id};
  const current={directory:"now",id:(await buildRevision({root,output:"now",parent:baseline})).id};
  const file="chain.json";
  await write(file,{schemaVersion:1,chain:[baseline,current],merges:[]});
  const history={root,file,baseline,current};
  const out=await changes(req,req,history);
  assert.equal(out.status,"linked",JSON.stringify(out.lineage));
  assert.deepEqual(out.impact.affected,[]);
  assert.equal(out.handlers[0].fileChanged,false);
  assert.equal(out.handlers[0].contentChanged,false);
  assert.deepEqual(out.rows[0].fieldChanges.renamed,[]);
  assert.equal((await changes(req,replaced,history)).status,"manual");
  await assert.rejects(changes(req,req,{...history,current:baseline}),/endpoints/);
});

import {createInspector} from "../dist/index.js";
test("warm checks isolate returned data and still verify bytes, mapping and environment",async t=>{
  const request=await fixture(t);
  const warm=createInspector("ci");
  const result=await warm(request);
  result.typehtml[0].report.problems.push("mutated");
  assert.deepEqual(await warm(request),await inspectProject(request,"ci"));
  assert.notEqual((await warm(request)).evidence.environment,(await inspectProject(request)).evidence.environment);
  await assert.rejects(warm({...request,build:"stale"}));
  await request.write(request.file,request.html.replace('name="title"','name="bad"'));
  const changed=await warm(request);
  assert.equal(changed.status,"blocked");
  assert.deepEqual(changed,await inspectProject(request,"ci"));
});

import {prepareReview,rules} from "@0disoft/mensor-compiler";
import {reviewRelease} from "../dist/index.js";
async function releaseFixture(t,edit=false) {
  const req=await fixture(t,edit);
  const {root,write,graph,build}=req;
  const html=req.html.replace('name="title"', 'name="title" type="hidden" value="sample"')
    .replace('name="_bc_csrf" type="hidden">', 'name="_bc_csrf" type="hidden" value="fixture">');
  await write(req.file,html);
  const baseline={directory:"a",id:(await buildRevision({root,output:"a",parent:null})).id};
  const current={directory:"b",id:(await buildRevision({root,output:"b",parent:baseline})).id};
  const common={schemaVersion:1,policy:rules,scope:"tasks",atomic:[],history:{known:true,reason:"fixture",active:[]}};
  await write("review.json",{...common,baseline,current});
  const order=JSON.stringify((await prepareReview(root,"review.json")).summary.template);
  const posts=req.mapping.map(m=>({route:"POST "+graph.plans[m.actionId].url,action:m.persistentId}));
  const state=provider=>[{route:"GET /",provider,action:null},...posts.map(row=>({...row,provider}))];
  const observation={...common,revisions:[baseline,current],start:state(baseline.id),target:state(current.id),absent:{start:[],target:[]}};
  const steps=[["GET /",...posts.map(row=>row.route)]];
  await write("single.json",{...observation,steps});
  const options={environment:"ci",context:"review.json",order,current,recovery:{file:"single.json",kind:"single"}};
  const baselineLink={graph,build:"prior",mapping:req.mapping,
    artifact:JSON.stringify(createLink(graph,"prior",req.mapping))};
  return {req,options,baselineLink,html,observation,steps,baseline};
}

test("joint review replays both engines and holds missing, off and mismatched evidence",async t=>{
  const {req,options,baselineLink,html,observation,steps,baseline}=await releaseFixture(t);
  const {write,graph,build}=req;
  const {current}=options;
  const post="POST "+graph.plans.save.url;
  const missing=await reviewRelease(req,options);
  assert.equal(missing.status,"hold");
  assert.deepEqual(missing.reasons,["missing-verification"]);
  await write("other.json",{...observation,steps,scope:"other"});
  const other=await reviewRelease(req,{...options,recovery:{kind:"single",file:"other.json"}});
  assert.ok(other.reasons.includes("foreign-recovery"));
  await write("other.json",{...observation,steps,atomic:[["GET /",post]]});
  const mixedPolicy=await reviewRelease(req,{...options,recovery:{kind:"single",file:"other.json"}});
  assert.ok(mixedPolicy.reasons.includes("foreign-recovery"));
  const verification={format:"typehtml-verify/8",environment:"ci",build,extensions:{},drafts:[],
    evidence:[{format:"typehtml-evidence/3",build,environment:"ci",contract:graph.digest,
      action:"save",actionDigest:graph.plans.save.digest,extensions:{},kind:"template",html}]};
  const scoped={...options,verification,policy:"by-action",baselineLink};
  const passed=await reviewRelease(req,scoped);
  assert.equal(passed.status,"checks-passed",JSON.stringify(passed.reasons));
  assert.deepEqual(passed.scope,{templates:["save"],edits:[],editRecovery:"not-applicable"});
  assert.deepEqual(passed.reasons,[]);
  assert.equal((await reviewRelease(req,{...scoped,verification:{...verification,recovery:{mode:"off"}}})).status,"hold");
  assert.equal((await reviewRelease(req,{...scoped,baselineLink:undefined})).status,"hold");
  await assert.rejects(reviewRelease(req,{...scoped,policy:"skip"}),TypeError);
  const swapped=[{actionId:"save",persistentId:"act_11111111"}];
  const foreignLink={...baselineLink,mapping:swapped,artifact:JSON.stringify(createLink(graph,baselineLink.build,swapped))};
  const reused=await reviewRelease(req,{...scoped,baselineLink:foreignLink});
  assert.equal(reused.status,"hold");
  assert.ok(reused.reasons.includes("foreign-baseline"));
  const off=await reviewRelease(req,{...options,verification});
  assert.equal(off.status,"hold");
  assert.deepEqual(off.reasons,["edit-off"]);
  assert.equal(off.preflight.scope,"structural-preflight");
  const absent=await reviewRelease(req,{...options,verification:{...verification,evidence:[]}});
  assert.equal(absent.status,"hold");
  assert.deepEqual(absent.reasons,["missing-action-evidence"]);
  const different=await reviewRelease(req,{...options,verification:{...verification,
    evidence:[{...verification.evidence[0],html:html+"<!-- changed -->"}]}});
  assert.equal(different.status,"hold");
  assert.ok(different.reasons.includes("foreign-template"));
  await assert.rejects(reviewRelease(req,{...options,verification:{...verification,format:"typehtml-verify/7"}}),TypeError);
  const foreign=await reviewRelease(req,{...options,verification:{...verification,build:"old"}});
  assert.deepEqual(foreign.reasons,["foreign-build"]);
  await write("batch.json",{...observation,candidates:[steps,[]]});
  const mixed=await reviewRelease(req,{...options,verification,recovery:{file:"batch.json",kind:"batch"}});
  assert.equal(mixed.status,"hold");
  assert.deepEqual(mixed.recovery.map(row=>row.status),["passed","invalid"]);
  await assert.rejects(reviewRelease(req,{...options,order:"{}"}));
  await assert.rejects(reviewRelease(req,{...options,current:baseline}));
  await write("single.json",{...observation,steps,target:observation.target.slice(0,1),absent:{start:[],target:[post]}});
  assert.equal((await reviewRelease(req,options)).status,"blocked");
  assert.equal((await reviewRelease(req,scoped)).status,"blocked");
});

import {snapshot,patchEnvelope,applyPatch,reviewEditTransition,collectRecoveryEvidence} from "@0disoft/typehtml/v4";
for (const mode of [true,"mixed"]) test((mode==="mixed"?"mixed":"edit")+" approval requires a bound baseline, commit replay and required recovery",async t=>{
  const {req,options,baselineLink,html}=await releaseFixture(t,mode);
  const {definition,graph,build}=req;
  const plan=graph.plans.save;
  const base=snapshot(plan,{documentId:"doc",epoch:"epoch"},[{key:"title",value:"old"}]);
  const patch=patchEnvelope(plan,base,"batch",[{opId:"update",reads:["title"],dependsOn:[],
    change:{op:"set",name:"title",values:["new"]}}]);
  const approval=await reviewEditTransition(baselineLink,{build,graph},"save");
  const policy={baseline:{build:baselineLink.build,definition},retention:2,fixtures:[{base,patch,approval}]};
  const environment=options.environment;
  const evidence=await collectRecoveryEvidence(graph,{environment,build,policy});
  const verification={format:"typehtml-verify/8",environment,build,extensions:{},drafts:[],
    evidence:[{format:"typehtml-evidence/3",build,environment,contract:graph.digest,action:"save",
      actionDigest:plan.digest,extensions:{},kind:"commit",receipt:{format:"typehtml-receipt/4",commit:1,patch},
      floor:0,base,saved:{...applyPatch(plan,base,patch),commit:1}}]};
  const scoped={...options,policy:"by-action",baselineLink};
  if (mode==="mixed") {
    const incomplete=await reviewRelease(req,{...scoped,verification:{...verification,recovery:{mode:"required",policy,evidence}}});
    assert.equal(incomplete.status,"hold",JSON.stringify(incomplete.reasons));
    assert.ok(incomplete.reasons.includes("missing-action-evidence"));
    verification.evidence.push({format:"typehtml-evidence/3",build,environment,contract:graph.digest,
      action:"preview",actionDigest:graph.plans.preview.digest,extensions:{},kind:"template",html});
  }
  const check=(recovery)=>reviewRelease(req,{...scoped,verification:{...verification,recovery}});
  const required={mode:"required",policy,evidence};
  const unchanged=await reviewRelease(req,{...options,verification:{...verification,recovery:required}});
  assert.equal(unchanged.status,"hold");
  assert.ok(unchanged.reasons.includes("static-manual"));
  const badCommit=structuredClone(verification);
  badCommit.evidence[0].saved.commit=2;
  await assert.rejects(reviewRelease(req,{...scoped,verification:{...badCommit,recovery:required}}),/state mismatch/);
  const result=await check(required);
  assert.equal(result.status,"checks-passed",JSON.stringify([result.reasons,result.check.reasons,result.check.mensor.diagnostics]));
  assert.equal(result.check.status,"manual");
  assert.deepEqual(result.scope,{templates:mode==="mixed"?["preview"]:[],edits:["save"],editRecovery:"required"});
  assert.equal(result.preflight.recovery.checked,evidence.length);
  assert.ok(evidence.length>0);
  for (const recovery of [{mode:"off"},{...required,mode:"observe"},{...required,evidence:evidence.slice(1)}])
    assert.equal((await check(recovery)).status,"hold");
  const mismatch=await check({...required,evidence:[{...evidence[0],commits:99},...evidence.slice(1)]});
  assert.equal(mismatch.status,"blocked");
  assert.ok(mismatch.reasons.includes("edit-block"));
  const other={...baselineLink,build:"other",artifact:JSON.stringify(createLink(graph,"other",req.mapping))};
  const stale=await reviewRelease(req,{...scoped,baselineLink:other,verification:{...verification,recovery:required}});
  assert.equal(stale.status,"hold");
  assert.ok(stale.reasons.includes("foreign-edit-baseline"));
});
