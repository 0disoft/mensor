import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { createPerformanceProject } from "./lib/performance-projects.mjs";

const dirs = process.argv.slice(2, 5);
const candidate = process.argv[5] ? await installed(process.argv[5]) : null;
if (dirs.length !== 3 || process.argv.length > 6) throw new Error("Supply trusted installations of 2.0, 2.3 and 2.4.");
const apps = await Promise.all(dirs.map(installed));
assert.deepEqual(apps.map(a=>a.cli.cliVersion),["2.0.0","2.3.0","2.4.0"]);
const [old,prior,current] = apps;
const root = await mkdtemp(path.join(tmpdir(),"mensor-recovery-consumer-"));
try {
  await createPerformanceProject(root,{features:1,actions:2,modules:1});
  const read = file=>readFile(path.join(root,file),"utf8");
  const write = (file,value)=>writeFile(path.join(root,file),JSON.stringify(value));
  const prefix = "src/features/feature000/";
  const feature = prefix+"feature.mensor.jsonc";
  const source = JSON.parse(await read(feature));
  source.version = 2;
  const revisions = [];
  async function build(app,directory,max) {
    for (const [i,action] of source.actions.entries()) {
      action.persistentId = "act_consumer"+i;
      action.form.documentPath = "/page"+i;
      action.input.schema.properties.count.maximum = max;
      const html = '<form method="post" id="'+action.form.id+'" action="'+action.route.path+'">'+
        '<input type="hidden" name="count" value="'+max+'"><input type="hidden" name="title" value="x">'+
        '<input type="checkbox" name="done" value="on"></form>';
      await writeFile(path.join(root,prefix+action.form.template),html);
    }
    await write(feature,source);
    const {id}=await app.compiler.buildRevision({root,output:directory,parent:revisions.at(-1)??null});
    const ref={directory,id};
    revisions.push(ref);
    return ref;
  }
  const d=await build(old,"d",2), a=await build(old,"a",1);
  const b=await build(prior,"b",1), c=await build(current,"c",1);
  const common={schemaVersion:1,scope:"tasks",policy:old.compiler.rules,atomic:[],
    history:{known:true,reason:"checked",active:[]}};
  await write("review.json",{...common,baseline:d,current:a});
  const original=await old.compiler.prepareReview(root,"review.json");
  const order=JSON.stringify(original.summary.template);
  const expected=original.verify(order);
  assert.deepEqual((await current.compiler.prepareReview(root,"review.json")).verify(order),expected);
  await prior.compiler.packReview(root,"review.json","2.3.pack");
  assert.deepEqual((await current.compiler.preparePackedReview(root,"2.3.pack")).verify(order),expected);
  if (candidate) {
    assert.deepEqual((await candidate.compiler.prepareReview(root,"review.json")).verify(order),expected);
    assert.deepEqual((await candidate.compiler.preparePackedReview(root,"2.3.pack")).verify(order),expected);
  }
  const target=original.summary.start;
  const start=original.summary.target.map(row=>row.action?
    {...row,provider:row.action.endsWith("0")?b.id:c.id}:row);
  const posts=start.filter(row=>row.action).map(row=>row.route);
  const pages=start.filter(row=>!row.action).map(row=>row.route);
  const reports=[];
  for(const [steps,status,code] of [[[posts,pages],"passed",0],[[pages,posts],"failed",1]]) {
    const data={...common,revisions,start,target,absent:{start:[],target:[]},steps};
    assert.ok(current.contract.validateRecoveryV1(data));
    await write("recovery.json",data);
    const report=await current.compiler.checkRecovery(root,"recovery.json");
    reports.push(report);
    assert.equal(report.status,status);
    const result=spawnSync(process.execPath,[current.bin,"recovery-check",".","--recovery","recovery.json","--json"],
      {cwd:root,encoding:"utf8"});
    assert.equal(result.status,code,result.stderr || result.stdout);
    assert.deepEqual(JSON.parse(result.stdout),report);
    if (candidate) {
      assert.deepEqual(await candidate.compiler.checkRecovery(root,"recovery.json"),report);
      const replay = spawnSync(process.execPath,[candidate.bin,"recovery-check",".","--recovery","recovery.json","--json"],
        {cwd:root,encoding:"utf8"});
      assert.equal(replay.status,code,replay.stderr || replay.stdout);
      assert.deepEqual(JSON.parse(replay.stdout),report);
    }
  }
  // Historical 2.5–2.13 consumers predate the optional batch command.
  if (candidate && !/^2\.(?:[0-9]|1[0-3])\./u.test(candidate.cli.cliVersion)) {
    const batch = {...common,revisions,start,target,absent:{start:[],target:[]},
      candidates:[[posts,pages],[pages,posts],[posts,pages]]};
    await write("batch.json",batch);
    const result = await candidate.compiler.checkRecoveryBatch(root,"batch.json");
    assert.ok(candidate.contract.validateRecoveryBatchV1(batch));
    assert.ok(candidate.contract.validateRecoveryBatchReportV1(result));
    assert.deepEqual(result.results,[...reports,reports[0]]);
    const replay = spawnSync(process.execPath,[candidate.bin,"recovery-batch",".","--recovery","batch.json","--json"],
      {cwd:root,encoding:"utf8"});
    assert.equal(replay.status,1,replay.stderr || replay.stdout);
    assert.deepEqual(JSON.parse(replay.stdout),result);
  }
  const manifest=current.contract.parseRuntimeManifestV3(await read("d/manifest.json")).value;
  const register=fn=>Object.fromEntries(manifest.actions.map(action=>[action.id,fn]));
  const runtime=current.runtime.createReferenceRuntime({manifest,handlers:register(ctx=>({kind:"html",body:ctx.actionId})),
    guards:register(()=>({allowed:true}))});
  for(const action of manifest.actions) {
    const post=await runtime.handle(new Request("https://app"+action.path,
      {method:"POST",body:new URLSearchParams({title:"x",count:"2",done:"on"})}));
    assert.equal(post.status,200);
    assert.equal(await post.text(),action.id);
  }
  console.log(process.version,"2.0 orders, 2.3 packs, 2.4 mixed providers, CLI and runtime passed");
} finally { await rm(root,{recursive:true,force:true}); }
