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
    .replace('name="_bc_csrf"', 'name="_bc_csrf" value="fixture"'));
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
test("joint review replays both engines and holds missing, off and mismatched evidence",async t=>{
  const req=await fixture(t);
  const {root,write,graph,build}=req;
  const html=req.html.replace('name="title"', 'name="title" type="hidden" value="sample"')
    .replace('name="_bc_csrf"', 'name="_bc_csrf" value="fixture"');
  await write(req.file,html);
  const baseline={directory:"a",id:(await buildRevision({root,output:"a",parent:null})).id};
  const current={directory:"b",id:(await buildRevision({root,output:"b",parent:baseline})).id};
  const common={schemaVersion:1,policy:rules,scope:"tasks",atomic:[],history:{known:true,reason:"fixture",active:[]}};
  await write("review.json",{...common,baseline,current});
  const order=JSON.stringify((await prepareReview(root,"review.json")).summary.template);
  const post="POST "+graph.plans.save.url;
  const state=provider=>[{route:"GET /",provider,action:null},{route:post,provider,action:req.mapping[0].persistentId}];
  const observation={...common,revisions:[baseline,current],start:state(baseline.id),target:state(current.id),absent:{start:[],target:[]}};
  const steps=[["GET /",post]];
  await write("single.json",{...observation,steps});
  const options={environment:"ci",context:"review.json",order,current,recovery:{file:"single.json",kind:"single"}};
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
  await write("single.json",{...observation,steps,target:state(current.id).slice(0,1),absent:{start:[],target:[post]}});
  assert.equal((await reviewRelease(req,options)).status,"blocked");
});
