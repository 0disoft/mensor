import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "@0disoft/mensor-cli/migration-v1";
import { checkProject, extractStaticHtmlFormDocument, inspectForm } from "@0disoft/mensor-compiler/migration-v1";

const fixture = fileURLToPath(new URL("../../../fixtures/valid/tiny-tasks/", import.meta.url));
const source = "src/features/tasks/views/index.html";

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-inspect-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function invoke(cwd, ...argv) {
  let stdout = "", stderr = "";
  const code = await runCli({ cwd, argv, stdout: s => { stdout += s; }, stderr: s => { stderr += s; } });
  return { code, stdout, stderr };
}

test("tiny-tasks inventory retains extraction locations and never includes input values", async () => {
  const html = await readFile(path.join(fixture, source), "utf8");
  const form = extractStaticHtmlFormDocument(source, html).forms[0];
  const result = await inspectForm({ root: fixture, source });
  assert.ok(result.ok);
  const [observed] = result.report.forms;
  assert.equal(observed.id, "create-task");
  assert.equal(observed.method, "post");
  assert.equal(observed.action, null);
  assert.deepEqual(observed.range, form.range);
  assert.deepEqual(observed.controls.map(c => c.name), ["_csrf", "title"]);
  assert.deepEqual(observed.controls.map(c => c.range), form.controls.slice(0, 2).map(c => c.range));
  const json = await invoke(fixture, "inspect-form", "--source", source, "--json");
  assert.equal(json.code, 0);
  assert.deepEqual(JSON.parse(json.stdout), result.report);
  const human = await invoke(fixture, "inspect-form", "--source", source);
  assert.match(human.stdout, /4:5.*create-task.*POST.*current document/);
  assert.doesNotMatch(human.stdout + json.stdout, /fixture-token|createTask|<input/);
});

test("contract-free inspection preserves duplicate, missing and externally associated controls", async t => {
  const root = await workspace(t);
  const html = [
    '<input form="a" name="tag" value="private">',
    '<form id="a" action="/tasks?token=private#private"><input name="tag"><input disabled name="skip"></form>',
    '<form id="a"><input type="file" name="upload"><button formaction="/private">OK</button></form>',
    '<form action="https://user:private@example.org"><input type="radio" name="pick"><input type="radio" name="pick"></form>',
  ].join("\n");
  await writeFile(path.join(root, "task.html"), html);
  const args = ["inspect-form", ".", "--source", "task.html"];
  const json = await invoke(root, ...args, "--json");
  const human = await invoke(root, ...args);
  assert.equal(json.code, 0);
  assert.equal(human.code, 0);
  const { forms } = JSON.parse(json.stdout);
  assert.deepEqual(forms.map(f => f.identity), ["duplicate", "duplicate", "missing"]);
  assert.deepEqual(forms.map(f => f.range.start.line), [1, 2, 3]);
  assert.deepEqual(forms[0].controls.map(c => [c.range.start.line, c.multiplicity]), [[0, "repeated"], [1, "repeated"]]);
  assert.equal(forms[0].action, "/tasks");
  assert.deepEqual(forms[1].controls.map(c => c.unsupported), ["file-input", "submitter-route-override"]);
  assert.deepEqual(forms[2].controls.map(c => c.multiplicity), ["mutually-exclusive", "mutually-exclusive"]);
  assert.match(human.stdout, /2:1.*duplicate id/);
  assert.match(human.stdout, /4:1.*missing id.*GET/);
  assert.doesNotMatch(json.stdout + human.stdout, /private|skip|example.org/);
  assert.deepEqual(await readdir(root), ["task.html"]);
  assert.equal(await readFile(path.join(root, "task.html"), "utf8"), html);
});

test("one static source only, bounded reads and no output artifacts", async t => {
  const root = await workspace(t);
  await writeFile(path.join(root, "empty.html"), "<main></main>");
  await writeFile(path.join(root, "large.html"), Buffer.alloc(1048577));
  await writeFile(path.join(root, "bad.html"), Uint8Array.of(255));
  for (const args of [[], ["--source", "../outside.html"], ["--source", "empty.html", "--source", "bad.html"],
    ["--source", "empty.html", "--out", "out.json"], ["--source", "empty.html", "--config", "unused"]]) {
    const result = await invoke(root, "inspect-form", ...args, "--json");
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).failure.kind, "configuration");
  }
  for (const [file, code] of [["missing.html", "path.missing"], ["large.html", "file.size_limit_exceeded"],
    ["bad.html", "file.encoding_invalid"]]) {
    const result = await invoke(root, "inspect-form", "--source", file, "--json");
    assert.equal(result.code, 3);
    assert.equal(JSON.parse(result.stdout).failure.code, code);
    assert.equal(result.stderr, "");
  }
  assert.match((await invoke(root, "inspect-form", "--source", "empty.html")).stdout, /No static forms/);
  assert.deepEqual((await readdir(root)).sort(), ["bad.html", "empty.html", "large.html"]);
});

test("check and compile explain route mismatches only in human output", async t => {
  const root = await workspace(t);
  await cp(fixture, root, { recursive: true });
  const file = path.join(root, source);
  const original = await readFile(file, "utf8");
  for (const [attr, code] of [['method="get"', "form.method_mismatch"],
    ['method="post" action="/elsewhere"', "form.action_mismatch"]]) {
    await writeFile(file, original.replace('method="post"', attr));
    const result = await checkProject({ root });
    assert.ok(result.ok);
    const diagnostic = result.report.diagnostics.find(d => d.code === code);
    assert.ok(diagnostic);
    for (const command of ["check", "compile"]) {
      const human = await invoke(root, command);
      assert.equal(human.code, 1);
      assert.ok(human.stdout.includes("hint: " + diagnostic.repair.hint));
      assert.match(human.stdout, /feature\.mensor\.jsonc:\d+:\d+/);
      const json = await invoke(root, command, "--json");
      assert.equal(json.stdout, JSON.stringify(result.report, null, 2) + "\n");
      assert.equal(json.stderr, "");
    }
    const sarif = await invoke(root, "check", "--sarif");
    assert.equal(JSON.parse(sarif.stdout).version, "2.1.0");
    assert.doesNotMatch(sarif.stdout, /  hint: /);
  }
});

test("inspection hides external URLs after browser whitespace normalization", async t => {
  const root = await workspace(t);
  const actions = ["ht&#9;tps://example.org/private", "/&#10;/example.org/private",
    "&#1;https://example.org/private", "/tasks?private"];
  await writeFile(path.join(root,"targets.html"),actions.map(action => '<form action="' + action + '"></form>').join(""));
  const args = ["inspect-form","--source","targets.html"];
  const json = await invoke(root,...args,"--json");
  const human = await invoke(root,...args);
  assert.equal(json.code,0);
  assert.equal(human.code,0);
  assert.doesNotMatch(json.stdout + human.stdout,/example\.org|private/);
  assert.deepEqual(JSON.parse(json.stdout).forms.map(f=>f.action),["[external]","[external]","[external]","/tasks"]);
});

test("form inspection reads the requested HTML even when the same options are reused", async t => {
  const root = await workspace(t);
  for (const id of ["first","second"]) {
    await writeFile(path.join(root,id+".html"), '<form id="'+id+'"></form>');
  }
  const options = {root,source:"first.html"};
  const first = inspectForm(options);
  options.source = "second.html";
  const second = inspectForm(options);
  options.source = "missing.html";
  const reports = await Promise.all([first,second]);
  assert.deepEqual(reports.map(result => [result.report.source,result.report.forms[0].id]),
    [["first.html","first"],["second.html","second"]]);
});
