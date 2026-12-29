import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkProject, compileProject, planMigration } from "@0disoft/mensor-compiler/migration-v1";
import {
  actionRegistryKey, parseCheckOutputV3, parseRuntimeManifestV2, serializeRouteIndexV2,
} from "@0disoft/mensor-contract";
import { createReferenceRuntime } from "../../reference-runtime/dist/src/index.js";
import { runCli } from "../../cli/dist/src/index.js";

async function workspace(t, name = "tiny-tasks") {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-transition-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL("../../../fixtures/valid/" + name + "/", import.meta.url), root, { recursive: true });
  const read = file => readFile(path.join(root, file), "utf8");
  const write = (file, value) => writeFile(path.join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  async function cli(...args) {
    let stdout = "";
    const code = await runCli({
      cwd: root, argv: [...args, "--json"], stdout: text => { stdout += text; }, stderr: assert.fail,
    });
    return { code, data: JSON.parse(stdout) };
  }
  return { root, read, write, cli };
}

const config = "mensor.project.jsonc";
const tasks = "src/features/tasks";
const notes = "src/features/notes";

async function twoFeatures(t) {
  const ws = await workspace(t);
  const { root, read, write } = ws;
  await cp(path.join(root, tasks), path.join(root, notes), { recursive: true });
  const project = JSON.parse(await read(config));
  const second = notes + "/feature.mensor.jsonc";
  project.featureContracts.push(second);
  await write(config, project);
  const feature = JSON.parse(await read(second));
  feature.feature.id = "notes";
  feature.actions[0].route.path = "/notes";
  feature.actions[0].form.documentPath = "/notes";
  await write(second, feature);
  return { ...ws, feature, second };
}

test("qualified ids dispatch both same-name actions to separate guards and handlers", async t => {
  const { root } = await twoFeatures(t);
  assert.notEqual(actionRegistryKey(["a.b","c"]), actionRegistryKey(["a","b.c"]));
  const checked = await checkProject({ root });
  const compiled = await compileProject({ root });
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  assert.deepEqual(compiled.report, checked.report);
  assert.equal(compiled.manifest.analysisId, checked.report.analysisId);
  assert.ok(parseRuntimeManifestV2(JSON.stringify(compiled.manifest, null, 2) + "\n").ok);
  const called = [];
  const runtime = createReferenceRuntime({
    manifest: compiled.manifest,
    actionGuard: ({ actionKey }) => { called.push(actionKey); return { allowed: true }; },
    handlers: Object.fromEntries(["tasks","notes"].map(feature => [
      actionRegistryKey([feature, "tasks.create"]), ({ actionId }) => ({ kind: "html", body: feature + actionId }),
    ])),
  });
  for (const feature of ["tasks","notes"]) {
    const response = await runtime.handle(new Request("https://local.test/" + feature, {
      method: "POST", body: new URLSearchParams({ title: "test" }),
    }));
    assert.equal(await response.text(), feature + actionRegistryKey([feature, "tasks.create"]));
  }
  assert.deepEqual(called, [["tasks","tasks.create"],["notes","tasks.create"]]);
  assert.throws(() => createReferenceRuntime({ manifest: { ...compiled.manifest, manifestVersion: 1 }, handlers: {} }));
});

test("same POST and conflicting GET are rejected equally by check and compile", async t => {
  const { root, write, read, feature, second } = await twoFeatures(t);
  feature.actions[0].form.documentPath = "/tasks";
  feature.actions[0].route.path = "/tasks";
  await write(second, feature);
  for (const code of ["duplicate_action_route", "page_conflict"]) {
    if (code === "page_conflict") {
      feature.actions[0].route.path = "/notes";
      await write(second, feature);
      const file = notes + "/views/index.html";
      await write(file, (await read(file)).replace("<form ", '<form action="/notes" '));
    }
    for (const run of [checkProject, compileProject]) {
      const result = await run({ root });
      assert.equal(result.failure?.code, "runtime_manifest." + code);
    }
  }
});

test("migration never writes files, guesses deployment or duplicates an ambiguous guard", async t => {
  const { root, read, write, cli } = await twoFeatures(t);
  const v1 = JSON.parse(await read(config));
  delete v1.deployment;
  v1.version = 1;
  await write(config, v1);
  const before = await read(config);
  const result = await planMigration(root);
  assert.equal(result.ok, true);
  assert.deepEqual(result.plan.registry.map(entry => entry.ambiguous), [true,true]);
  assert.equal(result.plan.project.deployment, undefined);
  assert.deepEqual((await cli("migrate")).data, result.plan);
  assert.equal((await cli("check")).code, 2);
  assert.equal(await read(config), before);
});

for (const [fixture, method, receiver, source, original] of [
  ["hono-static-tasks", "hono", "app", tasks + "/routes/tasks.mjs", "createTask"],
  ["node-static-rsvp", "node", "request", "src/features/rsvp/routes/rsvp.mjs", "createRsvp"],
]) {
  test(fixture + " detects a changed call even after index regeneration", async t => {
    const { read, write, cli } = await workspace(t, fixture);
    const generate = () => cli("index-" + method + "-routes", "--source", source, "--receiver", receiver);
    const baseline = await cli("check");
    assert.equal(baseline.code, 0);
    const external = await cli("bundle", "--out", "external-release");
    assert.equal(external.code, 2);
    assert.equal(external.data.failure.code, "runtime_manifest.external");
    await assert.rejects(read("external-release"), { code: "ENOENT" });
    assert.equal(baseline.data.actions[0].state, "verified");
    assert.ok(baseline.data.actions[0].call);
    const text = await read(source);
    const render = method === "hono" ? "renderTaskPage" : "renderRsvpPage";
    await write(source, text.replace(original + "(dependencies.store", render + "(dependencies.store"));
    assert.equal((await cli("check")).data.failure.code, "route_index.digest_mismatch");
    assert.equal((await generate()).code, 0);
    const mismatch = await cli("check");
    assert.equal(mismatch.code, 1, JSON.stringify(mismatch));
    assert.equal(mismatch.data.diagnostics[0].code, "route.target_mismatch");
    assert.ok(parseCheckOutputV3(JSON.stringify(mismatch.data)).ok);
    await write(source, text.replace(original + "(dependencies.store", "indirect(dependencies.store"));
    const fresh = await generate();
    const unknown = await cli("check");
    assert.equal(unknown.code, 2);
    assert.equal(unknown.data.status, "unverified");
    assert.deepEqual(await cli("bundle", "--out", "unknown-release"), unknown);
    await assert.rejects(read("unknown-release"), { code: "ENOENT" });
    assert.ok(parseCheckOutputV3(JSON.stringify(unknown.data)).ok);
    assert.equal(parseCheckOutputV3(JSON.stringify({ ...unknown.data, status: "passed" })).ok, false);
    fresh.data.routes[1].target = { specifier: "./forged", name: original, range: fresh.data.routes[1].source.range };
    fresh.data.routes[1].reason = null;
    await write("mensor.route-index.json", serializeRouteIndexV2(fresh.data));
    assert.equal((await cli("check")).data.failure.code, "route_index.coverage");
  });
}

test("a declared empty file still needs source coverage", async t => {
  const { read, write, cli } = await workspace(t, "hono-static-tasks");
  const project = JSON.parse(await read(config));
  const empty = "src/empty.ts";
  await write(empty, "export {};\n");
  project.routeSources.push({ file: empty, kind: "hono", receiver: "app" });
  await write(config, project);
  assert.equal((await cli("check")).data.failure.code, "route_index.coverage");
  const generated = await cli("index-hono-routes", "--source", project.routeSources[0].file, "--source", empty, "--receiver", "app");
  assert.equal(generated.data.files.length, 2);
  assert.equal((await cli("check")).code, 0);
  for (const version of ["1","2"]) assert.equal((await cli("check", "--report-version", version)).code, 2);
});

test("dynamic templates cannot leak into emitted GET pages, even on a clean check", async t => {
  const { root, read, write } = await workspace(t);
  const { extractStaticHtmlFormDocument } = await import("@0disoft/mensor-compiler");
  const { serializeFormIndex } = await import("@0disoft/mensor-contract");
  const project = JSON.parse(await read(config));
  const file = tasks + "/views/index.ts";
  const contract = tasks + "/feature.mensor.jsonc";
  const feature = JSON.parse(await read(contract));
  feature.actions[0].form.template = "views/index.ts";
  await write(contract, feature);
  const source = await read(tasks + "/views/index.html");
  await write(file, source);
  project.formIndex = "forms.json";
  await write(project.formIndex, serializeFormIndex({
    schemaVersion: 1, producer: { name: "test", version: "1" },
    documents: [{ ...extractStaticHtmlFormDocument(file, source), sourceKind: "test/template" }],
  }));
  await write(config, project);
  for (const run of [checkProject, compileProject]) {
    assert.equal((await run({ root })).failure.code, "runtime_manifest.non_static_page");
  }
  await write(config, { ...project, emitPages: false });
  const result = await compileProject({ root });
  assert.equal(result.ok, true);
  assert.deepEqual(result.manifest.pages, []);
  assert.equal(result.manifest.actions.length, 1);
});

test("unverified wins over a form error, retaining both diagnostics and SARIF locations", async t => {
  const { read, write, cli } = await workspace(t, "hono-static-tasks");
  const source = tasks + "/routes/tasks.mjs";
  const html = tasks + "/views/index.html";
  await write(source, (await read(source)).replace("async (context) =>", "async (context, createTask) =>"));
  await write(html, (await read(html)).replace('name="title"', 'name="other"'));
  await cli("index-hono-routes", "--source", source, "--receiver", "app");
  const result = await cli("check");
  assert.equal(result.code, 2);
  assert.equal(result.data.status, "unverified");
  const codes = result.data.diagnostics.map(d => d.code);
  assert.ok(codes.includes("route.target_unverified"));
  assert.ok(codes.includes("form.field_missing"));
  const { formatDiagnosticReportSarif } = await import("../../cli/dist/src/index.js");
  const run = JSON.parse(formatDiagnosticReportSarif(result.data)).runs[0];
  assert.equal(run.results.find(d => d.ruleId === "route.target_unverified").locations[0].physicalLocation.artifactLocation.uri, source);
});

test("a regenerated route cannot prove an unreachable or competing imported call", async t => {
  for (const [fixture, kind, receiver, source, name, other] of [
    ["hono-static-tasks", "hono", "app", tasks + "/routes/tasks.mjs", "createTask", "renderTaskPage"],
    ["node-static-rsvp", "node", "request", "src/features/rsvp/routes/rsvp.mjs", "createRsvp", "renderRsvpPage"],
  ]) {
    const { read, write, cli } = await workspace(t, fixture);
    const original = await read(source);
    for (const prefix of ["return null;", "throw new Error();", "((" + other + "))();", "if (enabled) return " + other + "();",
      "{ return null; }", "{ { throw new Error(); } }",
      "if (decoded.ok) { return null; } else { throw new Error(); }",
      "if (enabled) throw new Error(); else if (decoded.ok) return null; else return false;",
      "enabled && " + other + "();", "const result = enabled ? " + other + "() : null;"]) {
      await write(source, original.replace(name + "(dependencies.store", prefix + " " + name + "(dependencies.store"));
      assert.equal((await cli("index-" + kind + "-routes", "--source", source, "--receiver", receiver)).code, 0);
      const result = await cli("check");
      assert.equal(result.code, 2, fixture + " " + prefix);
      assert.equal(result.data.status, "unverified");
      assert.ok(parseCheckOutputV3(JSON.stringify(result.data)).ok);
    }
    const guard = "{ if (enabled) return null; function local() { return null; } }";
    await write(source, original.replace(name + "(dependencies.store", guard + " " + name + "(dependencies.store"));
    assert.equal((await cli("index-" + kind + "-routes", "--source", source, "--receiver", receiver)).code, 0);
    const reachable = await cli("check");
    assert.equal(reachable.code, 0, fixture);
    assert.equal(reachable.data.status, "passed");
    for (const branch of ["if (enabled) return null; else {}", "if (enabled) {} else throw new Error();"]) {
      await write(source, original.replace(name + "(dependencies.store", branch + " " + name + "(dependencies.store"));
      assert.equal((await cli("index-" + kind + "-routes", "--source", source, "--receiver", receiver)).code, 0);
      const result = await cli("check");
      assert.equal(result.code, 0, fixture + " " + branch);
      assert.equal(result.data.status, "passed");
    }
  }
});

test("two contracts cannot claim a single external POST even when targeting the same export", async t => {
  const { read, write, cli } = await workspace(t,"hono-static-tasks");
  const file = tasks + "/feature.mensor.jsonc";
  const feature = JSON.parse(await read(file));
  feature.actions.push({...feature.actions[0],id:"tasks.second"});
  await write(file,feature);
  const result = await cli("check");
  assert.equal(result.code,2);
  assert.equal(result.data.failure.code,"route.duplicate_action_route");
});

test("a static external index cannot substitute facts while retaining the source digest", async t => {
  const { read, write, cli } = await workspace(t);
  const { extractStaticHtmlFormDocument } = await import("@0disoft/mensor-compiler");
  const { serializeFormIndex } = await import("@0disoft/mensor-contract");
  const file = tasks + "/views/index.html";
  const html = await read(file);
  const fact = extractStaticHtmlFormDocument(file,html);
  const altered = html.replace('name="title"', 'name="other"');
  await write(file,altered);
  fact.contentDigest = extractStaticHtmlFormDocument(file,altered).contentDigest;
  await write("forms.json",serializeFormIndex({ schemaVersion:1, producer:{name:"test",version:"1"},documents:[fact] }));
  await write(config,{...JSON.parse(await read(config)),formIndex:"forms.json"});
  for (const command of ["check","compile"]) {
    const result = await cli(command);
    assert.equal(result.code,2);
    assert.equal(result.data.failure.code,"form_index.static_mismatch");
  }
});

test("indexing keeps project contracts and features intact, including on Node profile errors",async t=>{
  const {read,cli} = await workspace(t,"hono-static-tasks");
  const args = ["index-hono-routes","--source",tasks+"/routes/tasks.mjs","--receiver","app","--out"];
  for (const file of [config,tasks+"/feature.mensor.jsonc"]) {
    const original = await read(file);
    assert.equal((await cli(...args,file)).code,2);
    assert.equal(await read(file),original);
  }
  const missing = await cli("index-node-routes","--source","absent.mjs","--receiver","request");
  assert.equal(missing.code,3);
  assert.equal(missing.data.failure.kind,"filesystem");
  assert.doesNotMatch(missing.data.failure.message,/Hono/u);
});

test("migration refuses an archived form index without its template source", async t => {
  const {root,read,write,cli} = await workspace(t);
  await mkdir(path.join(root,"src/views"));
  const project = JSON.parse(await read(config));
  delete project.deployment;
  project.version = 1;
  project.formIndex = "forms.json";
  await write(config,project);
  await write("forms.json",await readFile(new URL("../../contract/test/fixtures/form-index-v1.json",import.meta.url),"utf8"));
  const result = await cli("migrate");
  assert.equal(result.code,3);
  assert.equal(result.data.failure.file,"src/views/tasks.ts");
  assert.deepEqual(JSON.parse(await read(config)),project);
});

test("contract readers reject reversed ranges and conflicting route profiles", async t => {
  const {read,write,cli} = await workspace(t,"hono-static-tasks");
  const report = (await cli("check")).data;
  const reverse = {start:{line:4,character:0},end:{line:2,character:1}};
  report.actions[0].call = reverse;
  assert.equal(parseCheckOutputV3(JSON.stringify(report)).ok,false);
  const index = JSON.parse(await read("mensor.route-index.json"));
  index.routes.find(r => r.target).target.range = reverse;
  assert.throws(()=>serializeRouteIndexV2(index));
  const project = JSON.parse(await read(config));
  project.routeSources.push({...project.routeSources[0],kind:"node"});
  await write(config,project);
  const result = await cli("check");
  assert.equal(result.code,2);
  assert.match(JSON.stringify(result.data),/one router profile/u);
});

test("missing TS sources use the filesystem exit and the current failure envelope",async t=>{
  const {cli} = await workspace(t);
  const result = await cli("index-ts-forms","--source","missing.ts","--tag","html");
  assert.equal(result.code,3);
  assert.equal(result.data.failure.kind,"filesystem");
  assert.ok(parseCheckOutputV3(JSON.stringify(result.data)).ok);
});

test("the documented RSVP authoring pair checks and compiles against its example sources", async t => {
  const {root,cli} = await workspace(t,"node-static-rsvp");
  const docs = new URL("../../../docs/authoring/rsvp/",import.meta.url);
  await cp(new URL(config,docs),path.join(root,config));
  await cp(new URL("feature.mensor.jsonc",docs),path.join(root,"src/features/rsvp/feature.mensor.jsonc"));
  const result = await cli("check");
  assert.equal(result.code,0,JSON.stringify(result.data));
  const artifact = await cli("compile");
  assert.equal(artifact.code,0);
  assert.equal(artifact.data.analysisId,result.data.analysisId);
  assert.equal(artifact.data.pages[0].path,"/rsvp");
  assert.equal(artifact.data.actions[0].handlerId,actionRegistryKey(["rsvp","rsvp.respond"]));
});
