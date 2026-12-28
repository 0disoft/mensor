import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkProject, createIncrementalChecker } from "@0disoft/mensor-compiler/migration-v1";
import { runCli } from "../../cli/dist/src/index.js";
import { createPerformanceProject, scenarios } from "../../../scripts/lib/performance-projects.mjs";

async function workspace(t, fixture = "tiny-tasks") {
  const base = await mkdtemp(path.join(tmpdir(), "mensor-reuse-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, "app");
  if (typeof fixture === "string") {
    await cp(new URL("../../../fixtures/valid/" + fixture + "/", import.meta.url), root, { recursive: true });
  } else {
    await createPerformanceProject(root, fixture);
  }
  const read = f => readFile(path.join(root,f),"utf8");
  const write = (f,data) => writeFile(path.join(root,f), typeof data === "string" ? data : JSON.stringify(data));
  const checker = createIncrementalChecker();
  async function check(options = {}, session = checker) {
    const input = {root,...options};
    const {result,stats} = await session.check(input);
    const full = await checkProject(input);
    assert.equal(JSON.stringify(result), JSON.stringify(full));
    return {result,stats};
  }
  async function cli(...argv) {
    let stdout = "", stderr = "";
    const code = await runCli({ cwd: root, argv, stdout:s=>{stdout+=s;}, stderr:s=>{stderr+=s;} });
    return {code,stdout,stderr};
  }
  return { root, read, write, check, cli, cacheDirectory:path.join(base,"cache") };
}

const config = "mensor.project.jsonc";
const feature = "src/features/feature000/";
const shape = {features:2,actions:2,modules:4};
for (const scenario of scenarios) {
  test(scenario.name + " rechecks individual actions, all global rules, and same-size writes", async t => {
    const reduced = { ...scenario, features: 2, modules: scenario.modules / 4 };
    const total = reduced.features * reduced.actions;
    const {root, read, write, check} = await workspace(t,reduced);
    const first = await check();
    assert.equal(first.stats.mode,"cold");
    first.result.report.actions[0].key[0] = "mutated by caller";
    const hit = await check();
    assert.equal(hit.stats.reusedActions,total);
    assert.equal(hit.stats.reusedDocuments,total);
    assert.equal(hit.stats.reusedModules,total + reduced.features * reduced.modules);
    const template = feature+"views/create0.html";
    const before = await read(template);
    const old = await stat(path.join(root,template));
    await write(template,before.replace('name="title"','name="other"'));
    await utimes(path.join(root,template),old.atime,old.mtime);
    const drift = await check();
    assert.equal(drift.stats.reusedActions,total-1);
    assert.equal(drift.stats.reusedDocuments,total-1);
    assert.equal(drift.result.report.status,"failed");
    drift.result.report.actions.at(-1).key[0] = "mutated failed report";
    await write(template,before);
    const server = feature+"server/create0.ts";
    await write(server,(await read(server)).replace("function create0","function wrong"));
    const missing = await check();
    assert.equal(missing.stats.reusedActions,total-1);
    assert.equal(missing.result.report.diagnostics[0].code,"handler.export_missing");
  });
}

test("reverse invalidation reaches transitive imports and detects new boundary violations",async t=>{
  const {read,write,check} = await workspace(t,shape);
  await check();
  const leaf = feature+"shared/domain/model/module-3.ts";
  await write(leaf,(await read(leaf)).replace("next = 0","next = 2"));
  const edited = await check();
  assert.equal(edited.stats.reusedActions,2);
  assert.equal(edited.stats.reusedModules,6);
  await write(leaf,'import "../../../server/create0.js";\n'+await read(leaf));
  const violation = await check();
  assert.ok(violation.result.report.diagnostics.some(d=>d.code==="module.boundary_violation"));
});

test("cycles, discovery changes, producer, rules, limits and deleted inputs cannot reuse stale verdicts",async t=>{
  const {root,read,write,check} = await workspace(t,shape);
  const leaf = feature+"shared/domain/model/module-3.ts";
  await write(leaf,'import "./module-0.js";\n'+await read(leaf));
  await check();
  await write(leaf,(await read(leaf))+"\n");
  assert.equal((await check()).stats.reusedActions,2);
  const extra = feature+"shared/new.ts";
  await write(extra,"");
  assert.equal((await check()).stats.mode,"fallback");
  await rm(path.join(root,extra));
  assert.equal((await check()).stats.mode,"fallback");
  assert.equal((await check({producerVersion:"changed"})).stats.mode,"fallback");
  const project = JSON.parse(await read(config));
  project.boundaries = [];
  await write(config, project);
  assert.equal((await check({producerVersion:"changed"})).stats.mode,"fallback");
  assert.equal((await check({limits:{maxFiles:1}})).result.failure.code,"discovery.file_limit_exceeded");
  await rm(path.join(root,feature+"server/create0.ts"));
  assert.equal((await check()).result.failure.code,"handler.not_discovered");
});

test("global dispatch is rebuilt after a second feature claims an existing POST",async t=>{
  const {read,write,check} = await workspace(t,shape);
  await check();
  const file = feature+"feature.mensor.jsonc";
  const data = JSON.parse(await read(file));
  data.actions[0].route.path = "/feature001/create0";
  await write(file,data);
  const view = feature+"views/create0.html";
  await write(view,(await read(view)).replace("/feature000/", "/feature001/"));
  const clash = await check();
  assert.equal(clash.result.failure.code,"runtime_manifest.duplicate_action_route");
});

test("external registration input and empty source coverage stay mandatory",async t=>{
  const {read,write,check,cli} = await workspace(t,"hono-static-tasks");
  const project = JSON.parse(await read(config));
  const route = project.routeSources[0].file;
  await check();
  assert.equal((await check()).stats.reusedActions,1);
  const renderer = "src/features/tasks/server/render-task-page.mjs";
  await write(renderer, (await read(renderer))+"\n");
  assert.equal((await check()).stats.reusedActions,0);
  assert.equal((await check()).stats.reusedActions,1);
  await write(route,(await read(route)).replace("createTask(dependencies.store","indirect(dependencies.store"));
  assert.equal((await check()).result.failure.code,"route_index.digest_mismatch");
  assert.equal((await cli("index-hono-routes","--source",route,"--receiver","app")).code,0);
  const current = await check();
  assert.equal(current.stats.reusedActions,0);
  assert.equal(current.result.report.status,"unverified");
  await write("src/empty.ts","");
  project.routeSources.push({kind:"hono",file:"src/empty.ts",receiver:"app"});
  await write(config,project);
  assert.equal((await check()).result.failure.code,"route_index.coverage");
});

test("private disk cache is optional, read across sessions, and repaired after corruption",async t=>{
  const {root,check,cacheDirectory} = await workspace(t);
  const run = () => check({},createIncrementalChecker({cacheDirectory,verify:true}));
  const before = await run();
  assert.equal(before.stats.storage,"disk");
  const next = await run();
  assert.equal(next.stats.reusedActions,1);
  assert.ok(next.stats.verified);
  const names = await readdir(cacheDirectory);
  assert.equal(names.length,1);
  const file = path.join(cacheDirectory,names[0]);
  await writeFile(file,"broken");
  const repaired = await run();
  assert.equal(repaired.stats.mode,"fallback");
  assert.equal(repaired.stats.reusedActions,0);
  const data = JSON.parse(await readFile(file,"utf8"));
  data.data.actions[0].path = "/incorrect";
  await writeFile(file,JSON.stringify(data));
  assert.equal((await run()).stats.mode,"fallback");
  // Simulate a producer bug that wrote an internally consistent but wrong verdict.
  const divergent = JSON.parse(await readFile(file,"utf8"));
  divergent.data.actions[0].path = "/incorrect";
  divergent.digest = "sha256:" + createHash("sha256").update(JSON.stringify(divergent.data)).digest("hex");
  await writeFile(file,JSON.stringify(divergent));
  assert.equal((await run()).stats.mode,"fallback");
  assert.deepEqual(await readdir(cacheDirectory),[]);
  assert.equal((await run()).stats.mode,"cold");
  const forbidden = path.join(root,"no-cache");
  const unsafe = await check({},createIncrementalChecker({cacheDirectory:forbidden}));
  assert.equal(unsafe.stats.storage,"unavailable");
  assert.ok(!(await readdir(root)).includes("no-cache"));
});

test("CLI preserves canonical stdout, exit codes and output isolation",async t=>{
  const {cli,cacheDirectory,write,read} = await workspace(t);
  const args = ["check","--cache-dir",cacheDirectory];
  assert.deepEqual(await cli(...args,"--json"),await cli("check","--json"));
  const hit = await cli(...args,"--verify-cache");
  assert.match(hit.stderr,/1 actions.*full check matched/u);
  const file = "src/features/tasks/views/index.html";
  await write(file,(await read(file)).replace('name="title"','name="subject"'));
  for (const flag of ["--json","--sarif"]) {
    const full = await cli("check",flag);
    assert.equal(full.code,1);
    assert.deepEqual(await cli(...args,flag,"--verify-cache"),full);
  }
  assert.equal((await cli("compile","--cache-dir",cacheDirectory)).code,2);
  assert.equal((await cli("check","--verify-cache")).code,2);
  assert.equal((await cli("check","--cache-dir","relative")).code,2);
});

test("disk lookup, incremental check and verification use one request even when the caller reuses it", async t => {
  const {root,cacheDirectory} = await workspace(t);
  const empty = path.join(path.dirname(root),"empty");
  await mkdir(empty);
  const settings = {cacheDirectory,verify:true};
  const session = createIncrementalChecker(settings);
  const input = {root:empty,limits:{maxFiles:1000}};
  const pending = session.check(input);
  input.root = root;
  const rejected = await pending;
  assert.deepEqual(rejected.result,await checkProject({root:empty}));
  assert.equal(rejected.result.ok,false);
  assert.deepEqual(await readdir(cacheDirectory),[]);

  const valid = session.check(input);
  input.configFile = "missing.json";
  input.limits.maxFiles = 1;
  settings.verify = false;
  const checked = await valid;
  assert.equal(checked.stats.verified,true);
  assert.deepEqual(checked.result,await checkProject({root}));
  assert.equal(checked.result.ok,true);
  const next = await createIncrementalChecker({cacheDirectory}).check({root,limits:{maxFiles:1000}});
  assert.equal(next.stats.reusedActions,1);
});
