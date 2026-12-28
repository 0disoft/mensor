import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { producerFixture } from "./lib/producer-fixture.mjs";

const dirs = process.argv.slice(2);
if (dirs.length !== 2) throw new Error("Supply trusted 2.7 and 2.8 installation directories.");
const [prior, candidate] = await Promise.all(dirs.map(installed));
assert.equal(prior.cli.cliVersion, "2.7.0");
assert.equal(candidate.cli.cliVersion, "2.8.0");
const api = candidate.compiler;
const root = await mkdtemp(path.join(tmpdir(), "mensor-combined-consumer-"));
try {
  await producerFixture(root);
  for (const status of ["passed", "failed"]) {
    if (status === "failed") {
      await writeFile(path.join(root, "src/features/feature000/views/create0.html"), '<form id="create0"></form>');
    }
    const result = await api.analyzeProject({ root });
    const previous = await prior.compiler.checkProject({ root });
    assert.equal(previous.status, status);
    assert.equal(result.report.status, status);
    assert.deepEqual(result.report.diagnostics, previous.diagnostics);
    assert.equal(prior.cli.formatDiagnosticReportSarif(result.report), candidate.cli.formatDiagnosticReportSarif(result.report));
    for (const [key, method, parse] of [
      ["report", api.checkProject, prior.contract.parseCheckOutputV4],
      ["snapshot", api.snapshotProject, prior.contract.parseEvidenceSnapshotV2],
      ["impact", api.indexProjectImpact, prior.contract.parseImpactIndexV2],
    ]) {
      const bytes = JSON.stringify(result[key]);
      assert.equal(JSON.stringify(await method({ root })), bytes);
      assert.ok(parse(bytes).ok, key + " must be readable by the 2.7 contract");
      assert.deepEqual(await api.analyzeProject({ root, outputs: [key] }), { [key]: result[key] });
    }
    assert.equal(result.snapshot.inventoryDigest === null, status === "failed");
  }
  console.log(process.version, "2.7 readers, 2.8 combined and individual outputs passed");
} finally {
  await rm(root, { recursive: true, force: true });
}
