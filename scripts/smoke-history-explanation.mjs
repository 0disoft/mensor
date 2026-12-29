import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { producerFixture } from "./lib/producer-fixture.mjs";

const dirs = process.argv.slice(2);
if (dirs.length !== 2) throw new Error("Supply trusted 2.10 and 2.11 installation directories.");
const [prior, current] = await Promise.all(dirs.map(installed));
assert.deepEqual([prior.cli.cliVersion, current.cli.cliVersion], ["2.10.0", "2.11.0"]);
const root = await mkdtemp(path.join(tmpdir(), "mensor-history-"));
try {
  await producerFixture(root);
  const file = path.join(root, "src/features/feature000/feature.mensor.jsonc");
  const data = JSON.parse(await readFile(file, "utf8"));
  async function build(directory, parent) {
    const { id } = await prior.compiler.buildRevision({ root, output: directory, parent });
    return { directory, id };
  }
  const a = await build("base", null);
  const b = await build("main", a);
  const join = await build("join", b);
  const last = await build("last", await build("later", join));
  data.actions[0].id = "renamed";
  await writeFile(file, JSON.stringify(data));
  const side = await build("side", a);
  for (const [chain, expected] of [[[a,b,join],"checked"], [[a,b,join,last],"advisory"], [[a,join],"skipped"]]) {
    const input = { schemaVersion: 1, chain, merges: [{ at: join.id, branch: [a,side] }] };
    await writeFile(path.join(root, "lineage.json"), JSON.stringify(input));
    const args = [root, "lineage.json"];
    const original = await prior.compiler.analyzeHistory(...args);
    const result = await current.compiler.explainHistory(...args);
    assert.equal(current.contract.validateHistoryExplanationV1(result), true);
    assert.equal(result.status, original.status);
    assert.equal(result.lineageId, original.lineageId);
    assert.equal(result.branches[0].check, expected);
    assert.deepEqual(await current.compiler.analyzeHistory(...args), original);
  }
  console.log(process.version, "2.10 history preserved for checked, advisory and skipped merges");
} finally {
  await rm(root, { recursive: true, force: true });
}
