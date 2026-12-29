import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { producerFixture } from "./producer-fixture.mjs";

const read = async name => JSON.parse(await readFile(new URL("../producer-baselines/" + name + ".json", import.meta.url), "utf8"));

export async function checkProducerReplay(compiler, version, approved) {
  const pins = await read("pins");
  assert.deepEqual(Object.keys(pins), approved, "Each approved producer needs a reviewed release pin");
  assert.ok(Object.hasOwn(pins, version), "Candidate has no reviewed release pin");
  const root = await mkdtemp(path.join(tmpdir(), "mensor-producer-"));
  try {
    await producerFixture(root);
    const baseline = { directory: "self", id: pins[version] };
    const first = await compiler.buildRevision({ root, output: baseline.directory, parent: null });
    assert.equal(first.id, baseline.id, "Candidate release differs from the reviewed pin");
    const load = (directory, file) => readFile(path.join(root, directory, file + ".json"), "utf8");
    for (const [producer, id] of Object.entries(pins)) {
      const directory = producer === version ? baseline.directory : "prior-" + producer;
      if (producer !== version) {
        const archive = await read(producer);
        await mkdir(path.join(root, directory));
        for (const file of ["release", "inventory", "impact", "ledger", "submissions", "manifest"]) {
          await writeFile(path.join(root, directory, file + ".json"), archive[file], { flag: "wx" });
        }
      }
      const parent = { directory, id };
      const output = "next-" + producer;
      const next = await compiler.buildRevision({ root, output, parent });
      const review = { schemaVersion: 1, policy: compiler.rules, scope: "tasks", atomic: [],
        baseline: parent, current: { directory: output, id: next.id },
        history: { known: true, reason: "isolated fixture", active: [] } };
      await writeFile(path.join(root, "review.json"), JSON.stringify(review));
      const prepared = await compiler.prepareReview(root, "review.json");
      const verdict = prepared.verify(JSON.stringify(prepared.summary.template));
      assert.equal(verdict.status, "passed", "Unchanged producer replay failed for " + producer);
      const before = await load(directory, "impact");
      const after = await load(output, "impact");
      assert.equal(compiler.traceImpact(before, after).schemaVersion, 2);
      const snapshot = text => JSON.stringify(JSON.parse(text).snapshot);
      assert.equal(compiler.compareEvidence(snapshot(before), snapshot(after)).status, "passed");
      for (const [dir, expected] of [[directory, producer], [output, version]]) {
        assert.equal(JSON.parse(await load(dir, "inventory")).producer.version, expected);
        assert.equal(JSON.parse(await load(dir, "impact")).snapshot.report.producer.version, expected);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
