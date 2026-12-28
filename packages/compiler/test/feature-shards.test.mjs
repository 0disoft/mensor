import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkProject, checkProjectSplit } from "@0disoft/mensor-compiler/migration-v1";
import { executeJob, mergeFeatures, planFeatures } from "../dist/src/feature-shards.js";
import { createPerformanceProject } from "../../../scripts/lib/performance-projects.mjs";

test("merge requires every job, feature and passing action once from the exact run", async () => {
  const features = ["a", "b", "c"].map(id => ({
    feature: { id }, actions: [{ id: "create" }, { id: "remove" }],
  }));
  const jobs = planFeatures(features, 2);
  const check = async index => ({
    diagnostics: [],
    actions: features[index].actions.map(({ id }) => ({
      key: [features[index].feature.id, id], state: "verified",
    })),
  });
  const [a, b] = await Promise.all(jobs.map(job => executeJob(job, check)));
  const [first, last] = a.results;
  const other = await executeJob(planFeatures(features, 2)[0], check);
  assert.deepEqual(mergeFeatures(jobs, [b, a]), await Promise.all([0,1,2].map(check)));
  for (const receipts of [
    [a], [a, a], [a, b, b], [other, b], [structuredClone(a), b],
    [{ ...a, results: [last] }, b],
    [{ ...a, results: [first, first] }, b],
    [{ ...a, results: other.results }, b],
    ...[[], [first.actions[0]], [first.actions[0], first.actions[0]], last.actions].map(actions =>
      [{ ...a, results: [{ ...first, actions }, last] }, b]),
  ]) assert.equal(mergeFeatures(jobs, receipts), undefined);
  await assert.rejects(checkProjectSplit({ root: "." }, 3), RangeError);
  assert.throws(() => planFeatures(features, 3), RangeError);
});

async function compare(root, merged = true) {
  const single = await checkProject({ root });
  for (const count of [2, 4]) {
    const split = await checkProjectSplit({ root }, count);
    assert.equal(split.merged, merged);
    assert.equal(JSON.stringify(split.result), JSON.stringify(single));
  }
  return single;
}

test("external registrations and empty jobs preserve canonical results", async () => {
  for (const name of ["tiny-tasks", "hono-static-tasks", "node-static-rsvp"]) {
    const root = fileURLToPath(new URL("../../../fixtures/valid/" + name, import.meta.url));
    assert.equal((await compare(root)).report.status, "passed");
  }
});

test("diagnostics, global module rules, conflicting dispatch and ordered fallback", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-split-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await createPerformanceProject(root, { features: 5, actions: 2, modules: 3 });
  const file = (i, name) => path.join(root, "src/features/feature00" + i, name);
  const view = i => file(i, "views/create0.html");
  const original = await Promise.all([0,1].map(i => readFile(view(i), "utf8")));
  assert.equal((await compare(root)).report.actions.length, 10);
  for (const i of [0,1]) await writeFile(view(i), original[i].replace('name="title"', 'name="other"'));
  const leaf = file(3, "shared/domain/model/module-2.ts");
  const saved = await readFile(leaf, "utf8");
  await writeFile(leaf, 'import "../../../server/create0.js";\n' + saved);
  const config = path.join(root, "mensor.project.jsonc");
  const project = JSON.parse(await readFile(config, "utf8"));
  project.ownershipRules = [{ id: "tests", kind: "test", suffixes: [".test.ts"], withinFeature: "tests" }];
  await writeFile(config, JSON.stringify(project));
  const misplaced = file(4, "server/view.test.ts");
  await writeFile(misplaced, "");
  const drift = await compare(root);
  assert.ok(drift.report.diagnostics.some(d => d.code === "file.ownership_mismatch"));
  await rm(misplaced);
  assert.equal(drift.report.status, "failed");
  assert.ok(drift.report.diagnostics.some(d => d.code === "module.boundary_violation"));
  assert.equal(drift.report.actions.filter(a => a.state === "mismatch").length, 2);
  await writeFile(leaf, saved);
  for (const i of [0,1]) await writeFile(view(i), original[i].replace("/feature000/", "/feature001/"));
  const contract = file(0, "feature.mensor.jsonc");
  const data = JSON.parse(await readFile(contract, "utf8"));
  data.actions[0].route.path = "/feature001/create0";
  await writeFile(contract, JSON.stringify(data));
  assert.equal((await compare(root)).failure.code, "runtime_manifest.duplicate_action_route");
  for (const i of [0,1]) await rm(file(i, "server/create0.ts"));
  const failed = await compare(root, false);
  assert.equal(failed.failure.code, "handler.not_discovered");
});
