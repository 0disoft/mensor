import test from "node:test";
import assert from "node:assert/strict";
import { cp, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineForm,doctor } from "@0disoft/typehtml/v4";
import { checkProject } from "@0disoft/mensor-compiler";
import { createLink,inspectProject } from "../dist/index.js";

export async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),"mensor-link-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await cp(new URL("../../../examples/dogfood-tasks/",import.meta.url),root,{recursive:true});
  const definition={format:"typehtml-form/5",id:"tasks",retired:[],
    fields:{title:{name:"title",type:"string",required:true,minLength:1,maxLength:120}},
    actions:{save:{path:"/tasks",executionVersion:"1",output:"opaque"}}};
  const graph=await defineForm(definition);
  const mapping=[{persistentId:"act_00000001",actionId:"save"}];
  const write=(file,v)=>writeFile(join(root,file),typeof v==="string"?v:JSON.stringify(v));
  const f="src/features/tasks/feature.mensor.jsonc";
  const source=JSON.parse(await readFile(join(root,f),"utf8"));
  source.version=2;
  source.actions[0].persistentId=mapping[0].persistentId;
  source.actions[0].route.path=graph.plans.save.url;
  source.actions[0].form.documentPath="/";
  const input=source.actions[0].input;
  input.schema.properties.csrf={kind:"string"};
  input.schema.required.push("csrf");
  input.formCodec.bindings.push({name:"_bc_csrf",path:["csrf"],decode:{kind:"text",trim:false,empty:"reject"}});
  await write(f,source);
  const html='<form id="create-task" method="post" action="'+graph.plans.save.url+'"><input name="title" required maxlength="120"><input name="_bc_csrf" type="hidden"></form>';
  const file="src/features/tasks/views/index.html";
  await write(file,html);
  await write("input.json",{format:"mensor-typehtml-input/1",definition,mapping,build:"test"});
  return {root,graph,mapping,build:"test",artifact:JSON.stringify(createLink(graph,"test",mapping)),file,html,write};
}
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
  assert.equal((await changes(req,replaced,history)).status,"manual");
  await assert.rejects(changes(req,req,{...history,current:baseline}),/endpoints/);
});
