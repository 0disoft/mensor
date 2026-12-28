import assert from "node:assert/strict";
import { cp, open, readdir, mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { explainHistory, buildRevision, checkProject, prepareReview, rules, traceImpact, compareEvidence,
  migrateFeature, draftIdentityMap } from "@0disoft/mensor-compiler";
import { createReferenceRuntime, ReferenceRuntimeConfigurationError } from "../../reference-runtime/dist/src/public.js";
import { runCli } from "../../cli/dist/src/public.js";
import { validateOrderComparisonV1, validateHistoryExplanationV1, parseCheckOutputV4, parseImpactIndexV2, parseRuntimeManifestV3, parseEvidenceSnapshotV2,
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
  assert.throws(() => createReferenceRuntime({ manifest: {}, handlers, guards }), ReferenceRuntimeConfigurationError);
  assert.throws(() => createReferenceRuntime({ manifest: current, handlers, guards: {} }), /Guard registry/);
  assert.throws(() => { runtime.manifest.actions[0].handlerId = "act_99999999"; }, TypeError);
  assert.ok(Object.isFrozen(runtime.manifest.actions[0].input));
  assert.equal(Object.isFrozen(current.actions[0]), false);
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

test("each POST uses its own persistent guard and handler even with different registry orders", async t => {
  const { recoveryFixture } = await import("./recovery-fixture.mjs");
  const { root, source } = await recoveryFixture(t);
  const manifest = parseRuntimeManifestV3(await readFile(path.join(root, "rollback/manifest.json"), "utf8")).value;
  const [first, second] = source.actions;
  const calls = [];
  const guard = owner => ({ actionId, fields }) => {
    calls.push(["guard", owner, actionId]);
    return fields.title[0] === owner
      ? { allowed: true, securityContext: { owner } }
      : { allowed: false, status: 403 };
  };
  const handler = owner => ({ actionId, securityContext }) => {
    calls.push(["handler", owner, actionId, securityContext]);
    return { kind: "html", body: owner };
  };
  const a = first.persistentId, b = second.persistentId;
  const runtime = createReferenceRuntime({
    manifest,
    guards: { [b]: guard(b), [a]: guard(a) },
    handlers: { [a]: handler(a), [b]: handler(b) },
  });
  const post = (action, title) => runtime.handle(new Request("https://app" + action.route.path, {
    method: "POST", body: new URLSearchParams({ title, count: "1" }),
  }));
  for (const [action, other] of [[first, b], [second, a]]) {
    const owner = action.persistentId;
    calls.length = 0;
    assert.equal((await post(action, other)).status, 403);
    assert.deepEqual(calls, [["guard", owner, owner]]);
    calls.length = 0;
    const response = await post(action, owner);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), owner);
    assert.deepEqual(calls, [["guard", owner, owner], ["handler", owner, owner, { owner }]]);
  }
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
  retained.retention.retained.length = 0;
  const editedResult = retained.verify(JSON.stringify(retained.summary.template));
  editedResult.retention.retained.length = 0;
  const repeated = retained.verify(JSON.stringify(retained.summary.template));
  assert.equal(repeated.retention.retained.length, 1);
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
  const files = [], expected = [], orders = [];
  for (const direction of ["forward","rollback"]) {
    let passed = 0;
    for (const sequence of permutations(routes)) {
      const safe = features.every(f => (sequence.indexOf("GET /"+f) < sequence.indexOf("POST /"+f+"/create0")) === (direction === "forward"));
      const order = { ...template, [direction]: sequence.map(r => [r]) };
      const result = review.verify(JSON.stringify(order));
      const file = "order-" + files.length + ".json";
      await writeFile(path.join(root,file),JSON.stringify(order));
      files.push(file);
      expected.push(result);
      orders.push(order);
      assert.equal(result.status, safe ? "passed" : "failed");
      if (safe) passed++;
      else {
        assert.equal(result.order.conflict.direction, direction);
        assert.equal(result.order.rollback, direction === "forward" ? "unchecked" : "conflict");
      }
    }
    assert.equal(passed, 6);
  }
  assert.equal(files.length,48);
  const selected = 32;
  const comparison = await review.compareFiles(files,selected);
  assert.equal(validateOrderComparisonV1(comparison),true);
  assert.equal(comparison.reference,selected);
  assert.equal(comparison.retentionStatus,"passed");
  assert.equal(comparison.results.length,48);
  for (const [i,row] of comparison.results.entries()) {
    assert.equal(row.number,i+1);
    assert.equal(row.orderId,expected[i].orderId);
    assert.equal(row.status,expected[i].status);
    assert.deepEqual(row.order,expected[i].order);
    const conflict = expected[i].order.conflict;
    for (const direction of ["forward","rollback"]) {
      const prior = orders[selected-1][direction], actual = orders[i][direction];
      const first = actual.findIndex((group,k) => group[0] !== prior[k][0]);
      assert.deepEqual(row.difference[direction],first < 0 ? null :
        {step:first+1,reference:prior[first],candidate:actual[first]});
      const from = conflict?.direction === direction ? conflict.step+1 :
        direction === "rollback" && conflict?.direction === "forward" ? 1 : 5;
      assert.deepEqual(row.unchecked[direction],from > 4 ? null : {from,to:4});
    }
  }
  assert.ok(comparison.results.some(row => row.order.conflict?.direction === "rollback" &&
    row.order.forward === "verified"));
  const fifty = [...files,files[0],files[1]];
  const boundary = await review.compareFiles(fifty,50);
  assert.equal(boundary.results.length,50);
  assert.deepEqual(boundary.results[49].difference,{forward:null,rollback:null});
  assert.equal(validateOrderComparisonV1(boundary),true);
  assert.equal(validateOrderComparisonV1({...comparison,reference:0}),false);
  await assert.rejects(review.compareFiles([...fifty,files[2]],1),/2–50/);
  for (const index of [0,1.5,49]) await assert.rejects(review.compareFiles(files,index),/reference/);
  const unsafe = JSON.stringify({ ...template, forward: template.rollback });
  assert.equal(review.verify(unsafe).status, "failed");
  const edited = await prepareReview(root, "review.json");
  for (const edge of edited.summary.constraints) edge.first = edge.then;
  for (const group of edited.summary.template.forward) group.length = 0;
  assert.equal(edited.verify(unsafe).status, "failed");
  context.atomic = [routes.slice(0,2)];
  await writeFile(path.join(root,"review.json"),JSON.stringify(context));
  const grouped = await prepareReview(root,"review.json");
  assert.throws(() => grouped.verify(JSON.stringify(template)));
  assert.equal(grouped.summary.template.forward.length,3);
  const stale = await grouped.compareFiles(files.slice(0,2),1);
  assert.deepEqual(stale.results.map(r=>r.status),["context-mismatch","context-mismatch"]);
});

test("order comparison isolates invalid references, stale contexts and I/O with batch exit parity", async t => {
  const { root, create, review, write, cli } = await setup(t);
  const baseline = await create("a",null), current = await create("b",baseline);
  const prepared = await review(baseline,current);
  const template = prepared.summary.template;
  await write("valid.json",template);
  await write("other.json",{...template,contextId:"sha256:"+"0".repeat(64)});
  await write("invalid.json","{");
  await write("bad-start.json",{...template,start:"sha256:"+"1".repeat(64)});
  const files = ["other.json","valid.json","invalid.json","bad-start.json","missing.json"];
  const result = await prepared.compareFiles(files,1);
  assert.equal(validateOrderComparisonV1(result),true);
  assert.deepEqual(result.results.map(r=>r.status),["context-mismatch","passed","invalid","invalid","io-error"]);
  assert.equal(result.results[1].difference,null);
  assert.equal(result.results[4].orderId,null);
  assert.ok(result.results.filter(r=>r.number!==2).every(row=>!("order" in row)));
  assert.deepEqual((await prepared.verifyFiles(files)).map(r=>r.status),["invalid","passed","invalid","invalid","io-error"]);
  const { packReview } = await import("@0disoft/mensor-compiler");
  await packReview(root,"review.json","review.pack");
  for (const [list,code] of [[files,3],[files.slice(0,3),2],[["valid.json","valid.json"],0]]) {
    const args = ["rollout","--pack","review.pack",...list.flatMap(f=>["--verify-order",f])];
    assert.equal((await cli(...args)).code,code);
    assert.deepEqual(await cli(...args,"--compare-to","1"),{code,data:await prepared.compareFiles(list,1)});
  }
  for (const n of ["0","3","1.5"]) {
    const bad = await cli("rollout","--context","review.json","--verify-order","valid.json","--verify-order","valid.json","--compare-to",n);
    assert.equal(bad.code,2);
    assert.match(bad.data.failure.message,/compare-to/);
  }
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
  const manual = await p.compareFiles(["bad.json","ok.json"],2);
  assert.equal(manual.retentionStatus,"manual");
  assert.equal(manual.results[1].status,"manual");
  await write("past.html",html+" ");
  await assert.rejects(prepareReview(root,"review.json"),/digest mismatch/);
});

async function lineage(t) {
  const app = await setup(t);
  const { analyzeHistory } = await import("@0disoft/mensor-compiler");
  async function check(chain, merges = []) {
    await app.write("lineage.json", { schemaVersion: 1, chain, merges });
    return analyzeHistory(app.root, "lineage.json");
  }
  async function explain() {
    const result = await explainHistory(app.root, "lineage.json");
    assert.equal(validateHistoryExplanationV1(result), true);
    return result;
  }
  return { ...app, check, explain };
}

test("history distinguishes a return to the original label from ownership reuse", async t => {
  const { action, create, check, cli, explain } = await lineage(t);
  const original = action.id;
  const a = await create("a",null);
  action.id = "moved";
  const b = await create("b",a);
  action.id = original;
  const c = await create("c",b);
  const stable = await check([a,b,c]);
  assert.equal(stable.status,"passed");
  assert.deepEqual(stable.events.map(e => [e.kind,e.id]),[["move",id],["move",id]]);
  assert.deepEqual(await cli("history",".","--lineage","lineage.json"),{code:0,data:stable});
  action.persistentId = "act_00000002";
  const replacement = await create("replacement",b);
  const report = await check([a,b,replacement]);
  assert.equal(report.status,"failed");
  assert.deepEqual(report.events.filter(e=>e.kind==="name-reuse"),
    [{kind:"name-reuse",revision:replacement.id,previous:id,id:action.persistentId,key:["tasks",original]}]);
  assert.ok(report.submissions.every(s=>s.issues.includes("wrong-action")));
  assert.equal((await explain()).status,"failed");
  const separated = await check([a,replacement]);
  assert.deepEqual(separated.events,[]);
  assert.deepEqual((await explain()).main.segments,[[a.id],[replacement.id]]);
  await check([a,b,replacement]);
  assert.equal((await cli("history","--lineage","lineage.json")).code,1);
  const direct = await create("direct",a);
  assert.equal((await check([a,direct])).status,"failed");
});

test("history replays every original page against the candidate URL and codec", async t => {
  const { action, create, check } = await lineage(t);
  const a = await create("a",null,["red","sensitive-choice"]);
  action.id = "b";
  const b = await create("b",a);
  action.id = "c";
  const c = await create("c",b);
  const result = await check([a,b,c]);
  assert.equal(result.status,"failed");
  assert.equal(result.submissions[0].revision,a.id);
  assert.ok(result.submissions[0].issues.includes("enum"));
  assert.equal(result.submissions[1].status,"compatible");
  assert.equal(JSON.stringify(result).includes("sensitive-choice"),false);
  action.route.path = "/new";
  const changed = await create("changed",c);
  const moved = await check([b,c,changed]);
  assert.equal(moved.status,"failed");
  assert.ok(moved.submissions.every(s=>s.issues.includes("missing-post")));
});

test("history never bridges skipped, missing or tampered evidence", async t => {
  const { root, action, create, check, cli, write } = await lineage(t);
  const a = await create("a",null);
  action.id = "b";
  const b = await create("b",a);
  action.id = "c";
  const c = await create("c",b);
  const gap = await check([a,c]);
  assert.equal(gap.status,"manual");
  assert.deepEqual(gap.events,[]);
  assert.equal(gap.findings[0].kind,"gap");
  assert.equal((await cli("history","--lineage","lineage.json")).code,2);
  await assert.rejects(check([a,b,b,c]),/Repeated/);
  await assert.rejects(check([a,{ ...b, id:"sha256:"+"0".repeat(64) },c]),/digest mismatch/);
  await unlink(path.join(root,"b/release.json"));
  const missing = await check([a,b,c]);
  assert.equal(missing.status,"manual");
  assert.deepEqual(missing.events,[]);
  assert.equal(missing.findings[0].kind,"missing");
  await write("b/release.json","{}");
  await assert.rejects(check([a,b,c]),/digest mismatch/);
});

test("history compares fork ownership, tombstones and independent label claims at a merge", async t => {
  const { action, create, check } = await lineage(t);
  const a = await create("a",null);
  action.id = "main";
  const b = await create("b",a);
  const c = await create("c",b);
  action.id = "other";
  const side = await create("side",a);
  const conflict = await check([a,b,c],[{at:c.id,branch:[a,side]}]);
  assert.equal(conflict.status,"failed");
  assert.ok(conflict.findings.some(f=>f.kind==="branch-identity" && f.id===id));
  action.persistentId = "act_00000002";
  action.id = "main";
  const reused = await create("other",a);
  const collision = await check([a,b,c],[{at:c.id,branch:[a,reused]}]);
  assert.equal(collision.status,"failed");
  assert.ok(collision.findings.some(f=>f.kind==="branch-owner"));
  assert.ok(collision.findings.some(f=>f.kind==="retired-id" && f.id===id));
  action.persistentId = id;
  const aligned = await create("aligned",a,["red"],["tasks"]);
  const partial = await check([a,b,c],[{at:c.id,branch:[a,aligned]}]);
  assert.equal(partial.status,"manual");
  assert.deepEqual(partial.findings.map(f=>f.kind),["partial"]);
  await assert.rejects(check([a,b,c],[{at:a.id,branch:[b,side]}]),/fork/);
});

test("history rejects a reactivated identity even with a newly pinned ledger digest", async t => {
  const { createHash } = await import("node:crypto");
  const { action, create, check, read, write, explain } = await lineage(t);
  const a = await create("a",null);
  action.persistentId = "act_00000002";
  const b = await create("b",a);
  const c = await create("c",b);
  const ledger = JSON.parse(await read("c/ledger.json"));
  ledger[0].active[0].id = action.persistentId;
  ledger[1].active[0].id = id;
  ledger[1].retired = [action.persistentId];
  const hash = text => "sha256:"+createHash("sha256").update(text).digest("hex");
  const encode = data => JSON.stringify(data,null,2)+"\n";
  const marker = JSON.parse(await read("c/release.json"));
  marker.files["ledger.json"] = hash(encode(ledger));
  await write("c/ledger.json",encode(ledger));
  await write("c/release.json",encode(marker));
  const report = await check([a,b,{directory:"c",id:hash(encode(marker))}]);
  assert.equal(report.status,"failed");
  assert.equal(report.findings[0].kind,"retired-id");
  const evidence = await explain();
  assert.equal(evidence.status,"failed");
  assert.deepEqual(evidence.main.breaks,[{revision:report.candidate,reason:"retired-id",required:[report.candidate]}]);
  assert.deepEqual(evidence.main.segments,[[a.id,b.id]]);
});

test("a side-branch retirement remains binding after a clean join", async t => {
  const { action, create, check } = await lineage(t);
  const a = await create("a",null);
  const b = await create("b",a);
  const c = await create("c",b);
  const extra = structuredClone(action);
  extra.persistentId = "act_00000003";
  action.persistentId = extra.persistentId;
  const side = await create("side",a);
  action.persistentId = "act_00000004";
  const retired = await create("retired",side);
  const joined = await create("joined",c);
  const merges = [{at:joined.id,branch:[a,side,retired]}];
  action.persistentId = extra.persistentId;
  const invalid = await create("invalid",joined);
  const result = await check([a,b,c,joined,invalid],merges);
  assert.equal(result.status,"failed");
  assert.ok(result.findings.some(f=>f.kind==="retired-id" && f.id===extra.persistentId && f.revision===invalid.id));
});

test("pack publication isolates competing writers and never replaces a destination", async t => {
  const { packReview, preparePackedReview } = await import("@0disoft/mensor-compiler");
  const { root, create, review, read, write } = await setup(t);
  const a = await create("a", null);
  const b = await create("b", a);
  const expected = await review(a, b);
  await write("a/.mensor-other.tmp", "keep");
  const before = await readdir(path.join(root,"a"));
  const publish = () => packReview(root, "review.json", "a/review.pack");
  const results = await Promise.allSettled([publish(), publish()]);
  assert.deepEqual(results.map(row => row.status).sort(), ["fulfilled","rejected"]);
  assert.equal(results.find(row => row.status === "rejected").reason.code, "EEXIST");
  assert.deepEqual((await preparePackedReview(root,"a/review.pack")).summary, expected.summary);
  assert.equal(await read("a/.mensor-other.tmp"), "keep");
  assert.deepEqual((await readdir(path.join(root,"a"))).sort(), [...before,"review.pack"].sort());
  await write("a/existing.pack", "original");
  await assert.rejects(packReview(root,"review.json","a/existing.pack"), {code:"EEXIST"});
  assert.equal(await read("a/existing.pack"),"original");
});

test("staging rejects invalid lineage and preserves a substituted temporary path", async t => {
  const { packReview } = await import("@0disoft/mensor-compiler");
  const { root, create, review, read, write } = await setup(t);
  const a = await create("a", null);
  const b = await create("b", a);
  const c = await create("c", b);
  await review(a,b);
  const data = JSON.parse(await read("review.json"));
  await write("review.json",{...data,current:c});
  const before = (await readdir(root)).sort();
  const publish = () => packReview(root, "review.json", "out.pack");
  await assert.rejects(publish(), /extend the baseline/);
  assert.deepEqual((await readdir(root)).sort(),before);
  await write("review.json", data);
  const handle = await open(path.join(root,"review.json"));
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  let replaced;
  const mock = t.mock.method(prototype, "writeFile", async function() {
    replaced = (await readdir(root)).find(f => f.startsWith(".mensor-") && f.endsWith(".tmp"));
    const { rename } = await import("node:fs/promises");
    await rename(path.join(root,replaced), path.join(root,"moved"));
    await write(replaced,"another writer");
    throw new Error("interrupted");
  }, { times: 1 });
  try {
    await assert.rejects(publish(), /interrupted/);
  } finally {
    mock.mock.restore();
  }
  assert.equal(await read(replaced),"another writer");
  assert.equal((await readdir(root)).includes("out.pack"),false);
});

test("partial writes and corrupt staged bytes leave the pack name available for retry", async t => {
  const { packReview } = await import("@0disoft/mensor-compiler");
  const { root, create, review } = await setup(t);
  const a = await create("a", null);
  await review(a, await create("b", a));
  const file = await open(path.join(root,"review.json"));
  const prototype = Object.getPrototypeOf(file);
  await file.close();
  const original = prototype.writeFile;
  const before = (await readdir(root)).sort();
  const publish = () => packReview(root, "review.json", "out.pack");
  for (const interrupt of [true,false]) {
    const mock = t.mock.method(prototype, "writeFile", async function(text) {
      await original.call(this, text.slice(0, 20));
      assert.deepEqual((await readdir(root)).filter(f => f === "out.pack"), []);
      if (interrupt) throw Object.assign(new Error("disk full"), {code:"ENOSPC"});
    });
    try {
      await assert.rejects(publish(), interrupt ? {code:"ENOSPC"} : /changed during storage/);
      assert.equal(mock.mock.callCount(), 1);
    } finally {
      mock.mock.restore();
    }
    assert.deepEqual((await readdir(root)).sort(), before);
  }
  assert.ok((await publish()).bytes > 20);
});

test("directory and packed reviews reject the same malformed ledger parent with distinct diagnostics", async t => {
  const { createHash } = await import("node:crypto");
  const { packReview, preparePackedReview } = await import("@0disoft/mensor-compiler");
  const { root, create, review, read, write } = await setup(t);
  const a = await create("a", null);
  const b = await create("b", a);
  await review(a, b);
  await packReview(root, "review.json", "review.pack");
  const rows = (await read("review.pack")).split("\n").map(line => JSON.parse(line));
  const { ledger, marker } = rows[2];
  ledger[1].parent = "invalid";
  const encode = value => JSON.stringify(value, null, 2) + "\n";
  const digest = value => "sha256:" + createHash("sha256").update(encode(value)).digest("hex");
  marker.files["ledger.json"] = digest(ledger);
  await write("b/ledger.json", encode(ledger));
  await write("b/release.json", encode(marker));
  await assert.rejects(review(a, { ...b, id: digest(marker) }), { message: "Invalid ledger parent." });
  rows[0].context = await read("review.json");
  await write("invalid.pack", rows.map(row => JSON.stringify(row)).join("\n"));
  await assert.rejects(preparePackedReview(root, "invalid.pack"), { message: "Invalid packed ancestry." });
});

test("packed reviews preserve historical order, explanation, status and bindings without source files",async t=>{
  const { preparePackedReview, packReview } = await import("@0disoft/mensor-compiler");
  const { root, cli, action, read, write, create, review } = await setup(t);
  const a = await create("a",null,["red","blue"]);
  action.id = "renamed";
  const b = await create("b",a,["red","blue"]);
  const c = await create("c",b,["red","blue"]);
  const d = await create("d",c,["red"]);
  const prior = await review(c,d,[b,a]);
  const order = JSON.stringify(prior.summary.template);
  const expected = prior.verify(order);
  assert.equal(expected.status,"failed");
  assert.deepEqual(expected.retention.retained.map(x=>x.revision),[b.id,a.id]);
  await write("order.json",order);
  const packed = await cli("pack-review",".","--context","review.json","--out","review.pack");
  assert.equal(packed.code,0);
  assert.equal(packed.data.bodies,2);
  assert.equal(packed.data.evidence,2);
  await assert.rejects(packReview(root,"review.json","review.pack"),{code:"EEXIST"});
  const comparison = await prior.compareFiles(["order.json","order.json"],2);
  assert.equal(comparison.retentionStatus,"failed");
  assert.equal(comparison.results[0].order.status,"verified");
  assert.equal(comparison.results[0].status,"failed");
  assert.deepEqual(await cli("rollout","--context","review.json","--verify-order","order.json",
    "--verify-order","order.json","--compare-to","2"),{code:1,data:comparison});
  const content = await read("review.pack");
  for (const folder of ["a","b","c","d"]) await unlink(path.join(root,folder,"release.json"));
  await unlink(path.join(root,"review.json"));
  const actual = await preparePackedReview(root,"review.pack");
  assert.deepEqual(actual.summary,prior.summary);
  assert.deepEqual(actual.verify(order),expected);
  assert.deepEqual(await cli("release-review","--pack","review.pack","--verify-order","order.json"),
    {code:1,data:expected});
  assert.equal((await cli("rollout","--pack","review.pack","--context","review.json")).code,2);
  for (const mutate of [
    rows=>rows[0].bodies.pop(),
    rows=>rows[0].evidence.pop(),
    rows=>{rows[0].evidence[0].forms[0].fields=[];},
    rows=>{rows[0].evidence[0].rules="other";},
    rows=>{rows[0].bodies.push("unreferenced");},
    rows=>{rows[1].inventory.pages[0].html=rows[2].inventory.pages[0].html;},
    rows=>{rows[2].inventory.actions[0].handlerId="act_33333333";},
    rows=>{rows[3].index.snapshot.targets[0].persistentId="act_33333333";},
    rows=>{rows.reverse();},
    rows=>rows.pop(),
  ]) {
    const rows=content.split("\n").map(s=>JSON.parse(s));
    mutate(rows);
    await write("broken.pack",rows.map(r=>JSON.stringify(r)).join("\n"));
    await assert.rejects(preparePackedReview(root,"broken.pack"));
  }
});

test("packed HTML is shared by content but analyzed separately by path and bounded after expansion",async t=>{
  const { preparePackedReview, packReview } = await import("@0disoft/mensor-compiler");
  const { createHash } = await import("node:crypto");
  const { root, write, read, create, review } = await setup(t);
  const a=await create("a",null),b=await create("b",a);
  await review(a,b);
  const data=JSON.parse(await read("review.json"));
  const html='<form id="create-task" method="post"><input type="hidden" name="title" value="red"></form>';
  const hash=text=>"sha256:"+createHash("sha256").update(text).digest("hex");
  await write("past.html",html);
  data.history.html=["/tasks","/other"].map(path=>({path,file:"past.html",digest:hash(html)}));
  await write("review.json",data);
  const source=await prepareReview(root,"review.json");
  const packed=await packReview(root,"review.json","portable");
  assert.equal(packed.bodies,2);
  const result=await preparePackedReview(root,"portable");
  assert.deepEqual(result.retention,source.retention);
  assert.deepEqual(result.retention.imported.map(r=>r.current),["manual","failed"]);
  const lines=(await read("portable")).split("\n");
  const header=JSON.parse(lines[0]);
  const large="x".repeat(4*1024*1024);
  header.bodies[header.bodies.indexOf(html)]=large;
  data.history.html=Array.from({length:9},()=>({file:"past.html",path:"/tasks",digest:hash(large)}));
  header.context=JSON.stringify(data);
  lines[0]=JSON.stringify(header);
  await write("oversized",lines.join("\n"));
  await assert.rejects(preparePackedReview(root,"oversized"),/expanded byte limit/);
});

test("history separates authoritative, prefix-only and blocked merge checks", async t => {
  const { action, create, check, explain, cli, root } = await lineage(t);
  const a = await create("first",null);
  action.id = "main";
  const b = await create("main",a);
  const join = await create("join",b);
  const d = await create("later",join);
  const e = await create("last",d);
  action.id = "other";
  const side = await create("side",a);
  const merges = [{at:join.id,branch:[a,side]}];
  const full = await check([a,b,join],merges);
  assert.equal(full.status,"failed");
  const checked = await explain();
  assert.equal(checked.branches[0].check,"checked");
  assert.deepEqual(checked.branches[0].conflicts,["branch-identity","branch-owner"]);
  const report = await check([a,b,join,e],merges);
  assert.equal(report.status,"manual");
  assert.deepEqual(report.findings,[{kind:"gap",revision:e.id}]);
  const advisory = await explain();
  assert.equal(advisory.status,"manual");
  assert.equal(advisory.lineageId,report.lineageId);
  assert.deepEqual(advisory.main.segments,[[a.id,b.id,join.id],[e.id]]);
  assert.deepEqual(advisory.main.breaks,[{revision:e.id,reason:"gap",required:[d.id]}]);
  assert.deepEqual(advisory.branches,[{...checked.branches[0],check:"advisory",mainBlockers:[e.id]}]);
  assert.deepEqual(await explain(),advisory);
  assert.deepEqual(await cli("history","--lineage","lineage.json"),{code:2,data:report});
  assert.equal(validateHistoryExplanationV1({...advisory,approved:true}),false);
  assert.equal(validateHistoryExplanationV1({...advisory,branches:[{...advisory.branches[0],check:"passed"}]}),false);
  await check([a,join,d],merges);
  const before = await explain();
  assert.deepEqual(before.main.breaks,[{revision:join.id,reason:"gap",required:[b.id]}]);
  assert.deepEqual(before.branches,[{...checked.branches[0],check:"skipped",conflicts:[],mainBlockers:[join.id]}]);
  await unlink(path.join(root,"side/release.json"));
  await check([a,b,join],merges);
  const missing = await explain();
  assert.equal(missing.status,"manual");
  assert.deepEqual(missing.main.breaks,[]);
  assert.equal(missing.branches[0].check,"skipped");
  assert.deepEqual(missing.branches[0].side.breaks,[{reason:"missing",revision:side.id,required:[side.id]}]);
  assert.deepEqual(missing.branches[0].side.segments,[[a.id]]);
  await assert.rejects(check([a,{...b,id:"sha256:"+"1".repeat(64)}]),/digest mismatch/);
  await assert.rejects(explain(),/digest mismatch/);
});

test("history keeps partial scope separate from parent and ledger continuity", async t => {
  const { action, create, check, explain, read, write } = await lineage(t);
  const a = await create("first",null);
  action.id = "next";
  const b = await create("main",a);
  const side = await create("side",a,["red"],["tasks"]);
  await check([a,b],[{at:b.id,branch:[a,side]}]);
  const partial = await explain();
  assert.equal(partial.status,"manual");
  assert.equal(partial.branches[0].check,"checked");
  assert.deepEqual(partial.branches[0].conflicts,[]);
  assert.deepEqual(partial.branches[0].side.partial,[side.id]);
  const { createHash } = await import("node:crypto");
  const hash = text => "sha256:"+createHash("sha256").update(text).digest("hex");
  const encode = data => JSON.stringify(data,null,2)+"\n";
  const ledger = JSON.parse(await read("main/ledger.json"));
  ledger[0].active[0].key[1] = "different";
  const marker = JSON.parse(await read("main/release.json"));
  marker.files["ledger.json"] = hash(encode(ledger));
  await write("main/ledger.json",encode(ledger));
  await write("main/release.json",encode(marker));
  const revision = hash(encode(marker));
  await check([a,{...b,id:revision}],[{at:revision,branch:[a,side]}]);
  const conflict = await explain();
  assert.equal(conflict.status,"failed");
  assert.deepEqual(conflict.main.breaks,[{revision,reason:"ledger-conflict",required:[a.id,revision]}]);
  assert.equal(conflict.branches[0].check,"skipped");
});

test("revision publication binds the root, destination and nested inputs at invocation", async t => {
  const a = await setup(t);
  const b = await setup(t);
  const first = await a.create("first",null,["red"]);
  const second = await b.create("second",null,["blue"]);
  assert.notEqual(first.id,second.id);
  const request = { root:a.root, output:"original", parent:null };
  const pending = buildRevision(request);
  request.root = b.root;
  request.output = "redirected";
  assert.equal((await pending).id,first.id);
  assert.equal(await a.read("original/release.json"),await a.read("first/release.json"));
  await assert.rejects(a.read("redirected/release.json"),{code:"ENOENT"});

  const options = { root:a.root, output:"child", parent:{...first}, features:["tasks"], limits:{maxFiles:1000} };
  const child = buildRevision(options);
  options.parent.id = second.id;
  options.features[0] = "missing";
  options.limits.maxFiles = 1;
  const result = await child;
  assert.equal(result.scope,"partial");
  assert.equal(JSON.parse(await a.read("child/release.json")).parent,first.id);
});

test("pending order checks keep their original reference, file count and single-file error behavior", async t => {
  const { packReview, preparePackedReview } = await import("@0disoft/mensor-compiler");
  const { root, create, review, write } = await setup(t);
  const a = await create("a",null);
  const loose = await review(a,await create("b",a));
  await write("ok.json",loose.summary.template);
  await packReview(root,"review.json","review.pack");
  for (const prepared of [loose,await preparePackedReview(root,"review.pack")]) {
    const files = ["ok.json","ok.json"];
    const expected = await prepared.compareFiles(files,2);
    const comparison = prepared.compareFiles(files,2);
    files.pop();
    assert.deepEqual(await comparison,expected);

    const full = Array(50).fill("ok.json");
    const verification = prepared.verifyFiles(full);
    full[1] = "missing.json";
    full.push("missing.json");
    const rows = await verification;
    assert.equal(rows.length,50);
    assert.ok(rows.every(row => row.status === "passed"));

    const missing = ["missing.json"];
    const single = prepared.verifyFiles(missing);
    missing.push("ok.json");
    await assert.rejects(single,{code:"path.missing"});
  }
});

test("pack cleanup failure preserves the published state in diagnostics and the SDK cause", async t => {
  const { default: fs } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const { packReview, preparePackedReview } = await import("@0disoft/mensor-compiler");
  const { root, create, review, cli } = await setup(t);
  const a = await create("a",null);
  const original = await review(a,await create("b",a));
  const failure = new Error("PRIVATE cleanup failure");
  const mock = t.mock.method(fs,"unlink",async () => { throw failure; });
  syncBuiltinESMExports();
  try {
    await assert.rejects(packReview(root,"review.json","sdk.pack"),error =>
      error.cause === failure && error.message === "Review pack published but temporary file cleanup failed.");
    const result = await cli("pack-review","--context","review.json","--out","cli.pack","--diagnose");
    assert.equal(result.code,2);
    assert.match(result.data.failure.message,/pack.cleanup.*published.*before retrying/);
    assert.doesNotMatch(result.data.failure.message,/PRIVATE/);
    assert.equal(mock.mock.callCount(),2);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  for (const file of ["sdk.pack","cli.pack"]) {
    assert.deepEqual((await preparePackedReview(root,file)).summary,original.summary);
  }
});

test("pack staging preserves both write and close failures without publishing or closing twice", async t => {
  const { default: fs } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const { packReview } = await import("@0disoft/mensor-compiler");
  const { root, create, review } = await setup(t);
  const a = await create("a",null);
  await review(a,await create("b",a));
  const before = (await readdir(root)).sort();
  const writeError = Object.assign(new Error("full"),{code:"ENOSPC"});
  const closeError = Object.assign(new Error("close"),{code:"EIO"});
  let closes = 0;
  const originalOpen = fs.open;
  const mock = t.mock.method(fs,"open",async (...args) => {
    const file = await originalOpen(...args);
    if (args[1] === "wx") {
      const close = file.close.bind(file);
      file.writeFile = async () => { throw writeError; };
      file.close = async () => { closes++; await close(); throw closeError; };
    }
    return file;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(packReview(root,"review.json","out.pack"),error => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.cause,writeError);
      assert.deepEqual(error.errors,[writeError,closeError]);
      return true;
    });
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(closes,1);
  assert.deepEqual((await readdir(root)).sort(),before);
});

test("pack cleanup retries only the failed identity lookup and never removes an unidentified file", async t => {
  const { default: fs } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const { packReview } = await import("@0disoft/mensor-compiler");
  const { root, create, review } = await setup(t);
  const a = await create("a",null);
  await review(a,await create("b",a));
  const before = (await readdir(root)).sort();
  const originalOpen = fs.open;
  for (const persistent of [false,true]) {
    const first = new Error("initial lookup");
    const second = new Error("cleanup lookup");
    let calls = 0;
    let writes = 0;
    let temporary;
    const mock = t.mock.method(fs,"open",async (...args) => {
      const file = await originalOpen(...args);
      if (args[1] === "wx") {
        temporary = path.basename(args[0]);
        const stat = file.stat.bind(file);
        file.stat = async (...params) => {
          if (++calls === 1) throw first;
          if (persistent) throw second;
          return stat(...params);
        };
        file.writeFile = async () => { writes++; };
      }
      return file;
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(packReview(root,"review.json","out.pack"),error => {
        if (!persistent) return error === first;
        assert.ok(error instanceof AggregateError);
        assert.equal(error.cause,first);
        assert.deepEqual(error.errors,[first,second]);
        assert.match(error.message,/ownership/);
        return true;
      });
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(calls,2);
    assert.equal(writes,0);
    assert.deepEqual((await readdir(root)).sort(),persistent ? [...before,temporary].sort() : before);
  }
});
