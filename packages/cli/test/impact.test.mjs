import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "@0disoft/mensor-cli/migration-v1";
import { indexProjectImpact, snapshotProject, traceImpact } from "@0disoft/mensor-compiler/migration-v1";
import { parseImpactIndex, parseImpactReport } from "@0disoft/mensor-contract";

const feature = "src/features/tasks/feature.mensor.jsonc";
const server = "src/features/tasks/server/";
const handlers = server + "create-task.ts";
const original = server + "original.ts";
const other = server + "other.ts";
const encode = JSON.stringify;
const initial = "export function run() { return 1; }\nexport function unused() { return 2; }\n";

async function fixture(t, name = "tiny-tasks") {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-impact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL("../../../fixtures/valid/" + name + "/", import.meta.url), root, { recursive: true });
  const read = file => readFile(path.join(root, file), "utf8");
  const write = (file, text) => writeFile(path.join(root, file), typeof text === "string" ? text : encode(text));
  async function index() {
    const result = await indexProjectImpact({ root });
    assert.ok(result.ok, encode(result));
    const parsed = parseImpactIndex(encode(result.index));
    assert.ok(parsed.ok, encode(parsed.issues));
    return result.index;
  }
  async function cli(...argv) {
    let output = "";
    const code = await runCli({ argv, cwd: root, stdout: s => { output += s; }, stderr: assert.fail });
    return { code, output };
  }
  return { root, read, write, index, cli };
}

async function graph(t) {
  const project = await fixture(t);
  const { read, write } = project;
  const spec = JSON.parse(await read(feature));
  const view = await read("src/features/tasks/views/index.html");
  const names = ["shared", "shared", "other", "cycle", "indirect"];
  spec.actions = names.map((name,i) => {
    const action = structuredClone(spec.actions[0]);
    action.id = "action-" + i;
    action.handler.export = name;
    action.form.id = "form-" + i;
    action.form.documentPath = action.route.path = "/submit-" + i;
    action.form.template = "views/form-" + i + ".html";
    return action;
  });
  for (const action of spec.actions) {
    await write("src/features/tasks/" + action.form.template,view.replace("create-task",action.form.id));
  }
  await write(feature,spec);
  await write(original,initial);
  await write(other,initial);
  await write(server + "barrel.ts", 'export { run as execute } from "./original.js";');
  await write(server + "a.ts", 'import { b } from "./b"; export function a() { return b(); }');
  await write(server + "b.ts", 'import { a } from "./a"; export function b() { return a(); }');
  await write(handlers,`import { execute as invoke } from "./barrel";
import { run } from "./other";
import { a } from "./a";
import * as service from "./original";
function helper() { return invoke(); }
export function shared() { return helper(); }
export function other() { return run(); }
export function cycle() { return a(); }
export function indirect() { const key = "run"; return service[key](); }
`);
  return { ...project, spec };
}

function trace(a,b,options) {
  const result = traceImpact(encode(a),encode(b),options);
  assert.ok(result.ok, encode(result.issues));
  assert.ok(parseImpactReport(encode(result.value)).ok);
  return result.value;
}

const labels = report => report.affected.map(a => (a.before ?? a.after).formId);
test("reverse reachability includes both shared forms and bounds namespace uncertainty", async t => {
  const { index, root, write } = await graph(t);
  const before = await index();
  assert.deepEqual(before.snapshot, (await snapshotProject({root})).snapshot);
  await write(original,initial.replace("return 1","return 8"));
  const after = await index();
  const report = trace(before,after);
  assert.notEqual(report.baselineId,report.currentId);
  assert.deepEqual(report.changes,[{file:original,name:"run"}]);
  assert.deepEqual(labels(report),["form-0","form-1","form-4"]);
  assert.equal(report.summary.unknown,1);
  assert.deepEqual(report.affected[0].after.chain.map(s => s.name),["run","execute","helper","shared"]);
  assert.equal(report.affected[2].after.certainty,"unknown");
  assert.ok(report.affected[0].after.chain[1].reference);
  assert.deepEqual(trace(before,after),report);
});

test("same-name symbols in different files and unrelated exports stay separate",async t => {
  const { index, write } = await graph(t);
  const base = await index();
  assert.deepEqual(labels(trace(base,base,{symbol:{file:other,name:"run"}})),["form-2"]);
  assert.deepEqual(labels(trace(base,base,{symbol:{file:handlers,name:"other"}})),["form-2"]);
  await write(original,"\n// harmless line movement\n" + initial);
  assert.deepEqual(trace(base,await index()).affected,[]);
  await write(original,initial.replace("return 2","return 99"));
  const report = trace(base,await index());
  assert.deepEqual(labels(report),["form-4"]);
  assert.equal(report.summary.unknown,1);
});

test("cycle traversal terminates and reports each affected form once",async t => {
  const { index, write } = await graph(t);
  const before = await index();
  await write(server + "b.ts",'import { a } from "./a"; export function b() { return a() + 1; }');
  const report = trace(before,await index());
  assert.deepEqual(labels(report),["form-3"]);
  assert.deepEqual(report.affected[0].before.chain.map(s => s.name),["b","a","cycle"]);
});

test("deletions keep old paths and approved renames pair both revisions",async t => {
  const { index, read, write, spec } = await graph(t);
  const before = await index();
  spec.actions.splice(2,1);
  spec.actions[0].id = "renamed";
  await write(feature,spec);
  await write(handlers,(await read(handlers)).replace("export function other() { return run(); }",""));
  const after = await index();
  const renames = encode({schemaVersion:1,renames:[{from:["tasks","action-0"],to:["tasks","renamed"]}]});
  const report = trace(before,after,{renames});
  assert.deepEqual(labels(report),["form-0","form-2"]);
  assert.equal(report.affected[0].after.key[1],"renamed");
  assert.equal(report.affected[1].after,null);
  assert.equal(report.affected[1].before.chain[0].name,"other");
  assert.equal(report.comparisonStatus,"regressed");
  const selected = trace(before,after,{symbol:{file:handlers,name:"other"},renames});
  assert.deepEqual(labels(selected),["form-2"]);
  assert.equal(selected.affected[0].after,null);
});

test("Hono handler changes expose actual call, registration and form locations in the CLI",async t => {
  const {read, write, cli} = await fixture(t,"hono-static-tasks");
  const file = server + "create-task.mjs";
  const before = await cli("impact-index","--json");
  assert.equal(before.code,0);
  await write("before.json",before.output);
  await write(file,(await read(file)).replace("input.title","input.title.trim()"));
  const after = await cli("impact-index","--json");
  await write("after.json",after.output);
  const args = ["impact","--baseline","before.json","--current","after.json"];
  const result = await cli(...args,"--json");
  assert.equal(result.code,0);
  const parsed = parseImpactReport(result.output);
  assert.ok(parsed.ok);
  const item = parsed.value.affected[0].after;
  assert.equal(item.path,"/tasks");
  assert.ok(item.call && item.registration.range && item.form.range);
  assert.equal(item.handlerExport,"createTask");
  assert.match((await cli(...args,"--file",file,"--export","createTask")).output,/createTask.*routes.*create-task/u);
  const registration = await cli(...args,"--file",item.registration.file,"--export","registerTaskRoutes","--json");
  assert.equal(JSON.parse(registration.output).affected[0].after.chain[0].name,"registerTaskRoutes");
  assert.equal(await read("before.json"),before.output);
  assert.equal(await read("after.json"),after.output);
  assert.equal((await cli(...args,"--json","--export","x")).code,2);
  assert.equal((await cli(...args,"--json","--file",file,"--export","missing")).code,2);
  assert.equal((await cli(...args,"--json","--out","x")).code,2);
  assert.equal((await cli("check","--json","--file",file)).code,2);
});

test("reject incompatible evidence and preserve unverified outcomes",async t => {
  const {index,read,write,cli} = await fixture(t,"hono-static-tasks");
  const base = await index();
  const file = "src/features/tasks/routes/tasks.mjs";
  await write(file,(await read(file)).replace("createTask(dependencies.store","unknown(dependencies.store"));
  assert.equal((await cli("index-hono-routes","--source",file,"--receiver","app","--json")).code,0);
  const after = await index();
  const report = trace(base,after);
  assert.equal(report.currentStatus,"unverified");
  assert.equal(report.summary.unknown,1);
  assert.equal(traceImpact(encode(after),encode(base)).ok,false);
  assert.equal(parseImpactIndex(encode({...base,symbols:[]})).ok,false);
  assert.equal(parseImpactIndex(encode({...base,symbols:[...base.symbols,...base.symbols]})).ok,false);
  assert.equal(parseImpactReport(encode({...report,summary:{affected:0,unknown:0}})).ok,false);
  after.snapshot.report.producer.version = base.snapshot.report.producer.version + "-different";
  assert.equal(traceImpact(encode(base),encode(after)).ok,false);
});

test("bounded mutation review records false negatives and excess inclusions",async t => {
  const { index, read, write, spec } = await graph(t);
  const base = await index();
  const rows = [
    [original,"run",[0,1,4]], [other,"run",[2]], [server+"a.ts","a",[3]],
    [server+"b.ts","b",[3]], [handlers,"shared",[0,1]], [original,"unused",[]],
    [handlers,"other",[2]],
  ];
  let expected = 0, included = 0, missed = 0, extra = 0;
  for (const [file,name,ids] of rows) {
    const source = await read(file);
    if (name === "other") {
      await write(feature, {...spec, actions:spec.actions.filter(a => a.handler.export !== name)});
      await write(file,source.replace("export function other() { return run(); }",""));
    } else {
      await write(file,source.replace("function " + name + "() {","function " + name + "() { void 123;"));
    }
    const report = trace(base,await index());
    assert.deepEqual(report.changes,[{file,name}]);
    const output = labels(report);
    await write(file,source);
    await write(feature,spec);
    const oracle = ids.map(i => "form-"+i);
    expected += oracle.length;
    included += output.length;
    missed += oracle.filter(x => !output.includes(x)).length;
    extra += output.filter(x => !oracle.includes(x)).length;
  }
  t.diagnostic(encode({expected,included,missed,extra,excessFraction:extra/included}));
  assert.deepEqual({expected,included,missed,extra},{expected:9,included:10,missed:0,extra:1});
});

test("an indirect destructured import never disappears from the change review", async t => {
  const { index, write } = await fixture(t);
  await write(original, initial);
  await write(handlers, 'import * as ops from "./original"; const { run } = ops; export function createTask() { run(); }');
  const before = await index();
  await write(original, initial.replace("return 1","return 12"));
  const after = await index();
  const report = trace(before,after);
  assert.deepEqual(report.summary, { affected: 1, unknown: 1 });
  const symbol = before.symbols[0];
  symbol.range = { start: symbol.range.end, end: symbol.range.start };
  assert.equal(parseImpactIndex(encode(before)).ok, false);
});
