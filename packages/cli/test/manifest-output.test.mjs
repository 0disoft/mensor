import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-artifact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("an exclusive-create collision preserves the other file and the prior artifact", async t => {
  const root = await workspace(t);
  // Isolate the writer's counter from other tests in this process.
  const { writeManifestAtomic } = await import("../dist/src/manifest-output.js?collision");
  const existing = path.join(root, ".manifest.json." + process.pid + ".1.tmp");
  const output = path.join(root, "manifest.json");
  await writeFile(existing, "another writer");
  await writeFile(output, "previous");
  await assert.rejects(writeManifestAtomic(root, "manifest.json", "next"), { code: "EEXIST" });
  assert.equal(await readFile(existing, "utf8"), "another writer");
  assert.equal(await readFile(output, "utf8"), "previous");
  await writeManifestAtomic(root, "manifest.json", "next");
  assert.equal(await readFile(output, "utf8"), "next");
  assert.equal(await readFile(existing, "utf8"), "another writer");
});
