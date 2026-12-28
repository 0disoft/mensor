import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "@0disoft/mensor-cli/migration-v1";
import { checkProject, snapshotProject } from "@0disoft/mensor-compiler/migration-v1";
import { compareEvidence, parseEvidenceComparison, parseActionRenames, parseEvidenceSnapshot } from "@0disoft/mensor-contract";

const config = "mensor.project.jsonc";
const contract = "src/features/tasks/feature.mensor.jsonc";
const handler = "src/features/tasks/server/create-task.ts";
const encode = JSON.stringify;
const compare = (a,b,moves) => compareEvidence(encode(a), encode(b), encode(moves));
const rename = (from,to) => ({ schemaVersion: 1, renames: [{ from, to }] });

async function project(t, name = "tiny-tasks") {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-compare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL("../../../fixtures/valid/" + name + "/", import.meta.url), root, { recursive: true });
  const read = file => readFile(path.join(root,file), "utf8");
  const write = (file, value) => writeFile(path.join(root,file), typeof value === "string" ? value : encode(value));
  async function cli(...argv) {
    let stdout = "";
    const code = await runCli({
      argv: [...argv, "--json"], cwd: root, stdout: s => { stdout += s; }, stderr: assert.fail,
    });
    return { code, data: JSON.parse(stdout) };
  }
  async function snapshot() {
    const result = await snapshotProject({ root });
    assert.equal(result.ok, true, encode(result));
    assert.ok(parseEvidenceSnapshot(encode(result.snapshot)).ok);
    return result.snapshot;
  }
  return { root, read, write, snapshot, cli };
}

test("snapshot is read-only and comparison ignores position and content digest churn", async t => {
  const { root, read, write, snapshot, cli } = await project(t);
  const before = await snapshot();
  assert.deepEqual(before.report, (await checkProject({ root })).report);
  assert.deepEqual((await cli("snapshot")).data, before);
  await write(handler, "// unrelated line\n" + await read(handler));
  const after = await snapshot();
  assert.notEqual(before.report.analysisId, after.report.analysisId);
  for (const [a,b] of [[before,after],[before.report,after.report]]) {
    const diff = compare(a,b);
    assert.deepEqual(diff.value.changes, []);
    assert.equal(diff.value.status, "passed");
  }
  await write("base.json", before);
  await write("current.json", after);
  const result = await cli("compare", "--baseline", "base.json", "--current", "current.json");
  assert.equal(result.code, 0);
  assert.deepEqual(result.data, compare(before,after).value);
  assert.equal(await read("base.json"), encode(before));
});

test("removing a whole feature is detected between passing projects with repeated local action ids", async t => {
  const { root, read, write, snapshot } = await project(t);
  const projectConfig = JSON.parse(await read(config));
  const notes = contract.replace("tasks", "notes");
  await cp(path.join(root,"src/features/tasks"), path.join(root,"src/features/notes"), { recursive: true });
  const feature = JSON.parse(await read(notes));
  feature.feature.id = "notes";
  feature.actions[0].route.path = feature.actions[0].form.documentPath = "/notes";
  await write(notes, feature);
  await write(config, { ...projectConfig, featureContracts: [...projectConfig.featureContracts, notes] });
  const before = await snapshot();
  await write(config, projectConfig);
  const after = await snapshot();
  assert.equal(before.report.status, "passed");
  assert.equal(after.report.status, "passed");
  const diff = compare(before,after).value;
  assert.equal(diff.status, "regressed");
  assert.deepEqual(diff.changes.map(c => [c.kind,c.key]), [["removed",["notes","tasks.create"]]]);
  assert.equal(compare(after,before).value.status, "passed");
  assert.equal(compare(before.report,after.report).value.status, "regressed");
});

test("a reviewed rename preserves identity but cannot hide an export swap in the same file", async t => {
  const { read, write, snapshot, cli } = await project(t);
  const before = await snapshot();
  const feature = JSON.parse(await read(contract));
  const from = before.targets[0].key;
  const to = ["tasks","create"];
  feature.actions[0].id = to[1];
  await write(contract, feature);
  const after = await snapshot();
  assert.deepEqual(compare(before,after).value.changes.map(c => c.kind), ["removed","added"]);
  const moves = rename(from,to);
  const approved = compare(before,after,moves).value;
  assert.equal(approved.status,"passed");
  assert.equal(approved.changes[0].kind,"renamed");
  feature.actions[0].handler.export = "other";
  await write(contract, feature);
  await write(handler, await read(handler) + "\nexport function other() {}\n");
  const swapped = await snapshot();
  assert.equal(swapped.report.status,"passed");
  await write("old.json",before);
  await write("new.json",swapped);
  await write("moves.json",moves);
  const diff = await cli("compare","--baseline","old.json","--current","new.json","--renames","moves.json");
  assert.equal(diff.code,1);
  assert.deepEqual(parseEvidenceComparison(encode(diff.data)).value,diff.data);
  assert.equal(parseEvidenceComparison(encode({...diff.data,status:"passed"})).ok,false);
  assert.deepEqual(diff.data.changes.map(c => c.field),["key","handlerExport"]);
  assert.equal(compare(before,before,moves).ok,false);
  assert.equal(parseActionRenames(encode(rename(from,from))).ok,false);
  for (const entry of [rename(from,["x","a"]),rename(["x","b"],to),rename(to,["x","c"])]) {
    assert.equal(compare(before,after,{...moves,renames:[...moves.renames,...entry.renames]}).ok,false);
  }
});

test("external to manifest is visible even when both checks pass", async t => {
  const { read, write, snapshot } = await project(t, "hono-static-tasks");
  const before = await snapshot();
  const { routeIndex, routeSources, ...base } = JSON.parse(await read(config));
  await write(config,{...base,deployment:"manifest"});
  const after = await snapshot();
  assert.equal(after.report.status,"passed");
  const changes = compare(before,after).value.changes;
  assert.ok(changes.some(c => c.kind === "deployment_changed"));
  assert.ok(changes.some(c => c.kind === "scope_removed" && c.field === "routes"));
  assert.ok(changes.some(c => c.kind === "weakened" && c.field === "registration"));
});

test("removing one rule or page changes coverage, while declaration order does not", async t => {
  const { read, write, snapshot } = await project(t);
  const before = await snapshot();
  const base = JSON.parse(await read(config));
  base.fileRoles.reverse();
  await write(config,base);
  assert.deepEqual(compare(before,await snapshot()).value.changes,[]);
  await write(config,{...base,emitPages:false});
  assert.equal(compare(before,await snapshot()).value.changes[0].kind,"scope_removed");
  const layered = await project(t,"layered-tasks");
  const rules = JSON.parse(await layered.read(config));
  const start = await layered.snapshot();
  rules.boundaries.pop();
  await layered.write(config,rules);
  assert.ok(compare(start,await layered.snapshot()).value.changes.some(c => c.kind === "scope_removed" && c.field === "scope"));
});

test("unresolved and replaced calls have distinct verdicts after re-indexing", async t => {
  const { read, write, snapshot, cli } = await project(t,"hono-static-tasks");
  const file = "src/features/tasks/routes/tasks.mjs";
  const source = await read(file);
  const baseline = await snapshot();
  await write("base.json", baseline);
  for (const [name,code] of [["renderTaskPage",1],["indirect",2]]) {
    await write(file, source.replace("createTask(dependencies.store",name + "(dependencies.store"));
    assert.equal((await cli("index-hono-routes","--source",file,"--receiver","app")).code,0);
    const current = await cli("snapshot");
    assert.equal(current.code,code);
    await write("current.json",current.data);
    const diff = await cli("compare","--baseline","base.json","--current","current.json");
    assert.equal(diff.code,code);
    assert.equal(diff.data.status,code === 1 ? "regressed" : "unverified");
    assert.ok(diff.data.changes.some(c => c.kind === "weakened"));
    assert.equal(diff.data.changes.some(c => c.field === "call.target"),code === 1);
    assert.equal(compare(current.data,baseline).ok,false);
  }
});

test("incomparable versions, malformed data, mixed formats and unsafe paths cannot pass", async t => {
  const { snapshot, write, cli } = await project(t);
  const base = await snapshot();
  const other = structuredClone(base);
  other.report.producer.version = "1.0.0";
  assert.equal(compare(other,other).value.coverage,"snapshot");
  assert.equal(compare(other.report,other.report).value.coverage,"report");
  assert.equal(compare(other,base).ok,false);
  assert.equal(compare(other.report,base.report).ok,false);
  assert.equal(compare(base.report,base).ok,false);
  assert.equal(compare(base,{...base,targets:[]}).ok,false);
  assert.equal(compare(base,{...base,scope:{...base.scope,extra:true}}).ok,false);
  assert.equal(compareEvidence(encode(base),encode(base),'{"renames":[],"renames":[]}').ok,false);
  await write("base.json",base);
  await write("other.json",other);
  const args = ["compare","--baseline","base.json","--current"];
  for (const extra of [["other.json"],["../outside"],["base.json","--baseline","base.json"],["base.json","--out","x"]]) {
    assert.equal((await cli(...args,...extra)).code,2);
  }
  assert.equal((await cli(...args,"missing.json")).code,3);
  assert.equal((await cli("check","--baseline","base.json")).code,2);
});
