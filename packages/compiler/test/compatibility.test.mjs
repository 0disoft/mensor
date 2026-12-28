import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Parser } from "parse5";
import { compareDeployments, compilePartialProject } from "@0disoft/mensor-compiler";
import { parseRuntimeManifestV2, serializeRuntimeManifestV2 } from "@0disoft/mensor-contract";
import { createReferenceRuntime } from "../../reference-runtime/dist/src/index.js";
import { runCli } from "../../cli/dist/src/index.js";

const text = { kind: "text", trim: true, empty: "reject" };
function release({ name = "choice", id = "create", route = "/tasks", repeat = false,
  choices, extra = false, html } = {}) {
  const key = ["tasks", id];
  const scalar = choices ? { kind: "enum", values: choices } : { kind: "string" };
  const properties = { choice: repeat ? { kind: "array", items: scalar } : scalar };
  const bindings = [{ name, path: ["choice"], decode: choices ? scalar :
    repeat ? { kind: "repeat", items: text } : text }];
  const hidden = field => '<input type="hidden" name="' + field + '" value="private">';
  if (extra) {
    properties.note = { kind: "string" };
    bindings.push({ name: "note", path: ["note"], decode: text });
  }
  const controls = choices ? '<select name="' + name + '" required>' +
    choices.map(v => '<option value="' + v + '">Option</option>').join("") + "</select>"
    : hidden(name).repeat(repeat ? 2 : 1) + (extra ? hidden("note") : "");
  return {
    manifestVersion: 2, producer: { name: "mensor", version: "1.6.0" },
    analysisId: "sha256:" + "a".repeat(64),
    pages: [{ id: '["page","/tasks"]', method: "GET", path: "/tasks",
      html: html ?? '<form id="pick" method="post" action="' + route + '">' + controls + "</form>" }],
    actions: [{ key, id: JSON.stringify(key), handlerId: JSON.stringify(key), method: "POST", path: route,
      input: { schema: { kind: "object", properties, required: Object.keys(properties) },
        formCodec: { encoding: "urlencoded", unknownFields: "reject", bindings } } }],
  };
}
const encode = serializeRuntimeManifestV2;
function compare(a, b, moves) {
  const result = compareDeployments(encode(a), encode(b), moves);
  assert.ok(result.ok, JSON.stringify(result.issues));
  return result.value;
}

async function submit(manifest, body, route = "/tasks") {
  const handlers = Object.fromEntries(manifest.actions.map(a => [a.id, () => ({ kind: "html", body: "ok" })]));
  const runtime = createReferenceRuntime({ manifest, handlers, actionGuard: () => ({ allowed: true }) });
  const response = await runtime.handle(new Request("https://example.test" + route, {
    method: "POST", body: new URLSearchParams(body),
  }));
  return response.status;
}

for (const [label, previous, current, oldBody, newBody, statuses, reason] of [
  ["field rename", {}, {name:"newChoice"}, "choice=private", "newChoice=private", [200,400,400,200], "unexpected"],
  ["required addition", {}, {extra:true}, "choice=private", "choice=private&note=private", [200,400,400,200], "required"],
  ["repeated to scalar", {repeat:true}, {}, "choice=private&choice=private", "choice=private", [200,400,200,200], "multiplicity"],
  ["enum narrowing", {choices:["red","blue"]}, {choices:["red"]}, "choice=blue", "choice=red", [200,400,200,200], "enum"],
]) {
  test(label + " matches real responses in both directions", async () => {
    const a = release(previous), b = release(current);
    const report = compare(a, b);
    assert.equal(report.status, "incompatible");
    const actual = await Promise.all([submit(a, oldBody), submit(b, oldBody), submit(a, newBody), submit(b, newBody)]);
    assert.deepEqual(actual, statuses);
    assert.deepEqual(report.pairs.map(p => p.status), actual.map(s => s === 200 ? "compatible" : "incompatible"));
    assert.ok(report.pairs[1].forms[0].issues.some(i => i.code === reason));
    assert.doesNotMatch(JSON.stringify(report), /private|choice=blue/u);
  });
}

test("route identity, reviewed moves, dead POSTs and unsupported pages", async () => {
  const old = release(), next = release({id:"new"});
  const moves = JSON.stringify({schemaVersion:1, renames:[{from:["tasks","create"],to:["tasks","new"]}]});
  assert.equal(compare(old, next).pairs[1].forms[0].issues[0].code, "wrong-action");
  assert.equal(compare(old, next, moves).status, "compatible");
  assert.equal(compareDeployments(encode(old), encode(old), moves).ok, false);
  const moved = release({id:"new",route:"/new"});
  assert.equal(compare(old, moved, moves).pairs[1].forms[0].issues[0].code, "missing-post");
  assert.equal(await submit(moved, "choice=private"), 405);
  for (const candidate of [{ ...old, pages: [] }, release({html:"<script></script>"})]) {
    assert.equal(compare(old, candidate).pairs[2].status, "unknown");
  }
  assert.equal(compareDeployments("{}", encode(old)).ok, false);
});

test("two separately compiled partial releases pass alone, fail together and compare read-only", async t => {
  const root = await mkdtemp(path.join(tmpdir(),"mensor-rollout-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  await cp(new URL("../../../fixtures/valid/tiny-tasks/", import.meta.url),root,{recursive:true});
  const file = path.join(root, "src/features/tasks/feature.mensor.jsonc");
  const project = JSON.parse(await readFile(file,"utf8"));
  const page = path.join(root, "src/features/tasks/views/index.html");
  const compile = async () => {
    const result = await compilePartialProject({root}, ["tasks"]);
    assert.ok(result.ok, JSON.stringify(result));
    return result.manifest;
  };
  const free = await compile();
  assert.equal(compare(free, free).status, "unknown");
  const releases = [];
  for (const name of ["title","subject"]) {
    project.actions[0].input.formCodec.bindings[0].name = name;
    await writeFile(file, JSON.stringify(project));
    await writeFile(page, '<form id="create-task" method="post"><input type="hidden" name="' + name + '" value="ok"></form>');
    const manifest = await compile();
    releases.push(manifest);
    await writeFile(path.join(root,name+".json"),encode(manifest));
  }
  const [old,next] = releases;
  assert.deepEqual(await Promise.all([submit(old,"title=ok"),submit(next,"title=ok"),
    submit(old,"subject=ok"),submit(next,"subject=ok")]), [200,400,400,200]);
  const before = await readdir(root);
  const cli = async (current,...extra) => {
    let stdout = "", stderr = "";
    const code = await runCli({ cwd:root, argv:["compatibility","--baseline","title.json","--current",current,"--json",...extra],
      stdout:s=>{stdout+=s;}, stderr:s=>{stderr+=s;} });
    assert.equal(stderr,"");
    return { code, value: JSON.parse(stdout) };
  };
  const result = await cli("subject.json");
  assert.equal(result.code,1);
  assert.deepEqual(result.value,compare(old,next));
  assert.equal((await cli("title.json")).code,0);
  assert.equal((await cli("subject.json","--out","bad")).code,2);
  assert.equal((await cli("../bad")).code,2);
  assert.deepEqual(await readdir(root),before);
  await writeFile(path.join(root,"free.json"),encode(free));
  await writeFile(path.join(root,"title.json"),encode(free));
  const uncertain = await cli("free.json");
  assert.equal(uncertain.code,2);
  assert.equal(uncertain.value.status,"unknown");
  assert.equal((await cli("free.json","--baseline","title.json")).code,2);
});

test("radio groups, associated controls, disabled fields and multiple options retain native counts", async () => {
  const opening = '<form id="pick" method="post" action="/tasks">';
  const radio = release({ choices:["red","blue"], html: opening +
    '<input type="radio" name="choice" required value="red">' +
    '<fieldset disabled><input name="ignored"></fieldset></form>' +
    '<input type="radio" name="choice" form="pick" value="blue">' });
  const one = release({ choices:["red"] });
  assert.equal(compare(radio, radio).status, "compatible");
  assert.deepEqual(compare(radio, one).pairs[1].forms[0].issues, [{ code:"enum", field:"choice" }]);
  assert.equal(await submit(one, "choice=blue"), 400);
  const many = release({ repeat:true, html:opening +
    '<select multiple required name="choice"><option value="a">A</option><option value="b">B</option></select></form>' });
  assert.equal(compare(many, many).status, "compatible");
  assert.equal(compare(many, release()).pairs[1].forms[0].issues[0].code, "multiplicity");
  assert.equal(await submit(many, "choice=a&choice=b"), 200);
  const checkbox = release({ html:opening + '<input name="choice" type="checkbox" value="on"></form>' });
  checkbox.actions[0].input.schema.properties.choice = {kind:"boolean"};
  checkbox.actions[0].input.formCodec.bindings[0].decode = {kind:"checkbox",trueValues:["on"],missing:false};
  assert.equal(compare(checkbox, checkbox).status, "compatible");
  assert.equal(await submit(checkbox, ""), 200);
  assert.equal(compare(checkbox, one).pairs[1].forms[0].issues[0].code, "required");
});

test("independent forms on the same page are matched by actual POST, even when keys overlap", () => {
  const old = release(), sibling = release({ route:"/save", id:"save" });
  old.actions.push(sibling.actions[0]);
  old.pages[0].html += sibling.pages[0].html.replace('id="pick"', 'id="save"');
  const next = release();
  const report = compare(old, next);
  const outcomes = report.pairs[1].forms.map(f => [f.path, f.status]);
  assert.deepEqual(outcomes, [["/tasks","compatible"],["/save","incompatible"]]);
  assert.equal(report.pairs[2].status,"compatible");
  assert.equal(report.pairs[3].forms.length,1);
});

test("single-row selects supply a value even without the required attribute", async () => {
  const opening = '<form id="pick" method="post" action="/tasks">';
  for (const [attributes, submits] of [
    ["", true], ["size=1", true], ['size=" +01"', true], ["size=0", true],
    ["size=bad", true], ["size=-1", true], ["size=4294967296", true],
    ["size=2", false], ["size=2x", false], ["multiple size=1", false],
  ]) {
    const html = opening + '<select name="choice" ' + attributes +
      '><option value="red">Red</option></select></form>';
    const version = release({ choices: ["red"], html });
    const report = compare(version, version);
    assert.equal(report.status, submits ? "compatible" : "incompatible", attributes);
    assert.deepEqual(report.pairs[0].forms[0].issues,
      submits ? [] : [{ code: "required", field: "choice" }], attributes);
    assert.equal(await submit(version, submits ? "choice=red" : ""), submits ? 200 : 400, attributes);
  }
});

test("radio group validity and submitted values account for disabled members separately", async () => {
  const radio = attrs => '<input type="radio" name="choice" value="red" ' + attrs + '>';
  for (const [controls, canOmit] of [
    [radio("required") + radio("disabled checked"), true],
    ["<fieldset disabled>" + radio("checked") + "</fieldset>" + radio("required"), true],
    [radio("required readonly"), true],
    [radio("disabled required") + radio(""), false],
    [radio("required readonly") + radio(""), false],
    [radio("disabled checked") + radio("required checked"), false],
    [radio("required") + radio("disabled"), false],
  ]) {
    const html = '<form id="pick" method="post" action="/tasks">' + controls + '</form>';
    const version = release({ choices: ["red"], html });
    const report = compare(version, version);
    assert.equal(report.status, canOmit ? "incompatible" : "compatible", controls);
    assert.deepEqual(report.pairs[0].forms[0].issues,
      canOmit ? [{ code: "required", field: "choice" }] : [], controls);
    assert.equal(await submit(version, "choice=red"), 200);
    if (canOmit) assert.equal(await submit(version, ""), 400);
  }
});

test("readonly checkboxes may be omitted despite required", async () => {
  const html = '<form id="pick" method="post" action="/tasks">' +
    '<input type="checkbox" name="choice" value="red" readonly required></form>';
  const version = release({ choices: ["red"], html });
  const ordinary = release({ choices: ["red"], html: html.replace(" readonly", "") });
  assert.equal(compare(ordinary, ordinary).status, "compatible");
  assert.deepEqual(compare(version, version).pairs[0].forms[0].issues,
    [{ code: "required", field: "choice" }]);
  assert.equal(await submit(version, ""), 400);
  assert.equal(await submit(version, "choice=red"), 200);

  const input = version.actions[0].input;
  input.schema.properties.choice = { kind: "boolean" };
  input.formCodec.bindings[0].decode = { kind: "checkbox", trueValues: ["red"], missing: false };
  assert.equal(compare(version, version).status, "compatible");
  assert.equal(await submit(version, ""), 200);
});

test("route and field inspection parse each distinct page just once", t => {
  const parse = t.mock.method(Parser, "parse");
  const before = release();
  const after = release({ name: "renamed" });
  const report = compare(before, after);
  assert.deepEqual(report.pairs.map(pair => pair.status),
    ["compatible", "incompatible", "incompatible", "compatible"]);
  assert.deepEqual(parse.mock.calls.map(call => call.arguments[0]),
    [before.pages[0].html, after.pages[0].html]);
});

test("unchanged pages share parsing but still check both server contracts", t => {
  const parse = t.mock.method(Parser, "parse");
  const before = release();
  const after = release({ name: "renamed", html: before.pages[0].html });
  const report = compare(before, after);
  assert.equal(parse.mock.callCount(), 1);
  assert.deepEqual(report.pairs.map(pair => pair.status),
    ["compatible", "incompatible", "compatible", "incompatible"]);
  assert.ok(report.pairs[3].forms[0].issues.some(issue => issue.code === "unexpected"));
});

test("identical current-document forms resolve against each page path", () => {
  const html = '<form id="pick" method="post"><input type="hidden" name="choice" value="red"></form>';
  const before = release({ html });
  const after = release({ html });
  after.pages[0].path = "/other";
  after.pages[0].id = '["page","/other"]';
  const report = compare(before, after);
  assert.equal(report.pairs[0].status, "compatible");
  assert.equal(report.pairs[3].forms[0].path, "/other");
  assert.deepEqual(report.pairs[3].forms[0].issues, [{ code: "missing-post" }]);
});

test("public comparison validates original bytes before checking rename metadata", () => {
  const baseline = encode(release());
  const current = encode(release({ extra: true }));
  const digest = text => "sha256:" + createHash("sha256").update(text).digest("hex");
  const result = compareDeployments(baseline, current);
  assert.ok(result.ok);
  assert.deepEqual([result.value.baseline, result.value.current], [digest(baseline), digest(current)]);
  const truncated = current.trimEnd();
  const rejected = parseRuntimeManifestV2(truncated);
  assert.equal(rejected.ok, false);
  assert.deepEqual(compareDeployments(baseline, truncated, "{"), rejected);
  assert.deepEqual(compareDeployments("{}", truncated, "{"), parseRuntimeManifestV2("{}"));
  assert.equal(compareDeployments(baseline, current, "{").ok, false);
});

test("submission explanations keep all four pair verdicts and never copy submitted values", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-explain-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const parse = t.mock.method(Parser, "parse");
  const form = control => '<form method="post" id="pick">' + control + '</form>';
  const examples = [
    ["dynamic-page", '<script>private()</script>', null, null],
    ["dynamic-page", form('<input name="choice" onchange="private()">'), "pick", "choice"],
    ["submitter-override", form("") + '<button form="pick" name="send" formmethod="get">Go</button>', "pick", "send"],
    ["submitter-override", form('<button name="send" formaction="/go?token=private">Go</button>'), "pick", "send"],
    ["form-identity", '<form method="post"></form>', null, null],
    ["form-identity", form("") + form(""), "pick", null],
    ["form-method", '<form id="pick"></form>', "pick", null],
    ["form-encoding", '<form id="pick" method="post" enctype="multipart/form-data"></form>', "pick", null],
    ["form-action", '<form id="pick" method="post" action="https://example.org/private"></form>', "pick", null],
    ["form-action", '<form id="pick" method="post" action="http://[private"></form>', "pick", null],
    ["binding-shape", form('<input type="hidden" name="constructor" value="private">'), "pick", null],
    ["file-input", form('<input name="choice" type="file">'), "pick", "choice"],
    ["image-input", form('<input type="image">'), "pick", null],
    ["skip-validation", form('<button formnovalidate>Go</button>'), "pick", null],
    ["direction-field", form('<input name="choice" dirname="private">'), "pick", "choice"],
    ["select-options", form('<select name="choice"><option>private</option></select>'), "pick", "choice"],
    ["named-submitter", form('<button name="send" value="private">Go</button>'), "pick", "send"],
    ["open-input", form('<input name="choice" value="private">'), "pick", "choice"],
    ["line-break", form('<input name="choice" type="hidden" value="private&#10;x">'), "pick", "choice"],
  ];
  for (const [code, html, formId, field] of examples) {
    const input = encode(release({html}));
    const expected = compareDeployments(input, input);
    const notes = [];
    parse.mock.resetCalls();
    assert.deepEqual(compareDeployments(input, input, undefined, notes), expected);
    assert.equal(parse.mock.callCount(), 1);
    assert.equal(expected.value.status, "unknown", code);
    assert.deepEqual(notes.map(n => [n.pageRevision, n.serverRevision]), [
      ["baseline","baseline"], ["baseline","current"], ["current","baseline"], ["current","current"],
    ]);
    for (const n of notes) assert.deepEqual([n.code,n.page,n.formId,n.field], [code,"/tasks",formId,field]);
    assert.doesNotMatch(JSON.stringify(notes), /private|<input|<form/);
    await writeFile(path.join(root, "release.json"), input);
    let stdout = "";
    const exit = await runCli({ cwd: root, argv: ["compatibility","--baseline","release.json",
      "--current","release.json","--explain"], stdout: text => { stdout += text; }, stderr: assert.fail });
    assert.equal(exit, 2);
    assert.ok(stdout.includes("[" + code + "]"), stdout);
    assert.match(stdout, /baseline page -> current server/);
    assert.doesNotMatch(stdout, /private|<input|<form|undefined/);
    parse.mock.resetCalls();
    const ci = await explanationCli(root,"compatibility","--baseline","release.json","--current","release.json");
    assert.equal(parse.mock.callCount(),1);
    assert.equal(ci.code,exit);
    assert.deepEqual(ci.doc,{schemaVersion:1,kind:"deployment-explanation",command:"compatibility",report:expected.value,notes});
    assert.doesNotMatch(JSON.stringify(ci.doc),/private|<input|<form|undefined/);
  }
});

test("comparison explanations do not bleed between pages, revisions or JSON responses", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-explain-mixed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const old = release({html:'<form id="pick" method="post"><input name="choice"></form>'});
  const next = release({html:'<script>private()</script>'});
  for (const [file, value] of [["old",old], ["new",next]]) await writeFile(path.join(root,file),encode(value));
  async function cli(...argv) {
    let stdout = "", stderr = "";
    const code = await runCli({cwd: root, argv, stdout:s=>{stdout+=s;}, stderr:s=>{stderr+=s;}});
    return { code, stdout, stderr };
  }
  const args = ["compatibility","--baseline","old","--current","new"];
  const plain = await cli(...args);
  const detail = await cli(...args,"--explain");
  assert.equal(detail.code, plain.code);
  assert.match(detail.stdout, /baseline page -> current server\n.*field "choice".*open-input/);
  assert.match(detail.stdout, /current page -> baseline server\n.*dynamic-page/);
  assert.doesNotMatch(plain.stdout, /open-input|dynamic-page/);
  assert.equal((await cli(...args,"--json")).stdout, JSON.stringify(compare(old,next),null,2) + "\n");
  const conflict = await cli(...args,"--json","--explain");
  assert.equal(conflict.code,2);
  assert.equal(JSON.parse(conflict.stdout).failure.code,"cli.usage_invalid");
  assert.equal((await cli("check","--explain")).code,2);
});

test("explanations retain structural failures and distinguish a missing inventory", () => {
  const before = release();
  const after = release({ name: "renamed" });
  for (const [a, b, reason] of [
    [before, after, "required"], [before, after, "unexpected"],
    [release({repeat:true}), before, "multiplicity"],
    [before, release({route:"/other"}), "missing-post"],
    [before, release({id:"another"}), "wrong-action"],
    [before, release({html:'<form id="pick" method="post"><input type="hidden" name="choice" value=""></form>'}), "value"],
    [{...before, pages:[]}, before, "no-pages"],
    [{...before, actions:[]}, before, "unbound-action"],
  ]) {
    const notes = [];
    const result = compareDeployments(encode(a), encode(b), undefined, notes);
    assert.deepEqual(result, compareDeployments(encode(a), encode(b)));
    assert.ok(notes.some(note => note.code === reason), reason);
    assert.doesNotMatch(JSON.stringify(notes), /private/);
  }
});

test("a failed HTML parse explains the page once for each server without leaking the exception", t => {
  const input = encode(release());
  const parse = t.mock.method(Parser, "parse", () => { throw new Error("private"); });
  const notes = [];
  const result = compareDeployments(input, input, undefined, notes);
  assert.equal(result.value.status, "unknown");
  assert.equal(parse.mock.callCount(), 1);
  assert.equal(notes.length, 4);
  for (const note of notes) {
    assert.equal(note.page, "/tasks");
    assert.equal(note.code, "invalid-page");
  }
  assert.doesNotMatch(JSON.stringify(notes), /private/);
});

async function explanationCli(root, ...args) {
  let stdout = "";
  const code = await runCli({cwd:root,argv:[...args,"--explain-json"],
    stdout:value=>{stdout+=value;},stderr:assert.fail});
  const doc = JSON.parse(stdout);
  assert.equal(stdout,JSON.stringify(doc,null,2)+"\n");
  return {code,doc};
}

test("CI compatibility output is stable for passing and failing pairs and excludes hidden values", async t => {
  const root = await mkdtemp(path.join(tmpdir(),"mensor-ci-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  const old = release();
  await writeFile(path.join(root,"old"),encode(old));
  const args = ["compatibility","--baseline","old","--current","next"];
  for (const [next,code] of [[old,0],[release({name:"renamed"}),1]]) {
    await writeFile(path.join(root,"next"),encode(next));
    const expected = compare(old,next);
    const output = await explanationCli(root,...args);
    assert.equal(output.code,code);
    assert.deepEqual(output.doc.report,expected);
    assert.equal(output.doc.command,"compatibility");
    assert.equal(output.doc.notes.length === 0,code === 0);
    assert.doesNotMatch(JSON.stringify(output),/private|<form|<input/);
    assert.deepEqual(await explanationCli(root,...args),output);
  }
});

test("CI explanations reject ambiguous modes and keep input failures separate from reports", async t => {
  const root = await mkdtemp(path.join(tmpdir(),"mensor-ci-errors-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  for (const args of [["check"],["bundle"],["compatibility","--json"],["rollout","--explain"],
    ["rollout","--order-template"],["rollout","--sarif"],["compatibility","--invalid"]]) {
    const {code,doc} = await explanationCli(root,...args);
    assert.equal(code,2);
    assert.equal(doc.failure.code,"cli.usage_invalid");
    assert.equal(doc.status,"error");
    assert.equal(doc.schemaVersion,3);
    assert.ok(!("notes" in doc) && !("report" in doc));
  }
  const args = ["compatibility","--baseline","old","--current","old"];
  const missing = await explanationCli(root,...args);
  assert.equal(missing.code,3);
  assert.equal(missing.doc.failure.code,"path.missing");
  await writeFile(path.join(root,"old"),"{");
  const malformed = await explanationCli(root,...args);
  assert.equal(malformed.code,2);
  assert.equal(malformed.doc.failure.code,"comparison.incomparable");
  assert.ok(!("notes" in malformed.doc));
});

test("CI projection omits extra analyzer properties and keeps forward constraints distinct", async () => {
  const {formatExplanationJson} = await import("../../cli/dist/src/explain.js");
  const submission = {kind:"submission",pageRevision:"baseline",serverRevision:"current",
    page:"/tasks",formId:"pick",path:"/tasks",field:"choice",code:"enum"};
  const order = {kind:"order",first:"GET /tasks",then:"POST /tasks",formId:"pick",resolved:true};
  const injected = {html:"private",value:"private",error:new Error("private"),advice:"private"};
  const report = compare(release(),release());
  const output = formatExplanationJson(report,[
    {...submission,...injected},{...order,...injected},{kind:"impact",key:["tasks","create","private"],...injected},
  ]);
  assert.doesNotMatch(output,/private|html|value|error|advice/);
  assert.deepEqual(JSON.parse(output).notes,[submission,{...order,direction:"forward"},
    {kind:"impact",code:"unknown-impact",key:["tasks","create"]}]);
});
