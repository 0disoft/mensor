import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

// Both arguments are trusted offline installations of the four public packages.
const [oldDir, currentDir] = process.argv.slice(2);
if (!oldDir || !currentDir) throw new Error("Provide the 2.0 and candidate consumer directories.");
async function installed(dir) {
  const folder = name => path.resolve(dir, "node_modules/@0disoft/mensor-" + name);
  const metadata = async name => JSON.parse(await readFile(path.join(folder(name),"package.json"),"utf8"));
  const load = async name => import(pathToFileURL(path.join(folder(name),(await metadata(name)).exports["."].import)));
  const cli = await load("cli");
  return { compiler: await load("compiler"), runtime: await load("reference-runtime"),
    contract: await load("contract"), cli, bin: path.join(folder("cli"), (await metadata("cli")).bin.mensor) };
}
const pinned = await installed(oldDir), current = await installed(currentDir);
assert.equal(pinned.cli.cliVersion, "2.0.0");
assert.equal(current.cli.cliVersion, "2.1.0");
const root = await mkdtemp(path.join(tmpdir(),"mensor-consumer-"));
try {
  await cp(new URL("../fixtures/valid/tiny-tasks/",import.meta.url),root,{recursive:true});
  const write = (file,value) => writeFile(path.join(root,file),JSON.stringify(value));
  const read = file => readFile(path.join(root,file),"utf8");
  const feature = "src/features/tasks/feature.mensor.jsonc";
  const source = JSON.parse(await read(feature));
  source.version = 2;
  const id = "act_consumer1";
  source.actions[0].persistentId = id;
  async function build(api,directory,parent) {
    source.actions[0].id = directory;
    await write(feature,source);
    const result = await api.compiler.buildRevision({root, output:directory, parent});
    return {directory,id:result.id};
  }
  const first = await build(pinned,"first",null);
  const second = await build(pinned,"second",first);
  const context = (baseline,current) => write("review.json",{schemaVersion:1,baseline,current,
    policy:pinned.compiler.rules,atomic:[],scope:"tasks",history:{known:true,reason:"checked",active:[]}});
  await context(first,second);
  const old = await pinned.compiler.prepareReview(root,"review.json");
  const order = JSON.stringify(old.summary.template);
  const replay = await current.compiler.prepareReview(root,"review.json");
  assert.deepEqual(replay.verify(order),old.verify(order));
  const manifest = current.contract.parseRuntimeManifestV3(await read("second/manifest.json")).value;
  const runtime = current.runtime.createReferenceRuntime({manifest,
    handlers:{[id]:ctx=>({kind:"html",body:ctx.input.title})},guards:{[id]:()=>({allowed:true})}});
  const post = await runtime.handle(new Request("https://app/tasks",{method:"POST",body:new URLSearchParams({title:"ok"})}));
  assert.equal(post.status,200);
  assert.equal(await post.text(),"ok");
  const third = await build(current,"third",second);
  await context(second,third);
  const mixed = await current.compiler.prepareReview(root,"review.json");
  assert.throws(()=>mixed.verify(order));
  assert.equal(mixed.verify(JSON.stringify(mixed.summary.template)).status,old.verify(order).status);
  const left = await read("second/impact.json"), right = await read("third/impact.json");
  assert.equal(current.compiler.traceImpact(left,right).schemaVersion,2);
  assert.deepEqual(current.compiler.compareEvidence(JSON.stringify(JSON.parse(left).snapshot),
    JSON.stringify(JSON.parse(right).snapshot)).moves.map(e=>e.persistentId),[id]);
  await write("lineage.json",{schemaVersion:1,chain:[first,second,third],merges:[]});
  const report = await current.compiler.analyzeHistory(root,"lineage.json");
  assert.equal(report.status,"manual");
  assert.deepEqual(report.events.map(e=>e.kind),["move","move"]);
  const cli = spawnSync(process.execPath,[current.bin,"history",".","--lineage","lineage.json","--json"],{cwd:root,encoding:"utf8"});
  assert.equal(cli.status,2,cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout),report);
  console.log(process.version,"2.0 order replay, runtime, mixed releases and CLI/SDK history passed");
} finally { await rm(root,{recursive:true,force:true}); }
