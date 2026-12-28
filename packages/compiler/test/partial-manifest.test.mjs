import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkRetentionFiles, compileDeploymentArtifacts, compilePartialProject, compileProject, indexProjectImpact, planRollout, planRolloutFiles, verifyRolloutOrderFiles } from "@0disoft/mensor-compiler/migration-v1";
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

const dirs = ["--baseline-bundle","old","--current-bundle","next"];
const files = ["--baseline","old/manifest.json","--current","next/manifest.json",
  "--baseline-index","old/impact.json","--current-index","next/impact.json"];

test("full and shared-page bundles match explicit plans, templates and verification byte for byte", async t => {
  for (const extra of [[],["--feature","feature000"]]) {
    const {root,cli,html,publish,view} = await workspace(t);
    const fixed = text => text.replaceAll('<input name="title" required>','<input type="hidden" name="title" value="task">')
      .replaceAll('<input name="count" type="number" required>','<input type="hidden" name="count" value="1">');
    await writeFile(view(2),fixed(await readFile(view(2),"utf8")));
    await publish(fixed(html));
    assert.equal((await cli("bundle","--out","old",...extra)).code,0);
    await publish(fixed(html) + "<!-- changed -->");
    assert.equal((await cli("bundle","--out","next",...extra)).code,0);
    const retained = ["--retained","old/manifest.json","--json"];
    const previous = await cli("retention-check",...files.slice(0,4),...retained);
    assert.equal(previous.code,0,previous.stdout);
    assert.deepEqual(await cli("retention-check",...dirs,...retained),previous);
    const template = await cli("rollout",...dirs,"--order-template");
    assert.equal(template.code,0,template.stderr);
    assert.deepEqual(JSON.parse(template.stdout).forward,[["GET /shared"]]);
    await writeFile(path.join(root,"order.json"),template.stdout);
    for (const flags of [[],["--json"],["--explain"],["--order-template"],["--explain-json"],
      ["--verify-order","order.json","--explain-json"],
      ["--verify-orders","order.json","--verify-orders","order.json","--json"],
      ["--verify-order","order.json","--json"],["--verify-order","order.json","--explain"]]) {
      const expected = await cli("rollout",...files,...flags);
      assert.equal(expected.code,0,expected.stderr);
      assert.deepEqual(await cli("rollout",...dirs,...flags),expected);
    }
    const options = {root,baselineBundle:"old/",currentBundle:"next"};
    const missing = await cli("rollout",...dirs,"--renames","missing.json","--json");
    assert.equal(missing.code,3);
    assert.equal(JSON.parse(missing.stdout).failure.code,"path.missing");
    const planned = await planRolloutFiles(options);
    assert.ok(planned.ok);
    assert.deepEqual(planned.report,JSON.parse((await cli("rollout",...files,"--json")).stdout));
    const verified = await verifyRolloutOrderFiles({...options,order:"order.json"});
    assert.equal(verified.report.status,"verified");
    await writeFile(path.join(root,"next/impact.json"),await readFile(path.join(root,"old/impact.json")));
    const stale = await cli("rollout",...dirs,"--order-template","--json");
    assert.equal(stale.code,2);
    assert.match(JSON.parse(stale.stdout).failure.message,/passing impact index/);
    assert.equal((await planRolloutFiles({...options,baseline:"old/manifest.json"})).failure.code,"bundle.inputs_invalid");
  }
});

test("partial inclusion is optional but a present record must match the selected and shared actions", async t => {
  const {root,cli,html,publish} = await workspace(t);
  const create = async dir => assert.equal((await cli("bundle","--out",dir,"--feature","feature000")).code,0);
  await create("old");
  await publish(html + "<!-- changed -->");
  await create("next");
  const file = path.join(root,"next/inclusion.json");
  const original = await readFile(file,"utf8");
  const reference = await cli("rollout",...files,"--json");
  assert.equal(JSON.parse(reference.stdout).status,"manual");
  assert.deepEqual(await cli("rollout",...dirs,"--json"),reference);
  const invalid = ["null","{","/* comment */"+original,'{"actions":[],'+original.slice(1),
    await readFile(path.join(root,"old/inclusion.json"),"utf8")];
  for (const mutate of [
    r=>{r.analysisId="other";},r=>{r.manifestDigest="other";},r=>{r.features=[];},
    r=>r.features.push("feature000"),r=>{r.features=["feature002"];},r=>{r.actions.pop();},
    r=>{r.actions[1].reason="selected";},r=>{r.actions[1].page="/other";},r=>{r.actions[1].formId="form0";},
    r=>{r.actions[1].key=r.actions[0].key;},r=>{r.extra=true;},
  ]) {
    const record=JSON.parse(original);
    mutate(record);
    invalid.push(JSON.stringify(record));
  }
  for (const text of invalid) {
    await writeFile(file,text);
    const result = await cli("rollout",...dirs,"--json");
    assert.equal(result.code,2);
    assert.match(JSON.parse(result.stdout).failure.message,/Current inclusion.json is invalid/);
  }
  assert.deepEqual(await cli("rollout",...files,"--json"),reference);
  await rm(file);
  assert.deepEqual(await cli("rollout",...dirs,"--json"),reference);
  await writeFile(path.join(root,"old/inclusion.json"),original);
  const result = await cli("rollout",...dirs,"--json");
  assert.match(JSON.parse(result.stdout).failure.message,/Baseline inclusion.json is invalid/);
});

test("bundle options require one pair with no individual paths and stay inside the root",async t=>{
  const {cli,root} = await workspace(t);
  for (const args of [["check",...dirs],["compatibility",...dirs],["rollout",...dirs.slice(0,2)],
    ["rollout",...dirs.slice(2)],["rollout",...dirs,...dirs],["rollout",...dirs,"--config","file"],
    ...files.filter((_,i)=>i%2===0).map(flag=>["rollout",...dirs,flag,"file"])]) {
    const result = await cli(...args,"--json");
    assert.equal(result.code,2);
    assert.equal(JSON.parse(result.stdout).failure.code,"cli.usage_invalid");
  }
  for (const dir of ["../outside","old/../next",root,"/absolute","C:\\outside"]) {
    const result=await cli("rollout","--baseline-bundle",dir,"--current-bundle","next","--json");
    assert.equal(result.code,2);
    assert.equal(JSON.parse(result.stdout).failure.kind,"configuration");
  }
});

test("retention checks never treat a partial bundle as a complete POST registry",async t=>{
  const {cli}=await workspace(t);
  assert.equal((await cli("bundle","--out","full")).code,0);
  assert.equal((await cli("bundle","--out","part","--feature","feature000")).code,0);
  const args=["retention-check","--baseline","full/manifest.json","--current","part/manifest.json",
    "--retained","full/manifest.json","--json"];
  const result=await cli(...args);
  assert.equal(result.code,2);
  const [row]=JSON.parse(result.stdout).retained;
  assert.deepEqual(row.baseline.unconfirmedPaths,[]);
  assert.deepEqual(row.current.unconfirmedPaths,["/feature002/create0"]);
  assert.equal(row.current.comparison.status,"incompatible");
  assert.equal(row.current.status,"unknown");
});

test("retention bundles bind each server to its own index, completion marker and inclusion", async t => {
  const {root,cli,html,publish} = await workspace(t);
  assert.equal((await cli("bundle","--out","old")).code,0);
  await publish(html+"<!-- revised -->");
  assert.equal((await cli("bundle","--out","next","--feature","feature000")).code,0);
  const run = (...extra) => cli("retention-check",...dirs,"--retained","old/manifest.json",...extra);
  const explicit = (...extra) => cli("retention-check",...files.slice(0,4),"--retained","old/manifest.json",...extra);
  const options = {root,baselineBundle:"old",currentBundle:"next",retained:[{manifest:"old/manifest.json"}]};
  for (const mode of [[],["--explain"],["--json"]]) {
    assert.deepEqual(await run(...mode),await explicit(...mode));
    assert.deepEqual(await run("--full-server","baseline",...mode),await explicit("--full-server","baseline",...mode));
  }
  const report = JSON.parse((await run("--full-server","baseline","--json")).stdout);
  assert.deepEqual(await checkRetentionFiles({...options,fullServers:["baseline"]}),{ok:true,report});
  const row = report.retained[0];
  assert.equal(row.baseline.scope,"declared-full");
  assert.equal(row.current.scope,"unconfirmed");
  assert.equal(row.current.comparison.status,"incompatible");
  assert.equal(row.current.status,"unknown");
  assert.deepEqual(row.current.unconfirmedPaths,["/feature002/create0"]);
  assert.equal(row.current.comparison.forms.filter(f=>f.page==="/shared").length,2);
  for (const [left,right,side] of [["old","next","current"],["next","old","baseline"]]) {
    const conflict = await cli("retention-check","--baseline-bundle",left,"--current-bundle",right,
      "--retained","unread","--full-server",side,"--json");
    assert.equal(conflict.code,2);
    assert.match(JSON.parse(conflict.stdout).failure.message,new RegExp("Omit --full-server "+side));
  }
  for (const flags of [dirs.slice(0,2),dirs.slice(2),[...dirs,...dirs],[...dirs,"--renames","moves"],
    ...files.filter((_,i)=>i%2===0).map(key=>[...dirs,key,"private"])]) {
    const result = await cli("retention-check",...flags,"--retained","old/manifest.json","--json");
    assert.equal(result.code,2);
    assert.equal(JSON.parse(result.stdout).failure.code,"cli.usage_invalid");
    assert.doesNotMatch(result.stdout,/private/);
  }
  for (const extra of [{baseline:"old/manifest.json"},{currentIndex:"bad"},{currentBundle:undefined},
    {baselineBundle:"../old"},{renames:"moves"}]) {
    const result = await checkRetentionFiles({...options,...extra});
    assert.equal(result.ok,false);
    assert.equal(result.failure.kind,"configuration");
  }
  const modes = await run("--explain","--json");
  assert.equal(modes.code,2);
  assert.match(JSON.parse(modes.stdout).failure.message,/--baseline-bundle/);
  const file = name => path.join(root,"next",name);
  const index = await readFile(file("impact.json"),"utf8");
  const inclusion = await readFile(file("inclusion.json"),"utf8");
  await writeFile(file("impact.json"),await readFile(path.join(root,"old/impact.json")));
  await writeFile(file("inclusion.json"),"{}");
  const stale = await run("--json");
  assert.equal(stale.code,2);
  assert.match(JSON.parse(stale.stdout).failure.message,/passing impact index/);
  await writeFile(file("impact.json"),index);
  const modified = JSON.parse(inclusion);
  modified.actions[1].formId = "wrong";
  await writeFile(file("inclusion.json"),JSON.stringify(modified));
  const tampered = await run("--full-server","current","--json");
  assert.equal(tampered.code,2);
  assert.match(JSON.parse(tampered.stdout).failure.message,/Current inclusion.json is invalid/);
  await rm(file("inclusion.json"));
  assert.deepEqual(await run("--json"),await explicit("--json"));
  const confirmed = await run("--full-server","current","--json");
  assert.equal(confirmed.code,1);
  assert.deepEqual(confirmed,await explicit("--full-server","current","--json"));
  await rm(file("impact.json"));
  const missing = await run("--json");
  assert.equal(missing.code,3);
  assert.equal(JSON.parse(missing.stdout).failure.code,"bundle.impact_missing");
  await rm(file("manifest.json"));
  const incomplete = await run("--json");
  assert.equal(incomplete.code,3);
  assert.equal(JSON.parse(incomplete.stdout).failure.code,"bundle.incomplete");
});

test("v2 selection binds both shared POSTs, full inventory and the exact selected page", async t => {
  const { buildRevision, prepareReview, rules } = await import("@0disoft/mensor-compiler");
  const { root, html } = await workspace(t);
  for (const i of [0,1,2]) {
    const file = path.join(root,"src/features/feature00" + i,"feature.mensor.jsonc");
    const feature = JSON.parse(await readFile(file,"utf8"));
    feature.version = 2;
    feature.actions[0].persistentId = "act_0000000" + i;
    await writeFile(file, JSON.stringify(feature));
  }
  const initial = await buildRevision({root,output:"base",parent:null});
  const baseline = {directory:"base",id:initial.id};
  const part = await buildRevision({root,output:"selected",parent:baseline,features:selected});
  assert.deepEqual(part.inclusion.map(row => row.reason), ["selected","shared-page"]);
  const read = async file => JSON.parse(await readFile(path.join(root,"selected",file),"utf8"));
  const manifest = await read("manifest.json");
  assert.equal((await read("inventory.json")).actions.length,3);
  assert.equal(manifest.pages[0].html,html);
  assert.deepEqual(manifest.actions.map(a => a.id),["act_00000000","act_00000001"]);
  await writeFile(path.join(root,"review.json"),JSON.stringify({schemaVersion:1,baseline,
    current:{directory:"selected",id:part.id},policy:rules,scope:"shared",atomic:[],
    history:{known:true,reason:"checked",active:[]}}));
  const p = await prepareReview(root,"review.json");
  assert.notEqual(p.verify(JSON.stringify(p.summary.template)).status,"passed");
  manifest.actions.pop();
  await writeFile(path.join(root,"selected/manifest.json"),JSON.stringify(manifest,null,2)+"\n");
  await assert.rejects(prepareReview(root,"review.json"),/component mismatch/);
});
