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
