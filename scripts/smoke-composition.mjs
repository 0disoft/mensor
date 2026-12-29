import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { installed } from "./lib/installed-consumer.mjs";
import { createPerformanceProject } from "./lib/performance-projects.mjs";

const [oldDir, priorDir, currentDir] = process.argv.slice(2);
if (!oldDir || !priorDir || !currentDir) throw new Error("Supply trusted installations of 2.0, 2.1 and 2.2.");
const current = await installed(currentDir);
assert.equal(current.cli.cliVersion,"2.2.0");
for (const [version, dir] of [["2.0.0",oldDir],["2.1.0",priorDir],["2.2.0",currentDir]]) {
  const source = await installed(dir);
  assert.equal(source.cli.cliVersion,version);
  const root = await mkdtemp(path.join(tmpdir(),"mensor-parts-"));
  try {
    await createPerformanceProject(root,{features:2,actions:1,modules:2});
    const read = file => readFile(path.join(root,file),"utf8");
    const write = (file,value) => writeFile(path.join(root,file),JSON.stringify(value));
    const features = ["feature000","feature001"];
    for (const feature of features) {
      const file = "src/features/"+feature+"/feature.mensor.jsonc";
      const contract = JSON.parse(await read(file));
      contract.version = 2;
      contract.actions[0].persistentId = "act_"+feature;
      contract.actions[0].form.documentPath = "/"+feature;
      await write(file,contract);
    }
    async function build(directory,parent,features) {
      const result = await source.compiler.buildRevision({root,output:directory,parent,features});
      return {directory,id:result.id};
    }
    const baseline = await build("base",null);
    const entire = await build("full",baseline);
    const { inventoryId } = JSON.parse(await read("full/release.json"));
    const parts = [];
    for (const feature of features) parts.push(await build(feature,baseline,[feature]));
    await write("parts.json",{schemaVersion:1,inventoryId,parts});
    const report = await current.compiler.composeRevisions(root,"parts.json");
    assert.equal(report.status,"complete");
    assert.equal(report.releaseId,entire.id);
    const result = spawnSync(process.execPath,[current.bin,"compose",".","--parts","parts.json","--out","union","--json"],
      {cwd:root,encoding:"utf8"});
    assert.equal(result.status,0,result.stderr || result.stdout);
    assert.deepEqual(JSON.parse(result.stdout),report);
    const context = current => write("review.json",{schemaVersion:1,baseline,current,scope:"both",atomic:[],
      policy:source.compiler.rules,history:{known:true,active:[],reason:"checked"}});
    await context(entire);
    const original = await source.compiler.prepareReview(root,"review.json");
    const control = path.join(root,"control");
    await cp(path.join(root,"base"),path.join(control,"base"),{recursive:true});
    await cp(path.join(root,"full"),path.join(control,"union"),{recursive:true});
    await context({directory:"union",id:entire.id});
    await cp(path.join(root,"review.json"),path.join(control,"review.json"));
    const full = await source.compiler.prepareReview(control,"review.json");
    const order = JSON.stringify(full.summary.template);
    await context({directory:"union",id:report.releaseId});
    const replay = await source.compiler.prepareReview(root,"review.json");
    assert.throws(()=>replay.verify(JSON.stringify(original.summary.template)),/contextId/);
    assert.deepEqual(replay.summary.target,report.state);
    assert.deepEqual(replay.summary,full.summary);
    assert.deepEqual(replay.verify(order),full.verify(order));
    assert.deepEqual((await current.compiler.prepareReview(root,"review.json")).verify(order),full.verify(order));
    const manifest = source.contract.parseRuntimeManifestV3(await read("union/manifest.json")).value;
    const registry = fn => Object.fromEntries(manifest.actions.map(a=>[a.id,fn]));
    const runtime = source.runtime.createReferenceRuntime({manifest,
      handlers:registry(ctx=>({kind:"html",body:ctx.actionId})),guards:registry(()=>({allowed:true}))});
    for (const feature of features) {
      const response = await runtime.handle(new Request("https://app/"+feature+"/create0",
        {method:"POST",body:new URLSearchParams({title:"x",count:"1",done:"on"})}));
      assert.equal(response.status,200);
      assert.equal(await response.text(),"act_"+feature);
    }
    console.log(process.version,version,"composition, order replay and runtime passed");
  } finally { await rm(root,{recursive:true,force:true}); }
}
