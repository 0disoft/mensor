import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { compileDeploymentArtifacts, compilePartialProject, compileProject, indexProjectImpact, planRollout } from "@0disoft/mensor-compiler";
import { serializeRuntimeManifestV2 } from "@0disoft/mensor-contract";
import { createReferenceRuntime } from "../../reference-runtime/dist/src/index.js";
import { runCli } from "../../cli/dist/src/index.js";
import { createPerformanceProject } from "../../../scripts/lib/performance-projects.mjs";

const selected = ["feature000"];
async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-partial-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await createPerformanceProject(root, { features: 3, actions: 1, modules: 2 });
  const view = i => path.join(root, "src/features/feature00" + i, "views/create0.html");
  let html = "<!doctype html>";
  for (const i of [0,1,2]) {
    const file = path.join(root, "src/features/feature00" + i, "feature.mensor.jsonc");
    const contract = JSON.parse(await readFile(file, "utf8"));
    const form = contract.actions[0].form;
    form.documentPath = i === 2 ? "/other" : "/shared";
    if (i !== 2) {
      form.id = "form" + i;
      html += (await readFile(view(i), "utf8")).replace("<!doctype html>", "")
        .replace('id="create0"', 'id="' + form.id + '"');
    }
    await writeFile(file, JSON.stringify(contract));
  }
  const publish = text => Promise.all([0,1].map(i => writeFile(view(i), text)));
  await publish(html);
  async function cli(...argv) {
    let stdout = "", stderr = "";
    const code = await runCli({ cwd: root, argv, stdout: s => { stdout += s; }, stderr: s => { stderr += s; } });
    return { code, stdout, stderr };
  }
  return { root, html, publish, cli, view };
}

test("shared page keeps both POSTs and exact HTML, with an isolated registry and reversible deployment", async t => {
  const { root, html } = await workspace(t);
  const full = await compileProject({ root });
  const part = await compilePartialProject({ root }, selected);
  assert.ok(part.ok, JSON.stringify(part.failure ?? part.report?.diagnostics));
  assert.deepEqual(part.report, full.report);
  const apps = [{ alias: "primary", root }, { alias: "other", root: path.join(root, "absent") }];
  assert.deepEqual(await compilePartialProject({ apps, alias: "primary" }, selected), part);
  for (const selection of [{ apps, alias: "unknown" }, { apps: [...apps, apps[0]], alias: "primary" }]) {
    assert.equal((await compilePartialProject(selection, selected)).failure.code, "partial.app_invalid");
  }
  const multi = await compilePartialProject({ root }, ["feature002", "feature000"]);
  assert.deepEqual(multi.manifest, full.manifest);
  assert.deepEqual(multi, await compilePartialProject({ root }, ["feature000", "feature002"]));
  const { manifest, inclusion } = part;
  assert.deepEqual(inclusion.actions.map(a => a.reason), ["selected", "shared-page"]);
  assert.equal(manifest.pages.length, 1);
  assert.equal(manifest.pages[0].html, html);
  assert.equal(manifest.actions.length, 2);
  assert.equal(full.manifest.actions.length, 3);
  const size = m => Buffer.byteLength(serializeRuntimeManifestV2(m));
  assert.ok(size(manifest) < size(full.manifest));
  t.diagnostic("Manifest bytes " + size(full.manifest) + " -> " + size(manifest));
  const handlers = Object.fromEntries(manifest.actions.map(a => [a.id, () => ({ kind: "html", body: a.path })]));
  const actionGuard = () => ({ allowed: true });
  const all = { ...handlers, [full.manifest.actions.find(a => a.key[0] === "feature002").id]:
    () => ({ kind: "html", body: "restored" }) };
  assert.throws(() => createReferenceRuntime({ manifest, handlers }), /actionGuard/);
  assert.throws(() => createReferenceRuntime({ manifest, handlers: all, actionGuard }), /exactly match/);
  const runtime = createReferenceRuntime({ manifest, handlers, actionGuard });
  const request = route => new Request("https://example.test" + route, {
    method: "POST", body: new URLSearchParams({ title: "task", count: "1", done: "on" }),
  });
  assert.equal(await (await runtime.handle(new Request("https://example.test/shared"))).text(), html);
  for (const route of ["/feature000/create0", "/feature001/create0"]) {
    assert.equal(await (await runtime.handle(request(route))).text(), route);
  }
  assert.equal((await runtime.handle(request("/feature002/create0"))).status, 404);
  const restored = createReferenceRuntime({ manifest: full.manifest, handlers: all, actionGuard });
  assert.equal(await (await restored.handle(request("/feature002/create0"))).text(), "restored");
});

test("unproven forms, overrides, dynamic pages and failures outside the selection block publication", async t => {
  const { root, html, publish, view } = await workspace(t);
  for (const features of [[], ["missing"], [...selected, ...selected]]) {
    assert.equal((await compilePartialProject({ root }, features)).failure.code, "partial.selection_invalid");
  }
  for (const extra of ['<form method="post" id="unlinked" action="/lost"></form>',
    '<button form="form0" formaction="/lost">Submit</button>', '<base href="https://example.test/">',
    "<script></script>", '<form method="post" id="different" action="/feature001/create0"></form>']) {
    await publish(html + extra);
    const result = await compilePartialProject({ root }, selected);
    assert.equal(result.ok, false, extra);
    if (result.kind === "diagnostics") { assert.equal(result.report.status, "failed"); continue; }
    assert.match(result.failure.code, /^partial\./u);
  }
  await publish(html);
  const config = path.join(root, "mensor.project.jsonc");
  const project = JSON.parse(await readFile(config, "utf8"));
  await writeFile(config, JSON.stringify({ ...project, emitPages: false }));
  assert.equal((await compilePartialProject({ root }, selected)).failure.code, "partial.page_missing");
  await writeFile(config, JSON.stringify(project));
  await writeFile(view(2), (await readFile(view(2), "utf8")).replace('name="title"', 'name="other"'));
  assert.equal((await compilePartialProject({ root }, selected)).kind, "diagnostics");
  const external = fileURLToPath(new URL("../../../fixtures/valid/hono-static-tasks/", import.meta.url));
  assert.equal((await compilePartialProject({ root: external }, ["tasks"])).failure.code, "runtime_manifest.external");
});

test("CLI reserves a fresh output directory and keeps full and partial artifacts separate", async t => {
  const { root, cli, publish, html } = await workspace(t);
  const full = await cli("compile", "--json");
  assert.equal(full.code, 0);
  const flags = ["--feature", ...selected, "--json"];
  assert.equal((await cli("compile", ...flags)).code, 2);
  assert.equal((await cli("check", ...flags, "--out", "bad")).code, 2);
  const args = ["compile", ...flags, "--out", ".mensor/trial"];
  const result = await cli(...args);
  assert.equal(result.code, 0, result.stdout);
  const read = name => readFile(path.join(root, ".mensor", name), "utf8");
  assert.equal(await read("trial/manifest.json"), result.stdout);
  const reasons = JSON.parse(await read("trial/inclusion.json"));
  assert.equal(reasons.manifestDigest, "sha256:" + createHash("sha256").update(result.stdout).digest("hex"));
  assert.equal((await cli(...args)).code, 3);
  assert.equal((await cli("compile", ...flags, "--out", ".mensor/manifest.json")).code, 2);
  await publish(html + "<form></form>");
  assert.equal((await cli("compile", ...flags, "--out", ".mensor/unsafe")).code, 2);
  assert.ok(!(await readdir(path.join(root, ".mensor"))).includes("unsafe"));
  assert.equal(await read("manifest.json"), full.stdout);
  assert.equal(await read("trial/manifest.json"), result.stdout);
});

test("bundle emits the exact individual CLI artifacts and retains the complete graph for partial releases", async t => {
  const { root, cli } = await workspace(t);
  const read = file => readFile(path.join(root, file), "utf8");
  const full = await cli("compile", "--json");
  const partial = await cli("compile", "--feature", ...selected, "--out", ".mensor/reference", "--json");
  const impact = await cli("impact-index", "--json");
  for (const result of [full, partial, impact]) assert.equal(result.code, 0, result.stdout);
  const expectedIndex = await indexProjectImpact({ root });
  assert.ok(expectedIndex.ok);
  const artifact = await compileDeploymentArtifacts({ root }, selected);
  assert.ok(artifact.ok);
  assert.deepEqual(artifact.index, expectedIndex.index);
  assert.equal(artifact.index.snapshot.report.actions.length, 3);
  assert.equal(artifact.manifest.actions.length, 2);
  assert.equal(artifact.manifest.analysisId, artifact.index.snapshot.report.analysisId);
  assert.equal((await compileDeploymentArtifacts({ root }, [])).failure.code, "partial.selection_invalid");

  for (const [dir, flags, expected] of [
    [".mensor/all", [], full], [".mensor/subset", ["--feature", ...selected], partial],
  ]) {
    const args = ["bundle", "--out", dir, "--json", ...flags];
    const result = await cli(...args);
    assert.equal(result.code, 0, result.stdout);
    assert.equal(result.stdout, expected.stdout);
    const again = await cli(...args);
    assert.equal(again.code, 3);
    assert.equal(JSON.parse(again.stdout).failure.code, "cli.bundle_write_failed");
    assert.equal(await read(dir + "/manifest.json"), expected.stdout);
    assert.equal(await read(dir + "/impact.json"), impact.stdout);
    const names = ["impact.json", "manifest.json"];
    if (flags.length) {
      names.push("inclusion.json");
      assert.equal(await read(dir + "/inclusion.json"), await read(".mensor/reference/inclusion.json"));
    }
    assert.deepEqual((await readdir(path.join(root, dir))).sort(), names.sort());
    const rollout = await cli("rollout", "--baseline", dir + "/manifest.json", "--current", dir + "/manifest.json",
      "--baseline-index", dir + "/impact.json", "--current-index", dir + "/impact.json", "--json");
    const report = JSON.parse(rollout.stdout);
    const reference = planRollout({
      baseline: expected.stdout, current: expected.stdout,
      baselineIndex: impact.stdout, currentIndex: impact.stdout,
    });
    assert.ok(reference.ok);
    assert.deepEqual(report, reference.value);
    assert.equal(rollout.code, report.status === "planned" ? 0 : report.status === "blocked" ? 1 : 2);
    assert.deepEqual(report.units, []);
    assert.equal(report.baselineIndex, report.currentIndex);
  }
});

test("bundle never publishes invalid selections, unsafe destinations or failing projects", async t => {
  const { root, cli, view } = await workspace(t);
  for (const args of [[], ["--out", "../escape"], ["--out", ".mensor/manifest.json"],
    ["--out", "bad", "--feature", "missing"], ["--out", "bad", "--feature", ...selected, "--feature", ...selected]]) {
    assert.equal((await cli("bundle", ...args, "--json")).code, 2);
  }
  await writeFile(view(2), (await readFile(view(2), "utf8")).replace('name="title"', 'name="unexpected"'));
  const result = await cli("bundle", "--out", "bad", "--feature", ...selected, "--json");
  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.stdout).status, "failed");
  assert.ok(!(await readdir(root)).includes("bad"));
});
