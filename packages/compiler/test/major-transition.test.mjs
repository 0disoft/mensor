import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkProject, compileProject, planMigration } from "@0disoft/mensor-compiler";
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
