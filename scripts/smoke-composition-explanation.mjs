import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { createPerformanceProject } from "./lib/performance-projects.mjs";

const dirs = process.argv.slice(2);
if (dirs.length !== 2) throw new Error("Supply trusted 2.9 and 2.10 installation directories.");
const apps = await Promise.all(dirs.map(installed));
assert.deepEqual(apps.map(a => a.cli.cliVersion), ["2.9.0", "2.10.0"]);
const { compiler, contract } = apps[1];

for (const source of apps) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-explanation-"));
  const read = file => readFile(path.join(root, file), "utf8");
  const write = (file, value) => writeFile(path.join(root, file), JSON.stringify(value));
  try {
    await createPerformanceProject(root, { features: 2, actions: 2, modules: 1 });
    for (const feature of ["feature000", "feature001"]) {
      const file = "src/features/" + feature + "/feature.mensor.jsonc";
      const data = JSON.parse(await read(file));
      data.version = 2;
      for (const [i, action] of data.actions.entries()) {
        action.persistentId = "act_" + feature + i;
        action.form.documentPath = "/" + feature + "/page" + i;
      }
      await write(file, data);
    }
    const build = (output, features) => source.compiler.buildRevision({ root, output, features, parent: null });
    const full = await build("full");
    const first = await build("first", ["feature000"]);
    const input = { schemaVersion: 1, inventoryId: full.inventoryId, parts: [{ directory: "first", id: first.id }] };
    await write("parts.json", input);
    const report = await source.compiler.composeRevisions(root, "parts.json");
    assert.deepEqual(await compiler.composeRevisions(root, "parts.json"), report);
    const gaps = await compiler.explainComposition(root, "parts.json");
    assert.ok(contract.validateCompositionExplanationV1(gaps));
    assert.equal(gaps.status, "manual");
    assert.equal(gaps.missing.length, 4);
    assert.deepEqual(gaps.features, [{ feature: "feature001", routes: report.missing }]);
    for (const row of gaps.missing) assert.deepEqual(row.candidates, ["feature001"]);
    const repair = await build("repair", [gaps.features[0].feature]);
    input.parts.push({ directory: "repair", id: repair.id });
    await write("parts.json", input);
    const result = await compiler.composeRevisions(root, "parts.json", "combined");
    assert.deepEqual(result, await source.compiler.composeRevisions(root, "parts.json"));
    assert.equal(result.status, "complete");
    assert.equal(result.releaseId, full.id);
    for (const file of await readdir(path.join(root, "full"))) {
      assert.equal(await read("combined/" + file), await read("full/" + file));
    }
    console.log(process.version, source.cli.cliVersion, "explanation, rebuild and full release parity passed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
