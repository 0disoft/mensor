import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { reviewReleaseFiles } from "@0disoft/mensor-compiler/migration-v1";
import { runCli } from "../../cli/dist/src/index.js";
import { ReviewFiles } from "../dist/src/release-review.js";

const dirs = ["--baseline-bundle","old","--current-bundle","next"];
const order = ["--verify-order","order.json"];
const retained = ["--retained","older/manifest.json"];
const hash = text => "sha256:"+createHash("sha256").update(text).digest("hex");
const wide = ["red","hidden-choice"], narrow = ["red"];

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(),"mensor-review-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await cp(new URL("../../../fixtures/valid/tiny-tasks/",import.meta.url),root,{recursive:true});
  const read = name => readFile(path.join(root,name),"utf8");
  const write = (name,text) => writeFile(path.join(root,name),text);
  async function cli(...argv) {
    let stdout="",stderr="";
    const code = await runCli({cwd:root,argv,stdout:s=>{stdout+=s;},stderr:s=>{stderr+=s;}});
    return {code,stdout,stderr};
  }
  const feature = "src/features/tasks/feature.mensor.jsonc";
  const project = JSON.parse(await read(feature));
  const original = project.actions[0].id;
  async function bundle(dir,values,offered=values,id=original) {
    const action = project.actions[0];
    action.id = id;
    const choice={kind:"enum",values};
    action.input.schema.properties.title = choice;
    action.input.formCodec.bindings[0] = {name:"title",path:["title"],decode:choice};
    await write(feature,JSON.stringify(project));
    const control = offered ? '<select name="title" required>'+offered.map(v=>'<option value="'+v+'">x</option>').join("")+'</select>'
      : '<input name="title">';
    await write("src/features/tasks/views/index.html",'<form id="create-task" method="post" action="/tasks">'+control+'</form>');
    const result = await cli("bundle","--out",dir,...(dir==="next" ? ["--feature","tasks"] : []));
    assert.equal(result.code,0,result.stderr);
  }
  async function template(...extra) {
    const draft = await cli("rollout",...dirs,...extra,"--order-template");
    assert.equal(draft.code,0,draft.stderr);
    await write("order.json",draft.stdout);
    return JSON.parse(draft.stdout);
  }
  const run = (...extra) => cli("release-review",...dirs,...order,...extra);
  const options = {root,baselineBundle:"old",currentBundle:"next",order:"order.json",
    retained:[{manifest:"older/manifest.json"}]};
  return {root,cli,read,write,bundle,original,template,run,options};
}

test("review preserves the adjacent verdict and the two-release failure, inputs and projected reasons",async t=>{
  const {bundle,template,cli,run,read,options} = await setup(t);
  await bundle("older",wide);
  await bundle("old",wide,narrow);
  await bundle("next",narrow);
  await bundle("free",wide,null);
  await template();
  const common = [...retained,"--retained","free/manifest.json","--full-server","baseline"];
  const adjacent = await cli("compatibility","--baseline","old/manifest.json","--current","next/manifest.json","--json");
  assert.equal(adjacent.code,0);
  const result = await run(...common,"--json");
  assert.equal(result.code,1,result.stdout);
  assert.equal(result.stderr,"");
  assert.deepEqual(await run(...common,"--json"),result);
  assert.doesNotMatch(result.stdout,/hidden-choice|<form|<input|older\/manifest/);
  const {notes,...report} = JSON.parse(result.stdout);
  assert.equal(report.schemaVersion,1);
  assert.equal(report.kind,"release-review");
  assert.equal(report.status,"failed");
  const single = JSON.parse((await cli("rollout",...dirs,...order,"--explain-json")).stdout);
  assert.deepEqual(report.order,single.report);
  assert.deepEqual(notes,single.notes);
  assert.equal(report.order.status,"verified");
  assert.deepEqual(report.retention,JSON.parse((await cli("retention-check",...dirs,...common,"--json")).stdout));
  assert.equal(report.retention.retained[0].current.status,"incompatible");
  assert.equal(report.retention.retained[1].current.status,"unknown");
  assert.equal(report.evidence.order,hash(await read("order.json")));
  for (const [side,dir] of [["baseline","old"],["current","next"]]) {
    assert.deepEqual(report.evidence[side],{manifest:hash(await read(dir+"/manifest.json")),
      index:hash(await read(dir+"/impact.json")),inclusion:dir==="old"?null:hash(await read(dir+"/inclusion.json")),
      declaredFull:side==="baseline"});
  }
  const api = await reviewReleaseFiles({...options,retained:[...options.retained,{manifest:"free/manifest.json"}],fullServers:["baseline"]});
  assert.deepEqual(api,{ok:true,report});
  const human = await run(...common);
  assert.match(human.stdout,/Static checks failed[\s\S]*enum[\s\S]*open-input[\s\S]*TTL/);
  assert.doesNotMatch(human.stdout,/hidden-choice|<form/);
  assert.equal((await run("--retained","free/manifest.json","--json")).code,2);
  const ok = await run("--retained","old/manifest.json");
  assert.equal(ok.code,0);
  assert.match(ok.stdout,/Static checks passed/);
});

test("review returns the single first conflict and never infers an unchecked rollback",async t=>{
  const {bundle,template,run,write} = await setup(t);
  await bundle("older",narrow);
  await bundle("old",wide);
  await bundle("next",narrow);
  const good = await template();
  for (const direction of ["rollback","forward"]) {
    const bad = {...good,[direction]:direction==="rollback" ? good.forward : good.rollback};
    await write("order.json",JSON.stringify(bad));
    const result = await run(...retained,"--json");
    assert.equal(result.code,1);
    const doc = JSON.parse(result.stdout);
    assert.equal(doc.order.conflict.direction,direction);
    assert.equal(doc.order.conflict.step,1);
    assert.equal(doc.retention.status,"compatible");
    assert.ok(doc.notes.some(n=>n.kind==="order" && n.direction==="forward"));
    const human = await run(...retained);
    assert.match(human.stdout,new RegExp(direction+" step 1"));
    assert.match(human.stdout,/for form "create-task"/);
    if (direction==="forward") assert.match(human.stdout,/Rollback not checked/);
  }
});

test("review stops on invalid or missing inputs and never emits a partial verdict",async t=>{
  const {bundle,template,run,cli,write,read,options} = await setup(t);
  await bundle("old",wide);
  await bundle("next",narrow);
  const good = await template();
  for (const bad of [[],[...retained,...order],[...retained,"--explain"],[...retained,"--baseline","old/manifest.json"],
    [...retained,"--order-template"],[...retained,"--verify-orders","order.json"],[...retained,"--full-server","current"]]) {
    const result = await run(...bad,"--json");
    assert.equal(result.code,2);
    assert.equal(JSON.parse(result.stdout).status,"error");
  }
  const missing = await run(...retained,"--json");
  assert.equal(missing.code,3);
  assert.equal(JSON.parse(missing.stdout).failure.code,"path.missing");
  assert.equal((await cli("release-review",...dirs,...retained)).code,2);
  for (const file of ["baseline","current","baselineIndex","currentIndex"]) {
    await write("order.json",JSON.stringify({...good,[file]:"stale"}));
    const invalid = await run(...retained,"--json");
    assert.equal(invalid.code,2);
    assert.match(JSON.parse(invalid.stdout).failure.message,new RegExp(file+" does not match"));
  }
  await write("order.json",'{"secret-input":1,"secret-input":2}');
  const failure = await run(...retained,"--json");
  assert.doesNotMatch(failure.stdout,/secret-input/);
  assert.equal(JSON.parse(failure.stdout).failure.issues[0].code,"jsonc.duplicate_key");
  const notes = [];
  assert.equal((await reviewReleaseFiles({...options,retained:[]},notes)).ok,false);
  assert.deepEqual(notes,[]);
  await write("next/impact.json",await read("old/impact.json"));
  const stale = await run(...retained,"--json");
  assert.match(JSON.parse(stale.stdout).failure.message,/passing impact index/);
});

test("order moves never become implicit historical mappings",async t=>{
  const {bundle,original,template,write,run,read} = await setup(t);
  await bundle("older",narrow);
  await bundle("old",narrow);
  await bundle("next",narrow,narrow,"tasks.after");
  const mapping = JSON.stringify({schemaVersion:1,renames:[{from:["tasks",original],to:["tasks","tasks.after"]}]});
  await write("moves.json",mapping);
  const moves = ["--renames","moves.json"];
  await template(...moves);
  const first = await run(...moves,...retained,"--json");
  assert.equal(first.code,1);
  const report = JSON.parse(first.stdout);
  assert.equal(report.order.status,"verified");
  assert.equal(report.evidence.renames,hash(mapping));
  assert.equal(report.evidence.retained[0].currentRenames,null);
  assert.equal(report.retention.retained[0].current.notes[0].code,"wrong-action");
  const second = await run(...moves,...retained,"--retained-renames","1:current:moves.json","--json");
  assert.equal(second.code,0,second.stdout);
  assert.deepEqual(JSON.parse(second.stdout).evidence.retained,[{manifest:hash(await read("older/manifest.json")),
    baselineRenames:null,currentRenames:hash(mapping)}]);
});

test("review reuses bytes within one call and applies the stricter role limit",async t=>{
  const {root,write} = await setup(t);
  const files = new ReviewFiles();
  await write("shared","original");
  assert.equal(await files.read(root,"shared",32),"original");
  await write("shared","changed");
  assert.equal(await files.read(root,"shared",32),"original");
  await assert.rejects(files.read(root,"shared",7),{code:"file.size_limit_exceeded"});
  assert.equal(await new ReviewFiles().read(root,"shared",32),"changed");
});

test("manual and blocked plans keep their independent retention findings and exit priority",async t=>{
  for (const [offered,state,exit] of [[null,"manual",2],[wide,"blocked",1]]) {
    const {bundle,write,cli,run} = await setup(t);
    await bundle("older",narrow);
    await bundle("old",narrow);
    await bundle("next",narrow,offered);
    const plan = JSON.parse((await cli("rollout",...dirs,"--json")).stdout);
    assert.equal(plan.status,state);
    const {schemaVersion,baseline,current,baselineIndex,currentIndex} = plan;
    await write("order.json",JSON.stringify({schemaVersion,baseline,current,baselineIndex,currentIndex,forward:[],rollback:[]}));
    const result = await run(...retained,"--json");
    assert.equal(result.code,exit,result.stdout);
    const doc = JSON.parse(result.stdout);
    assert.equal(doc.status,exit===1?"failed":"manual");
    assert.equal(doc.order.status,state);
    assert.deepEqual(doc.order.findings,plan.findings);
    assert.equal(doc.retention.status,"compatible");
    assert.equal(doc.order.conflict,null);
    assert.doesNotMatch((await run(...retained)).stdout,/Static checks passed|hidden-choice/);
  }
});

test("unconfirmed POST coverage stays unknown unless a complete inventory is declared",async t=>{
  const {bundle,read,write,template,run} = await setup(t);
  await bundle("old",narrow);
  await bundle("next",narrow);
  await bundle("older",narrow);
  const text = await read("older/manifest.json");
  await write("moved.json",text.replaceAll("/tasks","/former"));
  await template();
  const extra = ["--retained","moved.json"];
  const unclear = await run(...extra,"--json");
  assert.equal(unclear.code,2);
  const first = JSON.parse(unclear.stdout);
  assert.equal(first.status,"manual");
  assert.equal(first.order.status,"verified");
  assert.deepEqual(first.retention.retained[0].current.unconfirmedPaths,["/former"]);
  const failed = await run(...extra,"--full-server","baseline","--json");
  assert.equal(failed.code,1);
  const report = JSON.parse(failed.stdout);
  assert.equal(report.status,"failed");
  assert.equal(report.retention.retained[0].baseline.status,"incompatible");
  assert.equal(report.retention.retained[0].current.status,"unknown");
  const invalid = await run(...extra,"--full-server","current","--json");
  assert.equal(invalid.code,2);
  assert.match(JSON.parse(invalid.stdout).failure.message,/partial selection/);
});

test("review keeps the failing role when hiding parser keys and schema paths",async t=>{
  const {bundle,template,run,read,write} = await setup(t);
  await bundle("old",wide);
  await bundle("next",narrow);
  await bundle("older",narrow);
  await template();
  for (const [path,role] of [["order.json",/Selected order/],["older/manifest.json",/Retained manifest 1/],
    ["old/manifest.json",/Baseline.*manifest/i],["next/impact.json",/Current.*index/i]]) {
    const text = await read(path);
    await write(path,'{"private-field":1,"private-field":2}');
    const result = await run(...retained,"--json");
    assert.equal(result.code,2);
    assert.doesNotMatch(result.stdout,/private-field/);
    const {failure} = JSON.parse(result.stdout);
    assert.match(failure.message,role);
    assert.equal(failure.issues[0].code,"jsonc.duplicate_key");
    assert.ok(failure.issues[0].offset>0);
    await write(path,text);
  }
});

test("a manual plan never buries confirmed failures from a previous page",async t=>{
  const {bundle,write,cli,run} = await setup(t);
  await bundle("older",wide);
  await bundle("old",wide,null);
  await bundle("next",narrow);
  const plan = JSON.parse((await cli("rollout",...dirs,"--json")).stdout);
  assert.equal(plan.status,"manual");
  const {schemaVersion,baseline,current,baselineIndex,currentIndex} = plan;
  await write("order.json",JSON.stringify({schemaVersion,baseline,current,baselineIndex,currentIndex,forward:[],rollback:[]}));
  const human = await run(...retained);
  assert.equal(human.code,1);
  assert.match(human.stdout,/Order manual[\s\S]*Confirmed retained failures[\s\S]*enum[\s\S]*Order findings[\s\S]*TTL/);
  const json = await run(...retained,"--json");
  assert.equal(json.code,1);
  assert.equal(JSON.parse(json.stdout).status,"failed");
});

test("mixed recovery preserves open tabs, reports the POST supplier and never writes deployment state",async t=>{
  const { recoveryFixture }=await import("./recovery-fixture.mjs");
  const {a,b,c,d,routes,state,input,run,root,cli}=await recoveryFixture(t);
  const [page,first,second]=routes;
  const normal=await run(input);
  assert.equal(normal.status,"passed");
  assert.deepEqual(await cli(),{code:0,report:normal});
  const unsafe=await run({...input,steps:[[page],[first],[second]]});
  assert.equal(unsafe.status,"failed");
  assert.equal(unsafe.conflict.step,1);
  assert.equal(unsafe.conflict.opened,1);
  assert.equal(unsafe.conflict.page.provider,d);
  assert.equal(unsafe.conflict.provider,b);
  assert.equal(unsafe.conflict.route,first);
  assert.equal(unsafe.conflict.field,"count");
  assert.deepEqual(unsafe.unchecked,{from:2,through:3});
  assert.equal(unsafe.contextId,normal.contextId);
  assert.notEqual(unsafe.orderId,normal.orderId);
  const reverse={...input,start:state([a,d,d]),target:state([a,b,c]),steps:[[first],[second]]};
  assert.equal((await run(reverse)).status,"passed");
  const past=await run({...reverse,history:{...input.history,active:state([d])}});
  assert.equal(past.status,"failed");
  assert.equal(past.conflict.opened,"history");
  assert.equal(past.conflict.page.provider,d);
  assert.equal(past.conflict.provider,b);
  assert.equal(JSON.stringify(past).includes("private-value"),false);
  const pathName=path.join(root,"recovery.json");
  const before=await readFile(pathName);
  assert.deepEqual(await cli(),{code:1,report:past});
  assert.deepEqual(await readFile(pathName),before);
  assert.equal((await cli("--out","invalid")).code,2);
  const stillOpen=await run({...reverse,start:state([d,d,d]),steps:[[page],[first],[second]]});
  assert.equal(stillOpen.conflict.step,2);
  assert.equal(stillOpen.conflict.opened,0);
  assert.equal(stillOpen.checked[1].activePages,2);
});

test("unknown recovery ownership stays manual, confirmed missing POST fails, contradictory claims are invalid",async t=>{
  const { recoveryFixture }=await import("./recovery-fixture.mjs");
  const {routes,input,run,cli}=await recoveryFixture(t);
  const start=input.start.filter(row=>row.route!==routes[1]);
  const unknown=await run({...input,start});
  assert.equal(unknown.status,"manual");
  assert.ok(unknown.findings.some(f=>f.reason==="unknown-start"&&f.route===routes[1]));
  assert.deepEqual(await cli(),{code:2,report:unknown});
  const absent=await run({...input,start,absent:{start:[routes[1]],target:[]}});
  assert.equal(absent.status,"failed");
  assert.equal(absent.conflict.reason,"missing-post");
  assert.equal(absent.conflict.step,0);
  assert.equal(absent.conflict.provider,null);
  const history={...input.history,known:false};
  assert.equal((await run({...input,history})).status,"manual");
  assert.equal((await run({...input,history,steps:[...input.steps].reverse()})).status,"failed");
  await assert.rejects(run({...input,start:[...input.start,input.start[0]]}),/two providers/);
  await assert.rejects(run({...input,start:input.start.map((row,i)=>i===1?{...row,action:"act_88888888"}:row)}),/not offered/);
  assert.equal((await cli()).code,2);
  assert.equal((await run({...input,revisions:input.revisions.filter((_,i)=>i!==1),start:input.start.map((r,i)=>i?r:{...r,provider:input.start[1].provider})})).status,"manual");
});
