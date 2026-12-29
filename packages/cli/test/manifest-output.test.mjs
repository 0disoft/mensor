import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import fs, { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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

test("concurrent artifacts can share newly created parent directories", async t => {
  const { writeManifestAtomic } = await import("../dist/src/manifest-output.js");
  const root = await workspace(t);
  const names = Array.from({ length: 16 }, (_, index) => index + ".json");
  const results = await Promise.allSettled(names.map(name =>
    writeManifestAtomic(root, "new/build/" + name, name)
  ));
  for (const result of results) assert.equal(result.status, "fulfilled");
  const directory = path.join(root, "new", "build");
  assert.deepEqual((await readdir(directory)).sort(), names.sort());
  for (const name of names) assert.equal(await readFile(path.join(directory, name), "utf8"), name);
  await assert.rejects(writeManifestAtomic(root, "new/build/0.json/child", "bad"), /only directories/u);
  assert.equal(await readFile(path.join(directory, "0.json"), "utf8"), "0.json");
});

test("concurrent partial bundles still reserve their final directory exclusively", async t => {
  const { writePartialBundle } = await import("../dist/src/manifest-output.js");
  const root = await workspace(t);
  const results = await Promise.allSettled([0, 1].map(id =>
    writePartialBundle(root, "new/bundle", "manifest" + id, "inclusion" + id)
  ));
  const winner = results.findIndex(result => result.status === "fulfilled");
  assert.notEqual(winner, -1);
  assert.equal(results[1 - winner].reason.code, "EEXIST");
  for (const name of ["manifest", "inclusion"]) {
    assert.equal(await readFile(path.join(root, "new", "bundle", name + ".json"), "utf8"), name + winner);
  }
});

test("bundle publishes the manifest last and compensates only completed writes", async t => {
  const { writeBundle } = await import("../dist/src/manifest-output.js");
  const root = await workspace(t);
  const rename = fs.rename;
  let attempts = [];
  let failAt;
  const mock = t.mock.method(fs, "rename", async (from, to) => {
    attempts.push(path.basename(to));
    if (attempts.length === failAt) {
      await writeFile(path.join(path.dirname(to), "unrelated.txt"), "keep");
      throw new Error("injected rename failure");
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    const files = { impact: "graph", inclusion: "selection", manifest: "runtime" };
    for (const position of [2, 3, undefined]) {
      attempts = [];
      failAt = position;
      const dir = "release-" + position;
      const operation = writeBundle(root, dir, files);
      if (position) {
        await assert.rejects(operation, /injected rename failure/);
        assert.deepEqual(await readdir(path.join(root, dir)), ["unrelated.txt"]);
        assert.equal(await readFile(path.join(root, dir, "unrelated.txt"), "utf8"), "keep");
      } else {
        await operation;
      }
      assert.deepEqual(attempts, ["impact.json", "inclusion.json", "manifest.json"].slice(0, position));
    }
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test("competing bundle writers cannot mix impact and manifest files", async t => {
  const { writeBundle } = await import("../dist/src/manifest-output.js");
  const root = await workspace(t);
  const results = await Promise.allSettled([0, 1].map(id =>
    writeBundle(root, "release", { impact: "index" + id, manifest: "manifest" + id })
  ));
  const winner = results.findIndex(result => result.status === "fulfilled");
  assert.notEqual(winner, -1);
  assert.equal(results[1 - winner].reason.code, "EEXIST");
  assert.equal(await readFile(path.join(root, "release/impact.json"), "utf8"), "index" + winner);
  assert.equal(await readFile(path.join(root, "release/manifest.json"), "utf8"), "manifest" + winner);
});

test("bundle reader distinguishes an interrupted write from a manifest without an impact index", async t => {
  const {planRolloutFiles} = await import("@0disoft/mensor-compiler/migration-v1");
  const root = await workspace(t);
  const dir = path.join(root,"release");
  await fs.mkdir(dir);
  const options = {root,baselineBundle:"release",currentBundle:"release"};
  const missing = await planRolloutFiles(options);
  assert.equal(missing.failure.code,"bundle.incomplete");
  await writeFile(path.join(dir,"manifest.json"),"{}");
  const incomplete = await planRolloutFiles(options);
  assert.equal(incomplete.failure.code,"bundle.impact_missing");
  await writeFile(path.join(dir,"impact.json"),"{}");
  await fs.mkdir(path.join(dir,"inclusion.json"));
  assert.equal((await planRolloutFiles(options)).failure.code,"path.not_file");
  await fs.symlink(dir,path.join(root,"linked"),"junction");
  assert.equal((await planRolloutFiles({...options,baselineBundle:"linked"})).failure.code,"path.symlink_forbidden");
});

test("failed publication preserves replaced staging and bundle files but rolls back its own writes", async t => {
  const { writeBundle } = await import("../dist/src/manifest-output.js");
  const root = await workspace(t);
  const target = path.join(root,"bundle");
  const rename = fs.rename;
  let temporary;
  const failure = new Error("interrupted publication");
  const mock = t.mock.method(fs,"rename",async (from,to) => {
    if (path.basename(to) !== "manifest.json") return rename(from,to);
    temporary = from;
    for (const file of [from,path.join(target,"impact.json")]) {
      await rename(file,file+".moved");
      await writeFile(file,"another writer");
    }
    throw failure;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(writeBundle(root,"bundle",{impact:"graph",inclusion:"selection",manifest:"runtime"}),
      error => error === failure);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(temporary,"utf8"),"another writer");
  assert.equal(await readFile(path.join(target,"impact.json"),"utf8"),"another writer");
  for (const file of ["manifest.json","inclusion.json"]) {
    await assert.rejects(readFile(path.join(target,file)),{code:"ENOENT"});
  }
});

test("a failed writer does not remove a replacement directory at the same path", async t => {
  const { writeBundle } = await import("../dist/src/manifest-output.js");
  const root = await workspace(t);
  const target = path.join(root,"bundle");
  const rename = fs.rename;
  const mock = t.mock.method(fs,"rename",async () => {
    await rename(target,target+".moved");
    await fs.mkdir(target);
    throw new Error("directory replaced");
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(writeBundle(root,"bundle",{manifest:"runtime"}),/directory replaced/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(await readdir(target),[]);
});
