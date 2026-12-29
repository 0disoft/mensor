import assert from "node:assert/strict";
import fs, { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createProjectAnalyzer, analyzeProject, buildRevision, checkProject, describeInputFailure,
  indexProjectImpact, snapshotProject } from "@0disoft/mensor-compiler";
import { runCli } from "../../cli/dist/src/public.js";
import { AnalysisInputs } from "../dist/src/filesystem.js";
import { producerFixture } from "../../../scripts/lib/producer-fixture.mjs";

const template = "src/features/feature000/views/create0.html";
const config = "mensor.project.jsonc";
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-test-analysis-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await producerFixture(root);
  return { root };
}

test("one analysis reads each source once and produces byte-identical isolated outputs", async t => {
  const options = await fixture(t);
  const expected = {
    report: await checkProject(options), snapshot: await snapshotProject(options), impact: await indexProjectImpact(options),
  };
  const opened = [];
  const open = fs.open;
  const spy = t.mock.method(fs, "open", async (file, ...args) => {
    opened.push(path.relative(options.root, file));
    return open(file, ...args);
  });
  syncBuiltinESMExports();
  let result;
  try {
    result = await analyzeProject(options);
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(opened.filter(file => file === config).length, 1);
  assert.ok(opened.includes(path.normalize(template)));
  assert.equal(new Set(opened).size, opened.length);
  assert.equal(JSON.stringify(result), JSON.stringify(expected));
  result.report.actions[0].key[0] = "edited";
  assert.deepEqual(result.snapshot, expected.snapshot);
  result.snapshot.report.actions.length = 0;
  result.snapshot.targets[0].key[1] = "changed";
  assert.deepEqual(result.impact, expected.impact);
  result.impact.snapshot.targets.length = 0;
  assert.deepEqual(await analyzeProject(options), expected);
});

test("all non-empty selections preserve exact shape and reject invalid requests", async t => {
  const options = await fixture(t);
  const expected = await analyzeProject(options);
  for (let mask = 1; mask < 8; mask++) {
    const keys = Object.keys(expected).filter((_, index) => mask & (1 << index));
    const selected = await analyzeProject({ ...options, outputs: [...keys].reverse() });
    assert.deepEqual(Object.keys(selected), keys);
    for (const key of keys) assert.equal(JSON.stringify(selected[key]), JSON.stringify(expected[key]));
  }
  for (const outputs of [[], ["manifest"], ["impact", "impact"], null, "report", new Array(1)]) {
    await assert.rejects(analyzeProject({ ...options, outputs }), /distinct outputs/u);
  }
});

test("impact-only errors never block report or snapshot requests", async t => {
  const { root } = await fixture(t);
  await writeFile(path.join(root, "src/bad.ts"), "export function broken( {");
  const options = { root, outputs: ["report", "snapshot"] };
  const partial = await analyzeProject(options);
  assert.deepEqual(partial.report, await checkProject({ root }));
  assert.deepEqual(partial.snapshot, await snapshotProject({ root }));
  await assert.rejects(indexProjectImpact({ root }), /malformed source/u);
  await assert.rejects(analyzeProject({ root }), /malformed source/u);
});

test("failed checks expose no publishable inventory and invalid contracts return no partial output", async t => {
  const options = await fixture(t);
  await writeFile(path.join(options.root, template), '<form id="create0"></form>');
  const result = await analyzeProject(options);
  assert.equal(result.report.status, "failed");
  assert.equal(result.snapshot.inventoryDigest, null);
  assert.deepEqual(result.impact, await indexProjectImpact(options));
  assert.deepEqual(result.snapshot, await snapshotProject(options));
  assert.deepEqual(result.report, await checkProject(options));
  await assert.rejects(buildRevision({ ...options, output: "out", parent: null }), /passing manifest/u);
  await writeFile(path.join(options.root, config), "{");
  await assert.rejects(analyzeProject(options), error => {
    assert.match(describeInputFailure(error), /project.jsonc.syntax/u);
    return true;
  });
});

async function externalFixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-analysis-routes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL("../../../fixtures/valid/hono-static-tasks/", import.meta.url), root, { recursive: true });
  const file = path.join(root, "src/features/tasks/feature.mensor.jsonc");
  const feature = JSON.parse(await readFile(file, "utf8"));
  feature.version = 2;
  feature.actions[0].persistentId = "act_consumer0";
  await writeFile(file, JSON.stringify(feature));
  return root;
}

test("external deployment and configured limits still apply to a selected output", async t => {
  const root = await externalFixture(t);
  const cfg = path.join(root, config);
  const project = JSON.parse(await readFile(cfg, "utf8"));
  await writeFile(path.join(root, "external.jsonc"), JSON.stringify(project));
  const options = { root, configFile: "external.jsonc" };
  const selected = await analyzeProject({ ...options, outputs: ["snapshot"] });
  assert.equal(selected.snapshot.inventoryDigest, null);
  assert.equal(selected.snapshot.report.deployment, "external");
  assert.equal(selected.snapshot.report.status, "passed");
  assert.deepEqual(selected.snapshot, await snapshotProject(options));
  await assert.rejects(analyzeProject({ ...options, outputs: ["report"], limits: { maxFiles: 1 } }),
    /file_limit_exceeded/u);
});

test("unverified routes retain their verdict and late changes to an explicit index reject", async t => {
  const root = await externalFixture(t);
  const source = "src/features/tasks/routes/tasks.mjs";
  const route = path.join(root, source);
  await writeFile(route, (await readFile(route, "utf8")).replace("async (context) =>", "async (context, createTask) =>"));
  const argv = ["index-hono-routes", "--source", source, "--receiver", "app", "--json"];
  let output = "";
  assert.equal(await runCli({ cwd: root, argv, stdout: text => { output += text; }, stderr: assert.fail }), 0, output);
  const result = await analyzeProject({ root });
  assert.equal(result.report.status, "unverified");
  assert.equal(result.snapshot.inventoryDigest, null);
  assert.deepEqual(result.impact, await indexProjectImpact({ root }));
  const index = JSON.parse(await readFile(path.join(root, config), "utf8")).routeIndex;
  const verify = AnalysisInputs.prototype.verify;
  t.mock.method(AnalysisInputs.prototype, "verify", async function () {
    await writeFile(path.join(root, index), "{}");
    return verify.call(this);
  });
  await assert.rejects(analyzeProject({ root }), { code: "analysis.changed" });
});

for (const change of ["template", "configuration", "new source", "deleted source"]) {
  test("rejects a late change to " + change + " before returning any output", async t => {
    const { root } = await fixture(t);
    const verify = AnalysisInputs.prototype.verify;
    t.mock.method(AnalysisInputs.prototype, "verify", async function () {
      const file = path.join(root, change === "configuration" ? config : template);
      if (change === "new source") await writeFile(path.join(root, "src/late.ts"), "export const late = 1;");
      else if (change === "deleted source") await rm(file);
      else {
        const text = await readFile(file, "utf8");
        await writeFile(file, text.replace(change === "configuration" ? "manifest" : "title", value => value.toUpperCase()));
      }
      return verify.call(this);
    });
    await assert.rejects(analyzeProject({ root }), error => {
      assert.equal(error.code, "analysis.changed");
      assert.match(describeInputFailure(error), /Retry after edits/u);
      return true;
    });
  });
}

test("reused analysis matches fresh output across edits, discovery changes and failed reads", async t => {
  const { root } = await fixture(t);
  const analyze = createProjectAnalyzer();
  const first = await analyze(root);
  first.report.actions.length = 0;
  const compare = async () => assert.deepEqual(await analyze(root), await analyzeProject({ root }));
  await compare();
  const file = path.join(root, template);
  const original = await readFile(file, "utf8");
  const stats = await fs.stat(file);
  const edited = original.replace('value="x"', 'value="y"');
  assert.notEqual(edited, original);
  await writeFile(file, edited);
  await fs.utimes(file, stats.atime, stats.mtime);
  await compare();
  await writeFile(file, original);
  await writeFile(path.join(root, "src/added.ts"), "export const added = true;");
  await compare();
  await rm(path.join(root, config));
  await assert.rejects(analyze(root));
});
