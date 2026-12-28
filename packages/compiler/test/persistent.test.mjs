import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildRevision, checkProject, prepareReview, rules, traceImpact, compareEvidence,
  migrateFeature, draftIdentityMap } from "@0disoft/mensor-compiler";
import { createReferenceRuntime } from "../../reference-runtime/dist/src/public.js";
import { runCli } from "../../cli/dist/src/public.js";
import { parseCheckOutputV4, parseImpactIndexV2, parseRuntimeManifestV3, parseEvidenceSnapshotV2,
  serializeRuntimeManifestV2, actionRegistryKey } from "@0disoft/mensor-contract";

const id = "act_00000001";
async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-stage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL("../../../examples/dogfood-tasks/", import.meta.url), root, { recursive: true });
  const write = (file, value) => writeFile(path.join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  const read = file => readFile(path.join(root, file), "utf8");
  const feature = "src/features/tasks/feature.mensor.jsonc";
  const original = await read(feature);
  const source = JSON.parse(original);
  source.version = 2;
  const action = source.actions[0];
  action.persistentId = id;
  action.form.documentPath = "/";
  const save = () => write(feature, source);
  async function create(directory, parent, values = ["red"], features) {
    const choice = { kind: "enum", values };
    action.input.schema.properties.title = choice;
    action.input.formCodec.bindings[0] = { name: "title", path: ["title"], decode: choice };
    await save();
    await write("src/features/tasks/views/index.html",
      '<form id="create-task" method="post" action="' + action.route.path + '"><select name="title" required>' +
      values.map(v => '<option value="' + v + '">Choice</option>').join("") + '</select></form>');
    const result = await buildRevision({ root, output: directory, parent, features });
    return { directory, id: result.id };
  }
  async function cli(...argv) {
    let out = "";
    const code = await runCli({ cwd: root, argv: [...argv,"--json"], stdout: s => { out += s; }, stderr: assert.fail });
    return { code, data: JSON.parse(out) };
  }
  async function review(baseline, current, active = [], known = true, scope = "tasks") {
    await write("review.json", { schemaVersion: 1, policy: rules, baseline, current, atomic: [], scope,
      history: { active, known, reason: "deployment log" } });
    return prepareReview(root, "review.json");
  }
  return { root, source, original, read, write, save, action, create, cli, review };
}

test("v2 dogfood binds handlers and guards to identity across label moves", async t => {
  const { root, read, save, source, action, create, original } = await setup(t);
  await assert.rejects(checkProject({ root }));
  const old = await create("old", null);
  action.id = "renamed";
  await create("new", old);
  const current = parseRuntimeManifestV3(await read("new/manifest.json")).value;
  const before = await read("old/impact.json"), after = await read("new/impact.json");
  const index = parseImpactIndexV2(after).value;
  assert.ok(parseEvidenceSnapshotV2(JSON.stringify(index.snapshot)).ok);
  assert.ok(parseCheckOutputV4(JSON.stringify(index.snapshot.report)).ok);
  assert.equal(current.actions[0].handlerId, id);
  assert.equal(index.snapshot.targets[0].persistentId, id);
  index.snapshot.targets[0].persistentId = "act_22222222";
  assert.equal(parseImpactIndexV2(JSON.stringify(index)).ok, false);
  const comparison = compareEvidence(JSON.stringify(JSON.parse(before).snapshot), JSON.stringify(JSON.parse(after).snapshot));
  assert.equal(comparison.changes.some(c => ["removed","added"].includes(c.kind)), false);
  assert.deepEqual(comparison.moves, [{persistentId:id,before:["tasks","tasks.create"],after:["tasks","renamed"]}]);
  assert.equal(traceImpact(before, after).schemaVersion, 2);
  const calls = [];
  const handlers = { [id]: ctx => { calls.push(ctx.actionId); return { kind: "html", body: ctx.input.title }; } };
  const guards = { [id]: ctx => { calls.push(ctx.actionId); return { allowed: true }; } };
  assert.throws(() => createReferenceRuntime({ manifest: current, handlers, guards: { old: guards[id] } }));
  assert.throws(() => createReferenceRuntime({ manifest: current, handlers: { old: handlers[id] }, guards }));
  const runtime = createReferenceRuntime({ manifest: current, handlers, guards });
  assert.equal((await runtime.handle(new Request("https://app/"))).status, 200);
  const post = title => new Request("https://app/tasks", { method: "POST", body: new URLSearchParams({ title }) });
  assert.equal(await (await runtime.handle(post("red"))).text(), "red");
  assert.deepEqual(calls, [id, id]);
  assert.equal((await runtime.handle(post("blue"))).status, 400);
  const denied = createReferenceRuntime({ manifest: current, handlers,
    guards: { [id]: () => ({ allowed: false, status: 403 }) } });
  assert.equal((await denied.handle(post("red"))).status, 403);
  const prior = JSON.parse(await read("old/manifest.json"));
  prior.manifestVersion = 2;
  prior.producer.version = "1.23.0";
  const tuple = actionRegistryKey(prior.actions[0].key);
  prior.actions[0].id = prior.actions[0].handlerId = tuple;
  const draft = draftIdentityMap(serializeRuntimeManifestV2(prior), [tuple]);
  assert.throws(() => migrateFeature(original, JSON.stringify(draft)));
  draft[0].owner = "Tasks";
  assert.equal(migrateFeature(original, JSON.stringify(draft)).actions[0].persistentId, draft[0].persistentId);
  source.actions.push({ ...action, id: "other" });
  await save();
  await assert.rejects(checkProject({ root }));
});

test("context binds scope and history, empty differs from unknown, stale orders fail closed", async t => {
  const { create, review, cli, write, action } = await setup(t);
  const older = await create("older", null, ["red","private-value"]);
  const old = await create("old", older);
  action.id = "renamed";
  const current = await create("current", old);
  const p = await review(old, current);
  const order = JSON.stringify(p.summary.template);
  assert.equal(p.verify(order).status, "passed");
  await write("order.json", order);
  const args = ["release-review",".","--context","review.json","--verify-order","order.json"];
  assert.equal((await cli(...args)).code, 0);
  assert.equal((await cli(...args,"--full-server","baseline")).code, 2);
  assert.equal((await cli("rollout","--baseline","old")).code, 2);
  assert.throws(() => p.verify(order.replace('"schemaVersion":2', '"schemaVersion":2,"schemaVersion":2')));
  assert.throws(() => p.verify(JSON.stringify({ ...p.summary.template, forward: [["GET /bogus"]] })));
  const unknown = await review(old, current, [], false);
  assert.throws(() => unknown.verify(order));
  assert.equal(unknown.verify(JSON.stringify(unknown.summary.template)).status, "manual");
  const other = await review(old, current, [], true, "other");
  assert.throws(() => other.verify(order));
  const retained = await review(old, current, [older], false);
  assert.throws(() => retained.verify(order));
  const failed = retained.verify(JSON.stringify(retained.summary.template));
  assert.equal(failed.status, "failed");
  assert.equal(JSON.stringify(failed).includes("private-value"), false);
  assert.equal((await cli(...args)).code, 2);
});

test("partial releases cannot lose scope, mix components, omit final marker or revive retired IDs", async t => {
  const { root, create, read, write, review, action } = await setup(t);
  const old = await create("old", null);
  action.persistentId = "act_00000002";
  const next = await create("next", old, ["red"], ["tasks"]);
  const partial = await review(old, next);
  assert.notEqual(partial.verify(JSON.stringify(partial.summary.template)).status, "passed");
  action.persistentId = id;
  await assert.rejects(create("reuse", next), /retired/);
  for (const file of ["manifest.json","inventory.json","impact.json","ledger.json","submissions.json","release.json"]) {
    const target = "next/" + file, data = await read(target);
    await write(target, data + " ");
    await assert.rejects(review(old, next));
    await write(target, data);
  }
  await unlink(path.join(root, "next/release.json"));
  await assert.rejects(review(old, next));
});

test("v2 checks every forward and rollback permutation, including rollback-only conflicts", async t => {
  const { createPerformanceProject } = await import("../../../scripts/lib/performance-projects.mjs");
  const root = await mkdtemp(path.join(tmpdir(), "mensor-orders2-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  await createPerformanceProject(root,{features:2,actions:1,modules:2});
  const features = ["feature000","feature001"];
  async function revision(directory, limit, parent) {
    for (const feature of features) {
      const dir = path.join(root,"src/features",feature);
      const file = path.join(dir,"feature.mensor.jsonc");
      const contract = JSON.parse(await readFile(file,"utf8"));
      contract.version = 2;
      const action = contract.actions[0];
      action.persistentId = "act_" + feature;
      action.form.documentPath = "/" + feature;
      action.input.schema.properties.count.maximum = limit;
      await writeFile(file, JSON.stringify(contract));
      await writeFile(path.join(dir,"views/create0.html"),
        '<form id="create0" method="post" action="' + action.route.path + '">' +
        '<input type="hidden" name="title" value="x"><input type="hidden" name="count" value="' + limit +
        '"><input name="done" type="checkbox" value="on"></form>');
    }
    const { id } = await buildRevision({ root, output: directory, parent });
    return { directory, id };
  }
  const baseline = await revision("old", 2, null);
  const current = await revision("next", 1, baseline);
  const context = { schemaVersion: 1, policy: rules, baseline, current, atomic: [], scope: "both",
    history: { active: [], known: true, reason: "checked" } };
  await writeFile(path.join(root,"review.json"),JSON.stringify(context));
  const review = await prepareReview(root,"review.json");
  const { template } = review.summary;
  assert.equal(template.forward.length, 4);
  const routes = features.flatMap(f => ["GET /"+f, "POST /"+f+"/create0"]);
  function permutations(items) {
    return items.length ? items.flatMap(x => permutations(items.filter(y => x !== y)).map(p => [x,...p])) : [[]];
  }
  for (const direction of ["forward","rollback"]) {
    let passed = 0;
    for (const sequence of permutations(routes)) {
      const safe = features.every(f => (sequence.indexOf("GET /"+f) < sequence.indexOf("POST /"+f+"/create0")) === (direction === "forward"));
      const result = review.verify(JSON.stringify({ ...template, [direction]: sequence.map(r => [r]) }));
      assert.equal(result.status, safe ? "passed" : "failed");
      if (safe) passed++;
      else {
        assert.equal(result.order.conflict.direction, direction);
        assert.equal(result.order.rollback, direction === "forward" ? "unchecked" : "conflict");
      }
    }
    assert.equal(passed, 6);
  }
  context.atomic = [routes.slice(0,2)];
  await writeFile(path.join(root,"review.json"),JSON.stringify(context));
  const grouped = await prepareReview(root,"review.json");
  assert.throws(() => grouped.verify(JSON.stringify(template)));
  assert.equal(grouped.summary.template.forward.length,3);
});

test("historical HTML is digest-bound, never confirms identity, and a bad batch entry is isolated", async t => {
  const { createHash } = await import("node:crypto");
  const { root, create, review, read, write } = await setup(t);
  const baseline = await create("old",null), current = await create("next",baseline);
  await review(baseline,current);
  const context = JSON.parse(await read("review.json"));
  const html = await read("src/features/tasks/views/index.html");
  await write("past.html", html);
  context.history.html = [{ path:"/",file:"past.html",digest:"sha256:"+createHash("sha256").update(html).digest("hex") }];
  await write("review.json", context);
  const p = await prepareReview(root,"review.json");
  const template = p.summary.template;
  const draft = p.rebindDraft(JSON.stringify({ schemaVersion:1, baseline:"a",current:"b",baselineIndex:"i",currentIndex:"j",
    forward:template.forward,rollback:template.rollback }));
  await write("ok.json",draft);
  await write("bad.json","{");
  assert.deepEqual((await p.verifyFiles(["bad.json","ok.json"])).map(x => x.status),["invalid","manual"]);
  await write("past.html",html+" ");
  await assert.rejects(prepareReview(root,"review.json"),/digest mismatch/);
});
