import { createHash } from "node:crypto";
import { createReferenceRuntime } from "../../reference-runtime/dist/src/index.js";
import { createPerformanceProject } from "../../../scripts/lib/performance-projects.mjs";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { compareDeployments, compileDeploymentArtifacts, compilePartialProject, indexProjectImpact, planRollout, prepareRolloutVerification, serializeRolloutOrder, verifyRolloutOrder, verifyRolloutOrdersFiles, traceImpact } from "@0disoft/mensor-compiler/migration-v1";
import { compareEvidence, parseCheckOutputV3, parseEvidenceSnapshot, parseRuntimeManifestV2, parseImpactIndex, serializeRuntimeManifestV2 } from "@0disoft/mensor-contract";
import { orderedComponents } from "../dist/src/rollout-graph.js";
import { runCli } from "../../cli/dist/src/index.js";

test("all 4096 four-unit graphs agree with exhaustive safe states in both directions", () => {
  const nodes = ["a","b","c","d"];
  const possible = nodes.flatMap(a => nodes.filter(b => b !== a).map(b => [a,b]));
  const bit = k => 1 << nodes.indexOf(k);
  for (let mask = 0; mask < 4096; mask++) {
    const edges = possible.filter((_, i) => mask & (1 << i));
    const safe = Array.from({length:16}, (_,i) => i).filter(state =>
      edges.every(([a,b]) => !(state & bit(b)) || (state & bit(a))));
    const groups = orderedComponents(nodes, edges);
    assert.deepEqual(groups.flat().sort(), nodes);
    let state = 0;
    for (const group of groups) {
      for (const a of group) for (const b of nodes) {
        const forced = safe.every(s => Boolean(s & bit(a)) === Boolean(s & bit(b)));
        assert.equal(group.includes(b), forced);
      }
      for (const k of group) state |= bit(k);
      assert.ok(safe.includes(state));
    }
    for (const group of groups.reverse()) {
      for (const k of group) state &= ~bit(k);
      assert.ok(safe.includes(state));
    }
    assert.equal(state,0);
  }
});

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-plan-"));
  t.after(() => rm(root, {recursive:true,force:true}));
  await cp(new URL("../../../fixtures/valid/tiny-tasks/",import.meta.url),root,{recursive:true});
  const contract = path.join(root,"src/features/tasks/feature.mensor.jsonc");
  const project = JSON.parse(await readFile(contract,"utf8"));
  const view = path.join(root,"src/features/tasks/views/index.html");
  async function release(values, name = "title", options = {}) {
    const action = project.actions[0];
    if (options.id) action.id = options.id;
    const choice = {kind:"enum", values};
    action.input.schema.properties.title = choice;
    action.input.formCodec.bindings[0] = {name,path:["title"],decode:choice};
    action.route.path = options.route ?? "/tasks";
    const select = '<select required name="' + name + '">' +
      (options.offered ?? values).map(v => '<option value="' + v + '">' + v + '</option>').join("") + '</select>';
    const html = '<form id="create-task" method="post" action="' + action.route.path + '">' +
      (options.free ? '<input name="title">' : select) + '</form>';
    await writeFile(contract,JSON.stringify(project));
    await writeFile(view,html);
    const settings = { root, producerVersion: options.version };
    const compiled = await compilePartialProject(settings, ["tasks"]);
    assert.ok(compiled.ok, JSON.stringify(compiled));
    const impact = await indexProjectImpact(settings);
    assert.ok(impact.ok);
    return { manifest: serializeRuntimeManifestV2(compiled.manifest), index: JSON.stringify(impact.index) };
  }
  return {root,release};
}

function inputs(a,b) {
  return {baseline:a.manifest, current:b.manifest, baselineIndex:a.index, currentIndex:b.index};
}

function plan(a,b) {
  const result = planRollout(inputs(a,b));
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}

test("real partial compiles produce directional, simultaneous, no-op and reverse plans", async t => {
  const {release} = await setup(t);
  const wide = await release(["red","blue"]);
  const narrow = await release(["red"]);
  const renamed = await release(["red"],"subject");
  const get = "GET /tasks", post = "POST /tasks";
  const shrink = plan(wide,narrow);
  assert.equal(shrink.status,"planned");
  assert.deepEqual(shrink.forward,[[get],[post]]);
  assert.deepEqual(shrink.rollback,[[post],[get]]);
  assert.deepEqual(plan(narrow,wide).forward,shrink.rollback);
  assert.equal(shrink.reversible,true);
  assert.deepEqual(plan(narrow,renamed).forward,[[get,post]]);
  assert.deepEqual(plan(narrow,narrow).forward,[]);
  const moved = await release(["red"],"title",{route:"/new"});
  assert.deepEqual(plan(narrow,moved).forward,[[get,"POST /new",post]]);
});

test("unknown coverage, broken releases and stale indexes never authorize steps",async t => {
  const {release} = await setup(t);
  const a = await release(["red"]), b = await release(["red","blue"]);
  const unknown = await release(["red"],"title",{free:true});
  const bad = await release(["red"],"title",{offered:["blue"]});
  for (const [side,status] of [[unknown,"manual"],[bad,"blocked"]]) {
    const report = plan(a,side);
    assert.equal(report.status,status);
    assert.equal(report.reversible,null);
    assert.deepEqual(report.forward,[]);
    assert.deepEqual(report.rollback,[]);
    assert.ok(report.findings.length);
  }
  assert.equal(planRollout({...inputs(a,b),currentIndex:a.index}).ok,false);
  const corrupt = JSON.parse(b.manifest);
  corrupt.pages[0].html += " ";
  assert.equal(planRollout({...inputs(a,b),current:serializeRuntimeManifestV2(corrupt)}).ok,false);
});

test("CLI requires both indexes and leaves all inputs unchanged",async t => {
  const {release,root} = await setup(t);
  const a = await release(["red","blue"]), b = await release(["red"]);
  const artifacts = inputs(a,b);
  for (const [name,data] of Object.entries(artifacts)) await writeFile(path.join(root,name),data);
  const before = await readdir(root);
  async function cli(...extra) {
    let stdout = "", stderr = "";
    const argv = ["rollout","--baseline","baseline","--current","current","--json",...extra];
    const code = await runCli({cwd:root,argv,stdout:s=>{stdout+=s;},stderr:s=>{stderr+=s;}});
    assert.equal(stderr,"");
    return {code, data:JSON.parse(stdout)};
  }
  const flags = ["--baseline-index","baselineIndex","--current-index","currentIndex"];
  assert.deepEqual(await cli(...flags), {code:0,data:plan(a,b)});
  assert.equal((await cli()).code,2);
  assert.equal((await cli(...flags,"--out","file")).code,2);
  assert.equal((await cli(...flags,"--current-index","currentIndex")).code,2);
  assert.deepEqual(await readdir(root),before);
  for (const [name,data] of Object.entries(artifacts)) assert.equal(await readFile(path.join(root,name),"utf8"),data);
});

test("all 16 mixed deployments of two changed features agree with runtime POST outcomes", async t => {
  const root = await mkdtemp(path.join(tmpdir(),"mensor-mixed-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  await createPerformanceProject(root,{features:4,actions:1,modules:2});
  const features = ["feature000","feature001","feature002","feature003"];
  async function release(next) {
    for (const [i,id] of features.entries()) {
      const dir = path.join(root,"src/features",id);
      const file = path.join(dir,"feature.mensor.jsonc");
      const contract = JSON.parse(await readFile(file,"utf8"));
      const action = contract.actions[0];
      const name = next && i !== 2 ? "subject" : "title";
      action.form.documentPath = "/" + id;
      action.input.formCodec.bindings.find(b => b.path[0] === "title").name = name;
      await writeFile(file,JSON.stringify(contract));
      await writeFile(path.join(dir,"views/create0.html"),
        '<form id="create0" method="post" action="' + action.route.path + '">' +
        '<input type="hidden" name="' + name + '" value="x"><input type="hidden" name="count" value="1"><input name="done" type="checkbox" value="on"></form>');
    }
    const compiled = await compilePartialProject({root},features.slice(0,3));
    assert.ok(compiled.ok,JSON.stringify(compiled));
    const impact = await indexProjectImpact({root});
    assert.ok(impact.ok);
    return {manifest:serializeRuntimeManifestV2(compiled.manifest),index:JSON.stringify(impact.index)};
  }
  const releases = [await release(false),await release(true)];
  await roundTripTemplate(root,...releases);
  const report = plan(...releases);
  assert.equal(report.status,"planned");
  assert.equal(report.units.length,4);
  assert.equal(report.forward.length,2);
  for (const direction of ["forward","rollback"]) {
    const swapped = {...orderOf(report),[direction]:[...report[direction]].reverse()};
    assert.equal(verifyRolloutOrder(inputs(...releases),JSON.stringify(swapped)).value.status,"verified");
  }
  const routes = report.units.map(u => u.route);
  const bit = route => 1 << routes.indexOf(route);
  const manifests = releases.map(r => JSON.parse(r.manifest));
  const safe = [];
  for (let state = 0; state < 16; state++) {
    const pick = item => routes.includes(item.method + " " + item.path) && (state & bit(item.method + " " + item.path)) ? 1 : 0;
    const pages = manifests[0].pages.map((item,i) => manifests[pick(item)].pages[i]);
    const actions = manifests[0].actions.map((item,i) => manifests[pick(item)].actions[i]);
    const runtime = createReferenceRuntime({
      manifest:{...manifests[0],pages,actions},actionGuard:()=>({allowed:true}),
      handlers:Object.fromEntries(actions.map(a=>[a.id,()=>({kind:"html",body:"ok"})])),
    });
    const statuses = [];
    for (const page of pages) {
      const html = await (await runtime.handle(new Request("https://example.test"+page.path))).text();
      const body = new URLSearchParams([...html.matchAll(/name="([^"]+)" value="([^"]+)"/gu)].map(m => [m[1],m[2]]));
      const target = /action="([^"]+)"/u.exec(html)[1];
      statuses.push((await runtime.handle(new Request("https://example.test"+target,{method:"POST",body}))).status);
    }
    const valid = statuses.every(code => code === 200);
    assert.equal(valid,report.constraints.every(c => !(state & bit(c.then)) || Boolean(state & bit(c.first))));
    if (valid) safe.push(state);
  }
  assert.equal(safe.length,4);
  let state = 0;
  for (const group of [...report.forward,...report.rollback]) {
    for (const route of group) state ^= bit(route);
    assert.ok(safe.includes(state));
  }
  assert.equal(state,0);
});

test("handler-only changes stay in scope even with unchanged manifest routes", async t => {
  const {root,release} = await setup(t);
  const a = await release(["red"]);
  const handler = path.join(root,"src/features/tasks/server/create-task.ts");
  const code = await readFile(handler,"utf8");
  await writeFile(handler,code.replace(/(function createTask[^{}]*\{)/u, "$1\n  const changed = 1;"));
  const b = await release(["red"]);
  assert.deepEqual(plan(a,b).forward,[["POST /tasks"]]);
});

test("rollout preserves the first parser failure across all four artifacts", async t => {
  const {release} = await setup(t);
  const pair = inputs(await release(["red"]), await release(["blue"]));
  const failures = [
    ["baseline", "{}", parseRuntimeManifestV2],
    ["current", pair.current.trimEnd(), parseRuntimeManifestV2],
    ["baselineIndex", "{", parseImpactIndex],
    ["currentIndex", "null", parseImpactIndex],
  ];
  for (let i = 0; i < failures.length; i++) {
    const [, text, parse] = failures[i];
    const expected = parse(text);
    assert.equal(expected.ok, false);
    const broken = { ...pair, renames: "{" };
    for (const [key, value] of failures.slice(i)) broken[key] = value;
    assert.deepEqual(planRollout(broken), expected);
    assert.deepEqual(prepareRolloutVerification(broken), expected);
    assert.deepEqual(verifyRolloutOrder(broken,"{"), expected);
  }
});

test("matching pairs still reject different analyzer versions before rename processing", async t => {
  const {release} = await setup(t);
  const a = await release(["red"], "title", { version: "1.9.0" });
  const b = await release(["red"], "title", { version: "1.10.0" });
  const expected = traceImpact(a.index, b.index);
  assert.equal(expected.ok, false);
  assert.match(expected.issues[0].message, /Analyzer versions differ/);
  assert.deepEqual(planRollout({ ...inputs(a,b), renames: "{" }), expected);
});

test("reviewed action moves preserve both graph IDs, manifest digests and route order", async t => {
  const {release} = await setup(t);
  const a = await release(["red","blue"]);
  const b = await release(["red"], "title", { id: "tasks.save" });
  const renames = JSON.stringify({ schemaVersion: 1, renames: [
    { from: ["tasks","tasks.create"], to: ["tasks","tasks.save"] },
  ] });
  const impact = traceImpact(a.index, b.index, { renames });
  const matrix = compareDeployments(a.manifest, b.manifest, renames);
  const result = planRollout({ ...inputs(a,b), renames });
  assert.ok(impact.ok && matrix.ok && result.ok, JSON.stringify(result));
  const report = result.value;
  assert.deepEqual([report.baselineIndex, report.currentIndex], [impact.value.baselineId, impact.value.currentId]);
  assert.deepEqual([report.baseline, report.current], [matrix.value.baseline, matrix.value.current]);
  assert.equal(report.status, "planned");
  assert.deepEqual(report.forward, [["GET /tasks"], ["POST /tasks"]]);
  assert.deepEqual(report.rollback, [["POST /tasks"], ["GET /tasks"]]);
  assert.deepEqual(report.constraints.map(c => c.reasons), [["enum"]]);
});

test("rollout explains fields and dependencies without changing planned, manual or blocked results", async t => {
  const {release,root} = await setup(t);
  const old = await release(["red","private"]);
  for (const [current, status, exit, reason] of [
    [await release(["red"]), "planned", 0, "enum"],
    [await release(["red"],"title",{free:true}), "manual", 2, "open-input"],
    [await release(["red"],"title",{offered:["private"]}), "blocked", 1, "enum"],
  ]) {
    const files = inputs(old, current);
    const expected = planRollout(files);
    const notes = [];
    assert.deepEqual(planRollout(files, notes), expected);
    assert.equal(expected.value.status, status);
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(root, name), text);
    const flags = ["rollout","--baseline","baseline","--current","current","--baseline-index","baselineIndex",
      "--current-index","currentIndex"];
    async function cli(...extra) {
      let stdout = "";
      const code = await runCli({cwd:root,argv:[...flags,...extra],stdout:s=>{stdout+=s;},stderr:assert.fail});
      return {code,stdout};
    }
    const detail = await cli("--explain");
    assert.equal(detail.code, exit);
    assert.equal((await cli()).code, exit);
    assert.equal((await cli("--json")).stdout, JSON.stringify(expected.value,null,2) + "\n");
    assert.equal(JSON.parse((await cli("--json","--explain")).stdout).failure.code, "cli.usage_invalid");
    assert.ok(detail.stdout.includes("[" + reason + "]"), detail.stdout);
    assert.match(detail.stdout, /GET "\/tasks".*form "create-task".*field "title"/);
    assert.doesNotMatch(detail.stdout + JSON.stringify(notes), /private|<select|<input/);
    const ci = await cli("--explain-json");
    assert.equal(ci.code,exit);
    assert.deepEqual(await cli("--explain-json"),ci);
    assert.deepEqual(JSON.parse(ci.stdout),{schemaVersion:1,kind:"deployment-explanation",command:"rollout",
      report:expected.value,notes:notes.map(n=>n.kind==="order"?{...n,direction:"forward"}:n)});
    assert.doesNotMatch(ci.stdout,/private|<select|<input/);
    if (status === "planned") assert.match(detail.stdout, /Constraint.*GET \/tasks.*before.*POST \/tasks/);
  }
});

test("rollout records a missing order endpoint and uncertain impact from structured evidence", async t => {
  const {release,root} = await setup(t);
  const old = await release(["red"]);
  const next = await release(["blue"], "title", { offered: ["red"] });
  const pair = inputs(old, next);
  const graph = JSON.parse(pair.currentIndex);
  const handler = graph.symbols.find(symbol => symbol.name === "createTask");
  handler.unknown = true;
  handler.digest = "sha256:" + "a".repeat(64);
  const candidate = { ...pair, currentIndex: JSON.stringify(graph) };
  const notes = [];
  const result = planRollout(candidate, notes);
  assert.deepEqual(result, planRollout(candidate));
  assert.equal(result.value.status, "blocked");
  const cli = await templateCli(root,candidate);
  const ci = await cli("--explain-json");
  assert.equal(ci.code,1);
  const doc = JSON.parse(ci.stdout);
  assert.deepEqual(doc.report,result.value);
  assert.deepEqual(doc.notes.find(n=>n.kind==="impact"),{kind:"impact",code:"unknown-impact",key:["tasks","tasks.create"]});
  assert.ok(doc.notes.some(n=>n.kind==="order" && n.direction==="forward" && !n.resolved));
  assert.ok(notes.some(note => note.kind === "impact" && note.key[1] === "tasks.create"));
  assert.ok(notes.some(note => note.kind === "order" && !note.resolved &&
    note.first === "GET /tasks" && note.then === "POST /tasks" && note.formId === "create-task"));
});

function orderOf({baseline,current,baselineIndex,currentIndex,forward,rollback}) {
  return {schemaVersion:1,baseline,current,baselineIndex,currentIndex,forward,rollback};
}

test("verification binds all four artifacts and rejects malformed or incomplete permutations", async t => {
  const {release} = await setup(t);
  const a = await release(["red","blue"]), b = await release(["red"]);
  const order = orderOf(plan(a,b));
  const verify = text => verifyRolloutOrder(inputs(a,b), text);
  const json = JSON.stringify(order);
  assert.equal(verify(json).value.status,"verified");
  for (const key of ["baseline","current","baselineIndex","currentIndex"]) {
    const stale = verify(JSON.stringify({...order,[key]:plan(b,a)[key]}));
    assert.equal(stale.ok,false);
    assert.match(stale.issues[0].message,new RegExp(key));
  }
  for (const text of ["{", "null", "[]", "/*order*/"+json, '{"schemaVersion":1,'+json.slice(1),
    JSON.stringify({...order,schemaVersion:2}), JSON.stringify({...order,rollback:undefined}),
    JSON.stringify(plan(a,b))]) assert.equal(verify(text).ok,false);
  assert.match(verify("{").issues[0].message,/rollout order JSON/);
  assert.match(verify(JSON.stringify(plan(a,b))).issues[0].message,/separately from the full plan/);
  assert.match(verify(JSON.stringify({...order,rollback:undefined})).issues[0].message,/missing rollback/);
  const [get,post] = order.forward;
  assert.match(verify(JSON.stringify({...order,forward:[get,get]})).issues[0].message,/forward step 2 repeats/);
  for (const direction of ["forward","rollback"]) {
    for (const groups of [[get],[get,get],[get,post,[]],[get,["POST /other"]],[[...get,...post]],null]) {
      assert.equal(verify(JSON.stringify({...order,[direction]:groups})).ok,false);
    }
  }
  const old = await release(["red"],"title",{version:"1.12.0"});
  assert.match(verifyRolloutOrder(inputs(old,b),json).issues[0].message,/Analyzer versions differ/);
  assert.equal(verifyRolloutOrder(inputs(a,a),JSON.stringify(orderOf(plan(a,a)))).value.status,"verified");
});

test("order checks preserve atomic form and key moves, manual review and release blockers", async t => {
  const {release} = await setup(t);
  const a = await release(["red"]);
  for (const b of [await release(["red"],"subject"),await release(["red"],"title",{route:"/new"})]) {
    const order = orderOf(plan(a,b));
    const prepared = prepareRolloutVerification(inputs(a,b));
    assert.ok(prepared.ok);
    const verify = obj => {
      const text = JSON.stringify(obj);
      const result = verifyRolloutOrder(inputs(a,b),text);
      assert.deepEqual(prepared.value.verify(text),result);
      return result;
    };
    assert.equal(verify(order).value.status,"verified");
    for (const direction of ["forward","rollback"]) {
      assert.equal(verify({...order,[direction]:order[direction].flat().map(route=>[route])}).ok,false);
    }
  }
  for (const [b,status] of [[await release(["red"],"title",{free:true}),"manual"],
    [await release(["red"],"title",{offered:["blue"]}),"blocked"]]) {
    const original = plan(a,b);
    const result = verifyRolloutOrder(inputs(a,b),JSON.stringify(orderOf(original))).value;
    assert.equal(result.status,status);
    assert.deepEqual(result.findings,original.findings);
    assert.equal(result.conflict,null);
    const proposed = {...orderOf(original),forward:[["GET /tasks"]]};
    const rejected = verifyRolloutOrder(inputs(a,b),JSON.stringify(proposed));
    assert.equal(rejected.ok,false);
    assert.match(rejected.issues[0].message,new RegExp("plan is " + status));
  }
});

test("CLI reports the first unsafe step in either direction and keeps order files read-only", async t => {
  const {release,root} = await setup(t);
  const a = await release(["red","blue"]), b = await release(["red"]);
  for (const [name,data] of Object.entries(inputs(a,b))) await writeFile(path.join(root,name),data);
  const order = orderOf(plan(a,b));
  const file = path.join(root,"order.json");
  async function cli(...extra) {
    let stdout = "";
    const argv = ["rollout","--baseline","baseline","--current","current","--baseline-index","baselineIndex",
      "--current-index","currentIndex","--verify-order","order.json",...extra];
    const code = await runCli({cwd:root,argv,stdout:s=>{stdout+=s;},stderr:assert.fail});
    return {code,stdout};
  }
  await writeFile(file,JSON.stringify(order));
  assert.equal((await cli("--json")).code,0);
  assert.equal((await cli("--json","--verify-order","order.json")).code,2);
  for (const direction of ["forward","rollback"]) {
    const [[first],[then]] = order[direction];
    const text = JSON.stringify({...order,[direction]:[[then],[first]]});
    await writeFile(file,text);
    const result = await cli("--json");
    assert.equal(result.code,1);
    const data = JSON.parse(result.stdout);
    assert.equal(data.kind,"rollout-order-verification");
    assert.equal(data.status,"conflict");
    assert.deepEqual(data.conflict,{direction,step:1,first,then,formId:"create-task",reasons:["enum"]});
    const ci = await cli("--explain-json");
    assert.equal(ci.code,1);
    assert.deepEqual(await cli("--explain-json"),ci);
    const doc = JSON.parse(ci.stdout);
    assert.equal(doc.command,"verify-order");
    assert.deepEqual(doc.report,data);
    assert.deepEqual(doc.notes.filter(n=>n.kind==="order"),[{kind:"order",direction:"forward",
      first:"GET /tasks",then:"POST /tasks",formId:"create-task",resolved:true}]);
    assert.ok(doc.notes.some(n=>n.kind==="submission" && n.code==="enum" && n.field==="title"));
    const detail = await cli("--explain");
    assert.equal(detail.code,1);
    assert.match(detail.stdout,new RegExp(direction+' step 1 .*create-task.*enum'));
    assert.match(detail.stdout,/field "title"/);
    assert.equal(await readFile(file,"utf8"),text);
  }
});

test("all 24 orders in each direction agree with two independent narrowing POST contracts", async t => {
  const root = await mkdtemp(path.join(tmpdir(),"mensor-orders-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  await createPerformanceProject(root,{features:2,actions:1,modules:2});
  const features = ["feature000","feature001"];
  async function release(limit) {
    for (const id of features) {
      const dir = path.join(root,"src/features",id);
      const file = path.join(dir,"feature.mensor.jsonc");
      const contract = JSON.parse(await readFile(file,"utf8"));
      const action = contract.actions[0];
      action.form.documentPath = "/" + id;
      action.input.schema.properties.count.maximum = limit;
      await writeFile(file,JSON.stringify(contract));
      await writeFile(path.join(dir,"views/create0.html"),
        '<form id="create0" method="post" action="' + action.route.path + '">' +
        '<input type="hidden" name="title" value="x"><input type="hidden" name="count" value="' + limit +
        '"><input name="done" type="checkbox" value="on"></form>');
    }
    const compiled = await compileDeploymentArtifacts({root});
    assert.ok(compiled.ok,JSON.stringify(compiled));
    return {manifest:serializeRuntimeManifestV2(compiled.manifest),index:JSON.stringify(compiled.index)};
  }
  const a = await release(2), b = await release(1);
  await roundTripTemplate(root,a,b);
  const order = orderOf(plan(a,b));
  const routes = features.flatMap(id => ["GET /" + id,"POST /" + id + "/create0"]);
  function permutations(items) {
    if (!items.length) return [[]];
    return items.flatMap(item => permutations(items.filter(other => other !== item)).map(rest => [item,...rest]));
  }
  const prepared = prepareRolloutVerification(inputs(a,b));
  assert.ok(prepared.ok);
  const candidates = [], expected = [];
  const orders = permutations(routes);
  assert.equal(orders.length,24);
  for (const direction of ["forward","rollback"]) {
    let accepted = 0;
    for (const sequence of orders) {
      // An old page sends 2. A new server accepts at most 1.
      const current = new Set(direction === "forward" ? [] : routes);
      let failure;
      for (const [i,route] of sequence.entries()) {
        if (direction === "forward") current.add(route);
        else current.delete(route);
        const id = features.find(key => !current.has("GET /" + key) && current.has("POST /" + key + "/create0"));
        if (id) {
          const get = "GET /" + id, post = "POST /" + id + "/create0";
          failure = {direction,step:i+1,first:direction === "forward" ? get : post,then:route,
            formId:"create0",reasons:["value"]};
          break;
        }
      }
      const proposed = {...order,[direction]:sequence.map(route=>[route])};
      const result = verifyRolloutOrder(inputs(a,b),JSON.stringify(proposed));
      assert.deepEqual(prepared.value.verify(JSON.stringify(proposed)),result);
      assert.ok(result.ok,JSON.stringify(result));
      assert.equal(result.value.status,failure ? "conflict" : "verified");
      assert.deepEqual(result.value.conflict,failure ?? null);
      const file = "candidate-" + candidates.length;
      const text = JSON.stringify(proposed);
      await writeFile(path.join(root,file),text);
      candidates.push(file);
      expected.push({number:candidates.length, digest:"sha256:"+createHash("sha256").update(text).digest("hex"),
        status:result.value.status,conflict:result.value.conflict});
      if (!failure) accepted++;
    }
    assert.equal(accepted,6);
  }
  const cli = await templateCli(root,inputs(a,b));
  const batch = await cli(...batchFlags(candidates),"--json");
  assert.equal(batch.code,1);
  assert.deepEqual(JSON.parse(batch.stdout).candidates,expected);
});

async function templateCli(root, pair) {
  for (const [name,text] of Object.entries(pair)) await writeFile(path.join(root,name),text);
  const flags = ["rollout","--baseline","baseline","--current","current",
    "--baseline-index","baselineIndex","--current-index","currentIndex"];
  return async (...extra) => {
    let stdout = "", stderr = "";
    const code = await runCli({cwd:root,argv:[...flags,...extra],stdout:s=>{stdout+=s;},stderr:s=>{stderr+=s;}});
    return {code,stdout,stderr};
  };
}

async function roundTripTemplate(root, a, b) {
  const cli = await templateCli(root,inputs(a,b));
  const report = plan(a,b);
  assert.equal(report.status,"planned");
  const stdout = JSON.stringify(orderOf(report),null,2) + "\n";
  assert.equal(serializeRolloutOrder(report),stdout);
  const before = await readdir(root);
  const generated = await cli("--order-template");
  assert.deepEqual(generated,{code:0,stdout,stderr:""});
  assert.deepEqual(await cli("--order-template","--json"),generated);
  assert.deepEqual(await readdir(root),before);
  assert.deepEqual(await cli("--json"),{code:0,stdout:JSON.stringify(report,null,2)+"\n",stderr:""});
  await writeFile(path.join(root,"candidate.json"),generated.stdout);
  const checked = await cli("--verify-order","candidate.json","--json");
  assert.equal(checked.code,0);
  assert.equal(JSON.parse(checked.stdout).status,"verified");
  return generated.stdout;
}

test("order templates round-trip no-op and atomic plans and reject stale or split schedules", async t => {
  const {root,release} = await setup(t);
  const a = await release(["red"]), b = await release(["red"],"subject");
  const empty = JSON.parse(await roundTripTemplate(root,a,a));
  assert.deepEqual([empty.forward,empty.rollback],[[],[]]);
  const text = await roundTripTemplate(root,a,b);
  assert.equal(verifyRolloutOrder(inputs(b,a),text).ok,false);
  const order = JSON.parse(text);
  assert.equal(order.forward[0].length,2);
  order.forward = order.forward.flat().map(route=>[route]);
  assert.equal(verifyRolloutOrder(inputs(a,b),JSON.stringify(order)).ok,false);
});

test("manual and blocked plans diagnose without issuing an order", async t => {
  const {root,release} = await setup(t);
  const a = await release(["red"]);
  for (const [b,status,code] of [[await release(["red"],"title",{free:true}),"manual",2],
    [await release(["red"],"title",{offered:["blue"]}),"blocked",1]]) {
    const pair = inputs(a,b);
    const cli = await templateCli(root,pair);
    const report = plan(a,b);
    assert.equal(report.status,status);
    assert.equal(serializeRolloutOrder(report),undefined);
    await writeFile(path.join(root,"empty"),JSON.stringify(orderOf(report)));
    const batch = await cli("--verify-orders","empty","--json");
    assert.equal(batch.code,code);
    const doc = JSON.parse(batch.stdout);
    assert.equal(doc.candidates[0].status,status);
    assert.deepEqual(doc.findings,report.findings);
    assert.deepEqual(doc.manualChecks,report.manualChecks);
    const human = await cli("--order-template");
    assert.equal(human.code,code);
    assert.equal(human.stdout,"");
    assert.match(human.stderr,new RegExp("Rollout " + status));
    assert.ok(human.stderr.includes(report.findings[0]));
    const json = await cli("--order-template","--json");
    assert.deepEqual(json,{code,stdout:JSON.stringify(report,null,2)+"\n",stderr:""});
    assert.equal(verifyRolloutOrder(pair,json.stdout).ok,false);
  }
});

test("order template option conflicts are rejected before reading inputs", async t => {
  const {root} = await setup(t);
  for (const args of [["check"],["compatibility"],["rollout","--explain"],["rollout","--verify-order","missing"]]) {
    let stdout = "";
    const code = await runCli({cwd:root,argv:[...args,"--order-template","--json"],stdout:s=>{stdout+=s;},stderr:assert.fail});
    assert.equal(code,2);
    assert.equal(JSON.parse(stdout).failure.code,"cli.usage_invalid");
    assert.match(JSON.parse(stdout).failure.message,/--order-template/);
  }
});

test("prepared verification isolates candidates, reports, caller inputs and explanation collection",async t=>{
  const {release} = await setup(t);
  const a = await release(["red","blue"]), b = await release(["red"]);
  const pair = inputs(a,b);
  const order = orderOf(plan(a,b));
  const good = JSON.stringify(order);
  const conflict = JSON.stringify({...order,rollback:order.forward});
  const notes = [];
  const source = {...pair};
  const prepared = prepareRolloutVerification(source,notes);
  assert.ok(prepared.ok);
  assert.deepEqual(Object.keys(prepared.value),["verify"]);
  const {verify} = prepared.value;
  const expectedNotes = [];
  const expected = verifyRolloutOrder(pair,good,expectedNotes);
  assert.deepEqual(notes,expectedNotes);
  assert.ok(notes.length);
  source.current = "broken";
  source.baselineIndex = "broken";
  const swapped = prepareRolloutVerification(inputs(b,a));
  assert.ok(swapped.ok);
  for (const text of ["{",JSON.stringify({...order,baseline:order.current}),
    JSON.stringify({...order,forward:[]}),conflict,good]) {
    const result = verify(text);
    assert.deepEqual(result,verifyRolloutOrder(pair,text));
    if (result.ok) {
      result.value.manualChecks.length = 0;
      result.value.findings.push("changed");
      if (result.value.conflict) result.value.conflict.reasons[0] = "changed";
    }
    assert.equal(swapped.value.verify(good).ok,false);
    assert.deepEqual(verify(good),expected);
    assert.deepEqual(verify(conflict),verifyRolloutOrder(pair,conflict));
  }
  assert.deepEqual(notes,expectedNotes);
});

test("prepared verification preserves no-op, manual and blocked evidence across rejected candidates",async t=>{
  const {release} = await setup(t);
  const a = await release(["red"]);
  for (const b of [a,await release(["red"],"title",{free:true}),await release(["red"],"title",{offered:["blue"]})]) {
    const pair = inputs(a,b);
    const order = orderOf(plan(a,b));
    const prepared = prepareRolloutVerification(pair);
    assert.ok(prepared.ok);
    const invalid = JSON.stringify({...order,rollback:[["POST /tasks"]]});
    const valid = JSON.stringify(order);
    assert.deepEqual(prepared.value.verify(invalid),verifyRolloutOrder(pair,invalid));
    const expected = verifyRolloutOrder(pair,valid);
    const result = prepared.value.verify(valid);
    assert.deepEqual(result,expected);
    result.value.findings.length = 0;
    assert.deepEqual(prepared.value.verify(valid),expected);
  }
});

test("reused snapshot trees still validate report semantics, targets and duplicate keys", async t => {
  const {release} = await setup(t);
  const a = await release(["red"]);
  const valid = JSON.parse(a.index);
  const text = JSON.stringify(valid.snapshot);
  for (const change of [
    snapshot => {snapshot.targets[0].key[1] = "tasks.other";},
    snapshot => {snapshot.report.actions[0].form.range.start.line = 9999;},
    snapshot => {snapshot.report.status = "failed";},
  ]) {
    const index = structuredClone(valid);
    change(index.snapshot);
    const broken = JSON.stringify(index.snapshot);
    const expected = parseEvidenceSnapshot(broken);
    assert.equal(expected.ok,false);
    assert.deepEqual(parseImpactIndex(JSON.stringify(index)),expected);
    assert.deepEqual(compareEvidence(text,broken),expected);
    assert.deepEqual(prepareRolloutVerification({...inputs(a,a),currentIndex:JSON.stringify(index)}),expected);
  }
  const report = JSON.stringify(valid.snapshot.report);
  const duplicate = '{"report":' + report + ',' + text.slice(1);
  assert.equal(compareEvidence(duplicate,text).ok,false);
  assert.equal(parseEvidenceSnapshot(duplicate).ok,false);
  assert.equal(parseCheckOutputV3(report).ok,true);
  assert.ok(compareEvidence(report,report).ok);
});

test("deployment output conflicts keep their first error, exit code and stream across commands", async () => {
  for (const [argv,json,message] of [
    [["rollout","--help","--explain-json","--order-template"],true,/Use --explain-json without/],
    [["compatibility","--json","--sarif","--retained","private"],false,/--sarif and --json/],
    [["retention-check","--explain-json","--verify-order","private"],true,/Use --explain-json with compatibility/],
    [["rollout","--retained","private","--order-template","--explain"],false,/only with retention-check/],
    [["compatibility","--verify-order","private","--explain","--json"],true,/--verify-order once/],
    [["check","--explain","--json"],true,/Use --explain with compatibility/],
    [["rollout","--order-template","--explain"],false,/--order-template/],
    [["retention-check","one","two","--json","--explain"],true,/at most one comparison root/],
  ]) {
    let stdout="",stderr="";
    const code = await runCli({cwd:process.cwd(),argv,stdout:s=>{stdout+=s;},stderr:s=>{stderr+=s;}});
    assert.equal(code,2);
    assert.equal(json ? stderr : stdout,"");
    const error = json ? JSON.parse(stdout).failure : {message:stderr};
    if (json) assert.equal(error.code,"cli.usage_invalid");
    assert.match(error.message,message);
    assert.doesNotMatch(stdout+stderr,/private/);
  }
});

test("unknown option handling distinguishes a deployment command from a root name", async () => {
  for (const [argv,pattern] of [
    [["--baseline","old","rollout","--private"],/Unknown deployment option/],
    [["check","rollout","--invalid"],/Unknown option/],
  ]) {
    let stderr="";
    const code = await runCli({cwd:process.cwd(),argv,stdout:assert.fail,stderr:s=>{stderr+=s;}});
    assert.equal(code,2);
    assert.match(stderr,pattern);
    assert.doesNotMatch(stderr,/private/);
  }
});

const batchFlags = files => files.flatMap(file => ["--verify-orders",file]);
const batchSource = root => ({root,baseline:"baseline",current:"current",
  baselineIndex:"baselineIndex",currentIndex:"currentIndex"});

test("batch candidates preserve input order, isolate failures and aggregate exit priorities", async t => {
  const {root,release} = await setup(t);
  const a = await release(["red","blue"]), b = await release(["red"]);
  const cli = await templateCli(root,inputs(a,b));
  const order = orderOf(plan(a,b));
  const text = JSON.stringify(order);
  const bad = '{"private":1,"private":2}';
  await writeFile(path.join(root,"ok"), text);
  await writeFile(path.join(root,"bad"), bad);
  await writeFile(path.join(root,"conflict"), JSON.stringify({...order,rollback:order.forward}));
  const digest = value => "sha256:" + createHash("sha256").update(value).digest("hex");
  const all = ["conflict","bad","absent-private","ok"];
  for (const [orders,exit] of [[["ok"],0],[["conflict","ok"],1],[["bad","conflict","ok"],2],[all,3]]) {
    const result = await cli(...batchFlags(orders),"--json");
    assert.equal(result.code,exit);
    assert.equal(result.stderr,"");
    assert.doesNotMatch(result.stdout,/private/);
    const doc = JSON.parse(result.stdout);
    const api = await verifyRolloutOrdersFiles({...batchSource(root),orders});
    assert.deepEqual(api,{ok:true,report:doc});
    assert.equal(doc.kind,"rollout-order-batch");
    assert.equal(doc.schemaVersion,1);
    assert.equal(doc.candidates.length,orders.length);
    assert.deepEqual(doc.candidates.at(-1),{number:orders.length,status:"verified",digest:digest(text),conflict:null});
    if (exit === 3) {
      assert.equal(doc.candidates[0].conflict.direction,"rollback");
      assert.deepEqual(doc.candidates[1],{number:2,digest:digest(bad),status:"invalid",code:"jsonc.duplicate_key"});
      assert.deepEqual(doc.candidates[2],{number:3,digest:null,status:"io-error",code:"path.missing"});
    }
  }
  const human = await cli(...batchFlags(all));
  assert.equal(human.code,3);
  assert.equal(human.stderr,"");
  assert.doesNotMatch(human.stdout,/private/);
  assert.match(human.stdout,/1 +conflict .*rollback step 1/);
  assert.match(human.stdout,/4 +verified/);
  const stale = JSON.stringify({...order,current:order.baseline});
  await writeFile(path.join(root,"stale"),stale);
  const invalid = await cli(...batchFlags(["stale","../private","ok"]),"--json");
  assert.equal(invalid.code,2);
  assert.doesNotMatch(invalid.stdout,/private/);
  assert.deepEqual(JSON.parse(invalid.stdout).candidates,[
    {number:1,digest:digest(stale),status:"invalid",code:"schema.violation"},
    {number:2,digest:null,status:"invalid",code:"path.invalid"},
    {number:3,digest:digest(text),status:"verified",conflict:null},
  ]);
  const many = Array(50).fill("ok");
  const limit = await cli(...batchFlags(many),"--json");
  assert.equal(limit.code,0);
  assert.equal(JSON.parse(limit.stdout).candidates[49].number,50);
  for (const orders of [[],[""],Array(1),[...many,"ok"]]) {
    const result = await verifyRolloutOrdersFiles({...batchSource(root),orders});
    assert.equal(result.failure.code,"orders.inputs_invalid");
  }
  for (const extra of [["--verify-order","ok"],["--order-template"],["--explain"],["--explain-json"],
    ["--verify-orders",""],batchFlags(many),["--config","x"]]) {
    const usage = await cli("--verify-orders","ok",...extra);
    assert.equal(usage.code,3);
    assert.match(usage.stderr+usage.stdout,/--verify-orders/);
  }
  assert.equal((await cli("--verify-orders")).code,3);
  const mixed = await cli("--verify-orders=ok","--order-template","--json");
  assert.equal(mixed.code,3);
  assert.equal(mixed.stderr,"");
  assert.equal(JSON.parse(mixed.stdout).failure.code,"cli.usage_invalid");
  const apiConflict = await verifyRolloutOrdersFiles({...batchSource(root),order:"ok",orders:["ok"]});
  assert.equal(apiConflict.failure.code,"orders.inputs_invalid");
  await writeFile(path.join(root,"baseline"),bad);
  const common = await cli("--verify-orders","missing","--json");
  assert.equal(common.code,2);
  assert.equal(JSON.parse(common.stdout).failure.code,"comparison.incomparable");
  assert.doesNotMatch(common.stdout,/private|candidates/);
});

test("batch candidate budgets count raw bytes including failed UTF-8 decoding", async t => {
  const {root,release} = await setup(t);
  const a = await release(["red"]);
  const cli = await templateCli(root,inputs(a,a));
  const text = JSON.stringify(orderOf(plan(a,a)));
  const limit = 16 * 1024 * 1024;
  await writeFile(path.join(root,"exact"),text.padEnd(limit));
  await writeFile(path.join(root,"over"),text.padEnd(limit+1));
  await writeFile(path.join(root,"encoding"),Buffer.alloc(limit,255));
  await writeFile(path.join(root,"ok"),text);
  const verify = async files => {
    const result = await cli(...batchFlags(files),"--json");
    assert.equal(result.code,3);
    return JSON.parse(result.stdout).candidates.map(row=>row.code ?? row.status);
  };
  assert.deepEqual(await verify(["over","exact","exact","ok"]),
    ["file.size_limit_exceeded","verified","verified","orders.total_limit_exceeded"]);
  assert.deepEqual(await verify(["encoding","ok","exact","ok"]),
    ["file.encoding_invalid","verified","orders.total_limit_exceeded","orders.total_limit_exceeded"]);
});

test("wide malformed proposals do not abort later batch rows", async t => {
  const {root,release} = await setup(t);
  const a = await release(["red"]);
  const cli = await templateCli(root,inputs(a,a));
  const good = orderOf(plan(a,a));
  const wide = JSON.stringify({...good,forward:Array(160000).fill(1)});
  await writeFile(path.join(root,"wide"),wide);
  await writeFile(path.join(root,"good"),JSON.stringify(good));
  const result = await cli(...batchFlags(["wide","good"]),"--json");
  assert.equal(result.code,2,result.stdout);
  assert.equal(result.stderr,"");
  const rows = JSON.parse(result.stdout).candidates;
  assert.deepEqual(rows.map(row=>row.status),["invalid","verified"]);
  assert.equal(rows[0].code,"schema.violation");
  assert.equal(rows[0].digest,"sha256:"+createHash("sha256").update(wide).digest("hex"));
});

test("batch usage exit 3 is specific to rollout including strict parser and output mode failures",async ()=>{
  for (const command of ["release-review","retention-check","compatibility","check","rollout"]) {
    for (const args of [["--verify-orders"],["--verify-orders=bad"],["--verify-orders","bad","--explain-json"]]) {
      let stdout="",stderr="";
      const argv=[command,"--json",...args];
      const code=await runCli({cwd:process.cwd(),argv,stdout:s=>{stdout+=s;},stderr:s=>{stderr+=s;}});
      assert.equal(code,command==="rollout"?3:2,argv.join(" "));
      assert.equal(stderr,"");
      assert.equal(JSON.parse(stdout).failure.code,"cli.usage_invalid");
    }
  }
});

test("mixed recovery agrees with the direct form oracle at every interruption and remaining permutation",async t=>{
  const { recoveryFixture }=await import("./recovery-fixture.mjs");
  const {a,b,c,d,routes,state,input,run,batch}=await recoveryFixture(t);
  function permutations(xs) {
    if (!xs.length) return [[]];
    return xs.flatMap(x=>permutations(xs.filter(y=>y!==x)).map(rest=>[x,...rest]));
  }
  const initial=[a,b,c];
  let inspected=0;
  // Each bit indicates that one route has already reached D. Only D's
  // page offers 2, while each old POST accepts at most 1 on its own route.
  for (let mask=0;mask<8;mask++) {
    const start=state(initial.map((id,i)=>mask & (1<<i)?d:id));
    const remaining=[0,1,2].filter(i=>!(mask & (1<<i)));
    const candidates=[], reports=[];
    for(const permutation of permutations(remaining)) {
      let current=mask;
      let earliest=null;
      for(let i=0;i<=permutation.length;i++){
        if(i) current |= 1<<permutation[i-1];
        const offered=current & 1 ? 2 : 1;
        if([1,2].some(j=>offered>(current & (1<<j)?2:1))) {earliest=i;break;}
      }
      const steps=permutation.map(i=>[routes[i]]);
      const result=await run({...input,start,steps});
      candidates.push(steps);
      reports.push(result);
      assert.equal(result.status,earliest===null?"passed":"failed");
      assert.equal(result.conflict?.step??null,earliest);
      if(earliest!==null){
        assert.equal(result.conflict.reason,"value");
        assert.equal(result.conflict.page.provider,d);
        assert.ok([b,c].includes(result.conflict.provider));
        assert.deepEqual(result.unchecked,earliest<steps.length?{from:earliest+1,through:steps.length}:null);
      }
      inspected++;
    }
    const result=await batch({...input,start},candidates);
    assert.equal(result.contextId,reports[0].contextId);
    assert.deepEqual(result.results,reports);
    const indices=Array.from({length:10},(_,i)=>(i*5+mask+1)%reports.length);
    const repeated=await batch({...input,start},indices.map(i=>candidates[i]));
    assert.deepEqual(repeated.results,indices.map(i=>reports[i]));
  }
  assert.equal(inspected,16);
});

test("recovery checks overlapping atomic groups together and rejects incomplete permutations",async t=>{
  const { recoveryFixture }=await import("./recovery-fixture.mjs");
  const {routes,input,run}=await recoveryFixture(t);
  const [page,first,second]=routes;
  const atomic=[[page,first],[first,second]];
  const split=await run({...input,atomic});
  assert.equal(split.status,"failed");
  assert.equal(split.conflict.reason,"split-atomic-group");
  assert.deepEqual(split.conflict.group,[...routes].sort());
  assert.deepEqual(split.unchecked,{from:1,through:3});
  const together=await run({...input,atomic,steps:[routes]});
  assert.equal(together.status,"passed");
  assert.deepEqual(together.checked,[{step:0,activePages:1},{step:1,activePages:2}]);
  await assert.rejects(run({...input,steps:[[page],[first]]}),/Every changed/);
  await assert.rejects(run({...input,steps:[routes,[first]]}),/exactly once/);
});

test("recovery derives a registration swap group and still checks previous page identities", async t=>{
  const { recoveryFixture }=await import("./recovery-fixture.mjs");
  const { buildRevision }=await import("@0disoft/mensor-compiler");
  const {root,routes,input,run,write,source}=await recoveryFixture(t);
  const [first,second]=source.actions;
  [first.persistentId,second.persistentId]=[second.persistentId,first.persistentId];
  await write("src/features/feature000/feature.mensor.jsonc",source);
  const {id}=await buildRevision({root,output:"swap",parent:input.revisions.at(-1)});
  const revisions=[...input.revisions,{id,directory:"swap"}];
  const target=input.start.map((row,i)=>({...row,provider:id,action:i?source.actions[i-1].persistentId:null}));
  const data={...input,revisions,target};
  const split=await run(data);
  assert.equal(split.conflict.reason,"split-atomic-group");
  assert.deepEqual(split.conflict.group,routes.slice(1));
  const together=await run({...data,steps:[routes]});
  assert.equal(together.status,"failed");
  assert.equal(together.conflict.reason,"wrong-action");
  assert.equal(together.conflict.opened,0);
  assert.equal(together.conflict.provider,id);
  assert.notEqual(together.conflict.actual,together.conflict.expected);
});

test("file-based rollout keeps the selected order, artifacts and symbol across awaits", async t => {
  const { verifyRolloutOrderFiles, traceImpactFiles, compareDeploymentFiles } =
    await import("@0disoft/mensor-compiler/migration-v1");
  const {release,root} = await setup(t);
  const a = await release(["red","blue"]), b = await release(["red"]);
  for (const [name,data] of Object.entries(inputs(a,b))) await writeFile(path.join(root,name),data);
  const order = orderOf(plan(a,b));
  await writeFile(path.join(root,"safe"), JSON.stringify(order));
  await writeFile(path.join(root,"unsafe"), JSON.stringify({...order,forward:order.rollback}));
  const files = {root,baseline:"baseline",current:"current",baselineIndex:"baselineIndex",currentIndex:"currentIndex",order:"unsafe"};
  const unsafe = verifyRolloutOrderFiles(files);
  files.order = "safe";
  const safe = verifyRolloutOrderFiles(files);
  const pair = compareDeploymentFiles(files);
  Object.assign(files,{baseline:"missing",current:"missing",baselineIndex:"missing",currentIndex:"missing",renames:"missing"});
  assert.equal((await unsafe).report.status,"conflict");
  assert.equal((await safe).report.status,"verified");
  assert.equal((await pair).ok,true);

  const {file,name} = JSON.parse(a.index).symbols[0];
  const options = {root,baseline:"baselineIndex",current:"currentIndex",symbol:{file,name}};
  const expected = await traceImpactFiles(options);
  assert.equal(expected.ok,true);
  const pending = traceImpactFiles(options);
  options.symbol.name = "missing-symbol";
  assert.deepEqual(await pending,expected);
});
