import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseCheckOutputV4 } from "@0disoft/mensor-contract";
import { cliVersion, formatDiagnosticReportSarif, runCli } from "../dist/src/public.js";
import { producerFixture } from "../../../scripts/lib/producer-fixture.mjs";

async function setup(t, hono = false) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-sarif-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  if (hono) await cp(new URL("../../../fixtures/valid/hono-static-tasks/", import.meta.url), root, { recursive: true });
  else await producerFixture(root);
  const read = file => readFile(path.join(root, file), "utf8");
  const write = (file, value) => writeFile(path.join(root, file), value);
  async function run(...argv) {
    let stdout = "", stderr = "";
    const code = await runCli({ cwd: root, argv, stdout: s => { stdout += s; }, stderr: s => { stderr += s; } });
    return { code, stdout, stderr };
  }
  return { root, read, write, run };
}

function matchLocation(location, source) {
  const { start, end } = source.range;
  assert.equal(decodeURIComponent(location.artifactLocation.uri), source.file);
  assert.deepEqual(location.region, {
    startLine: start.line + 1, startColumn: start.character + 1,
    endLine: end.line + 1, endColumn: end.character + 1,
  });
}

async function compare(run, code) {
  const raw = await run("check", "--json");
  const sarif = await run("check", "--sarif");
  assert.equal(raw.code, code, raw.stderr);
  assert.equal(sarif.code, code, sarif.stderr);
  assert.equal(sarif.stderr, "");
  const report = JSON.parse(raw.stdout);
  assert.equal(report.schemaVersion, 4);
  assert.ok(parseCheckOutputV4(raw.stdout).ok);
  assert.equal(sarif.stdout, formatDiagnosticReportSarif(report));
  assert.deepEqual(await run("check", "--diagnose", "--sarif"), sarif);
  const log = JSON.parse(sarif.stdout);
  assert.equal(log.version, "2.1.0");
  assert.equal(log.runs.length, 1);
  const { results, tool } = log.runs[0];
  assert.equal(tool.driver.semanticVersion, cliVersion);
  const codes = [...new Set(report.diagnostics.map(d => d.code))].sort();
  assert.deepEqual(tool.driver.rules.map(r => r.id), codes);
  assert.equal(results.length, report.diagnostics.length);
  for (const [index, d] of report.diagnostics.entries()) {
    const result = results[index];
    assert.equal(result.ruleId, d.code);
    assert.equal(result.ruleIndex, codes.indexOf(d.code));
    assert.equal(result.level, d.severity);
    assert.equal(result.message.text, d.message);
    assert.deepEqual(result.properties, { category: d.category, facts: d.facts, repair: d.repair });
    assert.equal(result.locations.length, 1);
    matchLocation(result.locations[0].physicalLocation, d);
    assert.equal(result.relatedLocations?.length ?? 0, d.related.length);
    for (const [i, related] of d.related.entries()) {
      const mapped = result.relatedLocations[i];
      assert.equal(mapped.id, i + 1);
      assert.equal(mapped.properties.role, related.role);
      assert.equal(mapped.message.text, related.message);
      matchLocation(mapped.physicalLocation, related);
    }
  }
  return results;
}

test("v4 clean checks emit one empty run and leave default JSON unchanged", async t => {
  const { run } = await setup(t);
  assert.deepEqual(await run("check"), await run("check", "--json"));
  assert.deepEqual(await compare(run, 0), []);
});

test("v4 preserves Korean paths, UTF-16 columns, repeated codes and multiple related locations", async t => {
  const { read, write, run } = await setup(t);
  const prefix = "src/features/feature000/";
  const file = prefix + "feature.mensor.jsonc";
  const feature = JSON.parse(await read(file));
  const template = "views/입력 #1%.html";
  feature.actions[0].form.template = template;
  await write(file, JSON.stringify(feature, null, 2));
  await write(prefix + template, '<div>설명</div>\n한글🐳<form method="get" id="create0"><input name="other"></form>');
  const results = await compare(run, 1);
  assert.ok(results.filter(r => r.ruleId === "form.field_missing").length > 1);
  const mismatch = results.find(r => r.ruleId === "form.action_mismatch");
  assert.equal(mismatch.relatedLocations.length, 2);
  const location = mismatch.locations[0].physicalLocation;
  assert.equal(location.region.startLine, 2);
  assert.equal(location.region.startColumn, 5);
  assert.equal(location.artifactLocation.uri, prefix + "views/%EC%9E%85%EB%A0%A5%20%231%25.html");
});

test("an unverified check retains exit 2 and its real route and form findings", async t => {
  const { read, write, run } = await setup(t, true);
  const prefix = "src/features/tasks/";
  const file = prefix + "feature.mensor.jsonc";
  const feature = JSON.parse(await read(file));
  feature.version = 2;
  feature.actions[0].persistentId = "act_consumer0";
  await write(file, JSON.stringify(feature));
  const source = prefix + "routes/tasks.mjs";
  const html = prefix + "views/index.html";
  await write(source, (await read(source)).replace("async (context) =>", "async (context, createTask) =>"));
  await write(html, (await read(html)).replace('name="title"', 'name="other"'));
  assert.equal((await run("index-hono-routes", "--source", source, "--receiver", "app", "--json")).code, 0);
  const results = await compare(run, 2);
  assert.ok(results.some(r => r.ruleId === "route.target_unverified"));
  assert.ok(results.some(r => r.ruleId === "form.field_missing"));
});

test("v4 option and configuration errors never emit a SARIF run", async t => {
  const { run } = await setup(t);
  for (const [args, expected] of [
    [["check", "--json", "--sarif"], /cannot be combined/u],
    [["check", "--sarif", "--json"], /cannot be combined/u],
    [["snapshot", "--sarif"], /only available for check/u],
    [["check", "--sarif", "--sarif"], /once/u],
    [["check", "--sarif", "--diagnose", "--config", "absent.jsonc"], /file.missing/u],
  ]) {
    const result = await run(...args);
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, expected);
  }
});
