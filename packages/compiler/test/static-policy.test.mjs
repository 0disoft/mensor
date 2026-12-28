import assert from "node:assert/strict";
import { readFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildRevision, compareEvidence, traceImpact } from "@0disoft/mensor-compiler";
import { fingerprint } from "../dist/src/revision.js";
import { requireProducer, rules } from "../dist/src/static-policy.js";

const fixture = JSON.parse(await readFile(new URL("../../../scripts/producer-baselines/2.4.0.json", import.meta.url), "utf8"));

test("unknown versions cannot compare even when both artifacts claim the same version", () => {
  const original = JSON.parse(fixture.impact);
  for (const version of ["2.4.1", "2.5.0-rc.1", "2.99.0", "3.0.0"]) {
    const unknown = structuredClone(original);
    unknown.snapshot.report.producer.version = version;
    for (const [a, b] of [[unknown, unknown], [unknown, original], [original, unknown]]) {
      assert.throws(() => traceImpact(JSON.stringify(a), JSON.stringify(b)), /Unsupported static/);
      assert.throws(() => compareEvidence(JSON.stringify(a.snapshot), JSON.stringify(b.snapshot)), /Unsupported static/);
    }
  }
  assert.doesNotThrow(() => requireProducer("2.4.0", rules));
  assert.throws(() => requireProducer("2.4.0", "mensor-static-2.1.0"), /Unsupported static/);
});

test("a re-pinned marker cannot authorize unapproved rules", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "parent"));
  const marker = { ...JSON.parse(fixture.release), rules: "mensor-static-2.1.0" };
  for (const [name, bytes] of Object.entries(fixture)) {
    await writeFile(path.join(root, "parent", name + ".json"),
      name === "release" ? JSON.stringify(marker, null, 2) + "\n" : bytes);
  }
  await assert.rejects(buildRevision({ root, parent: { directory: "parent", id: fingerprint(marker) },
    output: "child" }), /Invalid release marker|Unsupported static/);
});
