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

async function persistentWorkspace(t) {
  const app = await workspace(t);
  const { root } = app;
  for (const i of [0,1,2]) {
    const file = path.join(root,"src/features/feature00" + i,"feature.mensor.jsonc");
    const feature = JSON.parse(await readFile(file,"utf8"));
    feature.version = 2;
    feature.actions[0].persistentId = "act_0000000" + i;
    await writeFile(file, JSON.stringify(feature));
  }
  return app;
}

test("v2 selection binds both shared POSTs, full inventory and the exact selected page", async t => {
  const { buildRevision, prepareReview, rules } = await import("@0disoft/mensor-compiler");
  const { root, html } = await persistentWorkspace(t);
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

async function compositionWorkspace(t) {
  const { buildRevision, composeRevisions, prepareReview, rules } = await import("@0disoft/mensor-compiler");
  const { runCli } = await import("../../cli/dist/src/public.js");
  const app = await persistentWorkspace(t);
  const { root, view, publish, html } = app;
  const read = file => readFile(path.join(root,file),"utf8");
  const write = (file,data) => writeFile(path.join(root,file),JSON.stringify(data));
  const closed = text => text.replaceAll('<input name="title" required>','<input name="title" type="hidden" value="x">')
    .replaceAll('<input name="count" type="number" required>','<input name="count" type="hidden" value="1">');
  await publish(closed(html));
  await writeFile(view(2),closed(await readFile(view(2),"utf8")));
  const build = async (directory,features,parent) => {
    const result = await buildRevision({root,output:directory,features,parent});
    return {directory,id:result.id};
  };
  const base = await build("base",undefined,null);
  const full = await build("full",undefined,base);
  const inventoryId = JSON.parse(await read("full/release.json")).inventoryId;
  const part = (directory,i,parent=base) => build(directory,["feature00"+i],parent);
  const parts = [];
  for (const i of [0,1,2]) parts.push(await part("part"+i,i));
  async function compose(parts,output) {
    await write("parts.json",{schemaVersion:1,inventoryId,parts});
    return composeRevisions(root,"parts.json",output);
  }
  async function cli(...args) {
    let out = "";
    const code = await runCli({cwd:root,argv:["compose",".","--parts","parts.json","--json",...args],
      stdout:s=>{out+=s;},stderr:assert.fail});
    return {code,data:JSON.parse(out)};
  }
  async function review(current) {
    await write("review.json",{schemaVersion:1,policy:rules,baseline:base,current,scope:"tasks",
      history:{known:true,reason:"checked",active:[]},atomic:[]});
    return prepareReview(root,"review.json");
  }
  return {...app,read,write,compose,part,parts,cli,base,full,review};
}

test("composition proves each nonempty subset in every order and exports the full build exactly", async t => {
  const { compose,parts,root,read,full,review,cli } = await compositionWorkspace(t);
  const canonical = await review(full);
  const expected = canonical.verify(JSON.stringify(canonical.summary.template));
  assert.equal(expected.status,"passed");
  function permutations(items) {
    return items.length ? items.flatMap(x=>permutations(items.filter(y=>y!==x)).map(rest=>[x,...rest])) : [[]];
  }
  let checked = 0;
  for (let mask=1;mask<8;mask++) {
    const chosen = parts.filter((_,i)=>mask & (1<<i));
    let previous;
    for (const order of permutations(chosen)) {
      const report = await compose(order);
      checked++;
      if (previous) assert.deepEqual(report,previous);
      previous = report;
      const complete = Boolean((mask & 3) && (mask & 4));
      assert.equal(report.status,complete?"complete":"manual");
      assert.equal(report.releaseId,complete?full.id:null);
      assert.deepEqual(report.state,complete?canonical.summary.target:null);
      if (!complete) assert.ok(report.missing.some(route=>route.startsWith("POST ")));
    }
  }
  assert.equal(checked,15);
  const report = await compose(parts);
  assert.equal(report.routes.length,5);
  assert.equal(report.routes.find(r=>r.route==="GET /shared").providers.length,2);
  assert.equal(report.routes.filter(r=>r.action && r.providers.length===2).length,2);
  assert.deepEqual(await compose([...parts,parts[0]]),report);
  assert.deepEqual(await cli("--out","union"),{code:0,data:report});
  const files = await readdir(path.join(root,"full"));
  assert.deepEqual(await readdir(path.join(root,"union")),files);
  for (const file of files) assert.equal(await read("union/"+file),await read("full/"+file));
  const prepared = await review({directory:"union",id:report.releaseId});
  assert.deepEqual(prepared.summary.target,canonical.summary.target);
  const { packReview, preparePackedReview } = await import("@0disoft/mensor-compiler");
  const pack = await packReview(root,"review.json","composed.pack");
  assert.equal(pack.bodies,2);
  assert.equal(pack.evidence,2);
  const portable = await preparePackedReview(root,"composed.pack");
  const order = JSON.stringify(prepared.summary.template);
  assert.deepEqual(portable.summary,prepared.summary);
  assert.deepEqual(portable.verify(order),prepared.verify(order));
  assert.equal(prepared.verify(JSON.stringify(prepared.summary.template)).status,expected.status);
  await assert.rejects(compose(parts,"union"),{code:"EEXIST"});
  await assert.rejects(compose(parts,"part0/nested"),/outside/);
});

test("composition refuses gaps, different parents, wrong pins and tampered POST or handler evidence", async t => {
  const { compose,parts,part,full,cli,root,read,write } = await compositionWorkspace(t);
  const gap = await compose(parts.slice(0,2),"gap");
  assert.deepEqual(gap.missing,["GET /other","POST /feature002/create0"]);
  assert.deepEqual(await cli("--out","gap"),{code:2,data:gap});
  await assert.rejects(readdir(path.join(root,"gap")),{code:"ENOENT"});
  const other = await part("other",2,null);
  const lineage = await compose([parts[0],other],"unsafe");
  assert.equal(lineage.status,"failed");
  assert.ok(lineage.conflicts.some(c=>c.kind==="lineage"));
  assert.equal((await cli()).code,1);
  await assert.rejects(readdir(path.join(root,"unsafe")),{code:"ENOENT"});
  await assert.rejects(compose([full]),/partial/);
  await assert.rejects(compose([{...parts[1],id:parts[0].id},parts[0]]),/digest mismatch/);
  const file = "part2/manifest.json";
  const original = await read(file);
  for (const change of [m=>m.actions.pop(),m=>{m.actions[0].handlerId="act_00000001";}]) {
    const manifest = JSON.parse(original);
    change(manifest);
    await write(file,manifest);
    await assert.rejects(compose(parts,"tampered"),/component mismatch/);
  }
  await assert.rejects(readdir(path.join(root,"tampered")),{code:"ENOENT"});
});

test("composition identifies conflicting pages, owners and codecs without exposing original HTML", async t => {
  const { part,parts,compose,read,write,publish,view } = await compositionWorkspace(t);
  const check = async (directory,kind) => {
    const changed = await part(directory,0);
    const result = await compose([...parts,changed]);
    assert.equal(result.status,"failed");
    assert.equal(result.state,null);
    assert.ok(result.conflicts.some(c=>c.kind==="inventory"));
    assert.ok(result.conflicts.some(c=>c.kind===kind));
    assert.equal(JSON.stringify(result).includes("private-markup"),false);
    assert.deepEqual(await compose([changed,...parts]),result);
  };
  const html = await readFile(view(0),"utf8");
  await publish(html+"<!--private-markup-->");
  await check("changed-page","page");
  await publish(html);
  const file = "src/features/feature000/feature.mensor.jsonc";
  const feature = JSON.parse(await read(file));
  feature.actions[0].input.schema.properties.count.maximum = 50;
  await write(file,feature);
  await check("changed-contract","registration");
  feature.actions[0].persistentId = "act_77777777";
  await write(file,feature);
  await check("changed-owner","owner");
});

test("explanation lists both shared-page candidates and only actual recomposition closes gaps", async t => {
  const { explainComposition } = await import("@0disoft/mensor-compiler");
  const { validateCompositionExplanationV1 } = await import("@0disoft/mensor-contract");
  const { root, parts, part, compose, full, read } = await compositionWorkspace(t);
  const before = await compose([parts[2]]);
  const files = await readdir(root);
  const input = await read("parts.json");
  const explanation = await explainComposition(root, "parts.json");
  const candidates = ["feature000", "feature001"];
  const routes = ["GET /shared", "POST /feature000/create0", "POST /feature001/create0"];
  assert.deepEqual(explanation, {
    schemaVersion: 1, kind: "composition-explanation", inventoryId: before.inventoryId, status: "manual",
    missing: routes.map(route => ({ route, candidates })),
    features: candidates.map(feature => ({ feature, routes })),
  });
  assert.equal(validateCompositionExplanationV1(explanation), true);
  assert.equal(validateCompositionExplanationV1({ ...explanation, releaseId: full.id }), false);
  assert.equal(validateCompositionExplanationV1({ ...explanation, status: "complete" }), false);
  assert.equal(validateCompositionExplanationV1({ ...explanation, status: "failed", features: [] }), false);
  assert.equal(validateCompositionExplanationV1({ ...explanation, missing: [{ route: routes[0], candidates: ["a", "a"] }] }), false);
  assert.deepEqual(await readdir(root), files);
  assert.equal(await read("parts.json"), input);
  assert.deepEqual(await compose([parts[2], parts[2]]), before);
  assert.deepEqual(await explainComposition(root, "parts.json"), explanation);
  for (const [i, suggestion] of explanation.features.entries()) {
    const rebuilt = await part("rebuilt" + i, Number(suggestion.feature.slice(-1)));
    const output = "completed" + i;
    const result = await compose([parts[2], rebuilt], output);
    assert.equal(result.status, "complete");
    assert.equal(result.releaseId, full.id);
    for (const name of await readdir(path.join(root, "full"))) {
      assert.equal(await read(output + "/" + name), await read("full/" + name));
    }
    const done = await explainComposition(root, "parts.json");
    assert.equal(done.status, "complete");
    assert.deepEqual(done.missing, []);
    assert.deepEqual(done.features, []);
  }
});

test("overlapping providers never duplicate suggestions and conflicts suppress them", async t => {
  const { explainComposition } = await import("@0disoft/mensor-compiler");
  const { root, parts, part, compose, view, read, write } = await compositionWorkspace(t);
  const explain = async refs => {
    const report = await compose(refs);
    const answer = await explainComposition(root, "parts.json");
    assert.equal(answer.status, report.status);
    assert.deepEqual(answer.missing.map(row => row.route), report.missing);
    return answer;
  };
  const gap = await explain([parts[0], parts[1]]);
  assert.deepEqual(gap.features, [{ feature: "feature002", routes: ["GET /other", "POST /feature002/create0"] }]);
  assert.deepEqual(await explain([parts[1], parts[0], parts[1]]), gap);
  const fork = await part("fork", 1, null);
  const checkBlocked = async refs => {
    const blocked = await explain(refs);
    assert.equal(blocked.status, "failed");
    assert.ok(blocked.missing.length > 0);
    assert.ok(blocked.missing.every(row => row.candidates.length === 0));
    assert.deepEqual(blocked.features, []);
    assert.ok(!JSON.stringify(blocked).includes("private-markup"));
  };
  await checkBlocked([parts[0], fork]);
  await writeFile(view(2), (await readFile(view(2), "utf8")) + "<!--private-markup-->");
  await checkBlocked([parts[0], await part("changed", 2)]);
  const inventoryId = JSON.parse(await read("full/release.json")).inventoryId;
  await write("parts.json", { schemaVersion: 1, inventoryId, parts: [parts[0]] });
  await write("part0/submissions.json", []);
  await assert.rejects(explainComposition(root, "parts.json"), /component mismatch/u);
});

test("an action with no provable emitted page has no candidate even when its label is known", async t => {
  const { buildRevision, explainComposition } = await import("@0disoft/mensor-compiler");
  const { root } = await persistentWorkspace(t);
  const file = path.join(root, "src/features/feature002/feature.mensor.jsonc");
  const data = JSON.parse(await readFile(file, "utf8"));
  delete data.actions[0].form.documentPath;
  await writeFile(file, JSON.stringify(data));
  const options = { root, parent: null };
  const { id, inventoryId } = await buildRevision({ ...options, output: "partial", features: ["feature000"] });
  await writeFile(path.join(root, "parts.json"), JSON.stringify({
    schemaVersion: 1, inventoryId, parts: [{ directory: "partial", id }],
  }));
  const result = await explainComposition(root, "parts.json");
  assert.equal(result.status, "manual");
  assert.deepEqual(result.missing, [{ route: "POST /feature002/create0", candidates: [] }]);
  assert.deepEqual(result.features, []);
  await assert.rejects(buildRevision({ ...options, output: "invalid", features: ["feature002"] }), /No emitted static page/u);
});

test("partial builds preserve their feature selection when callers reuse one list", async t => {
  const { root } = await workspace(t);
  for (const compile of [compilePartialProject,compileDeploymentArtifacts]) {
    const features = ["feature000"];
    const shared = compile({root},features);
    features[0] = "feature002";
    const other = compile({root},features);
    features.length = 0;
    const [first,second] = await Promise.all([shared,other]);
    assert.equal(first.ok,true);
    assert.equal(second.ok,true);
    assert.deepEqual(first.manifest.pages.map(page=>page.path),["/shared"]);
    assert.deepEqual(second.manifest.pages.map(page=>page.path),["/other"]);
    assert.deepEqual(first,await compile({root},["feature000"]));
    assert.deepEqual(second,await compile({root},["feature002"]));
  }
});
