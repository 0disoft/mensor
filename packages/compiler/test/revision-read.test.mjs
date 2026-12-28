import assert from "node:assert/strict";
import fs, { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildRevision, composeRevisions, packReview, rules } from "@0disoft/mensor-compiler";
import { readRevision } from "../dist/src/revision.js";
import { producerFixture } from "../../../scripts/lib/producer-fixture.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-revision-read-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await producerFixture(root);
  const { id, files } = await buildRevision({ root, output: "first", parent: null });
  const file = name => path.join(root, "first", name);
  const sizes = new Map();
  for (const name of Object.keys(files)) sizes.set(name, (await readFile(file(name))).length);
  const total = [...sizes.values()].reduce((a, b) => a + b);
  const budget = remaining => ({ remaining, exceeded: "Test budget exceeded." });
  const load = limit => readRevision(root, "first", id, limit);
  return { root, file, total, sizes, budget, load };
}

// Observe the real handles. A file rejected after fstat must never reach read().
function observe(t, { beforeOpen, beforeStat } = {}) {
  const open = fs.open, lstat = fs.lstat;
  const bodies = [], stats = [];
  const handles = t.mock.method(fs, "open", async (file, ...args) => {
    const name = path.basename(file);
    await beforeOpen?.(name);
    const handle = await open(file, ...args);
    const read = handle.read.bind(handle);
    handle.read = async (...params) => {
      const result = await read(...params);
      if (result.bytesRead > 0 && params[3] === 0) bodies.push(name);
      return result;
    };
    return handle;
  });
  const metadata = t.mock.method(fs, "lstat", async (file, ...args) => {
    const name = path.basename(file);
    stats.push(name);
    await beforeStat?.(name, stats.filter(item => item === name).length);
    return lstat(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    handles.mock.restore();
    metadata.mock.restore();
    syncBuiltinESMExports();
  });
  return { bodies, stats };
}

test("one verified revision reads six bodies and charges exactly five components", async t => {
  const { load, total, sizes, budget } = await fixture(t);
  const limit = budget(total);
  const { bodies, stats } = observe(t);
  const revision = await load(limit);
  assert.equal(limit.remaining, 0);
  assert.deepEqual(bodies.sort(), ["release.json", ...sizes.keys()].sort());
  // Pre-open, post-read and final revision identity checks.
  for (const name of bodies) assert.equal(stats.filter(file => file === name).length, 3);
  assert.equal(Object.values(revision.files).reduce((sum, text) => sum + Buffer.byteLength(text), 0), total);
});

test("cumulative limit rejects one byte over before reading the offending body", async t => {
  const { load, total, budget } = await fixture(t);
  const limit = budget(2 * total - 1);
  const { bodies } = observe(t);
  await load(limit);
  assert.equal(limit.remaining, total - 1);
  bodies.length = 0;
  await assert.rejects(load(limit), /Test budget exceeded/u);
  assert.ok(bodies.includes("manifest.json"));
  assert.ok(!bodies.includes("submissions.json"));
  assert.equal(limit.remaining, total - 1);
  bodies.length = 0;
  await assert.rejects(load(budget(0)), /Test budget exceeded/u);
  assert.deepEqual(bodies, ["release.json"]);
});

test("a same-size change to a parsed component cannot bypass canonical comparison", async t => {
  const { load, file } = await fixture(t);
  const target = file("impact.json");
  const original = await readFile(target, "utf8");
  const changed = original.replace("  ", "\t ");
  assert.notEqual(changed, original);
  assert.equal(Buffer.byteLength(changed), Buffer.byteLength(original));
  await writeFile(target, changed);
  await assert.rejects(load(), /component mismatch: impact.json/u);
});

test("a same-size path replacement after parsing aborts verification", async t => {
  const { load, file, root } = await fixture(t);
  const target = file("inventory.json");
  const next = path.join(root, "replacement");
  const original = await readFile(target, "utf8");
  await writeFile(next, original.replace("consumer0", "consumer1"));
  observe(t, { beforeOpen: async name => {
    if (name === "manifest.json") await rename(next, target);
  } });
  await assert.rejects(load(), { code: "file.changed_during_read" });
});

for (const altered of [false, true]) {
  test("unavailable final metadata forces a bounded re-read" + (altered ? " and rejects changed bytes" : ""), async t => {
    const { load, file, budget, total } = await fixture(t);
    const limit = budget(total);
    const { bodies } = observe(t, { beforeStat: async (name, count) => {
      if (name !== "ledger.json" || count !== 3) return;
      if (altered) {
        const text = await readFile(file(name), "utf8");
        await writeFile(file(name), text.replace("consumer0", "consumer1"));
      }
      throw new Error("Metadata temporarily unavailable");
    } });
    if (altered) await assert.rejects(load(limit), /component mismatch: ledger.json/u);
    else {
      await load(limit);
      assert.equal(limit.remaining, 0);
    }
    assert.equal(bodies.filter(name => name === "ledger.json").length, 2);
  });
}

test("composition validates each location independently before deduplicating identical IDs", async t => {
  const { root } = await fixture(t);
  const { id, inventoryId } = await buildRevision({ root, output: "part-a", parent: null, features: ["feature000"] });
  await cp(path.join(root, "part-a"), path.join(root, "part-b"), { recursive: true });
  const parts = ["part-a", "part-b"].map(directory => ({ directory, id }));
  await writeFile(path.join(root, "parts.json"), JSON.stringify({ schemaVersion: 1, inventoryId, parts }));
  assert.equal((await composeRevisions(root, "parts.json")).status, "complete");
  const file = path.join(root, "part-b/submissions.json");
  const original = await readFile(file, "utf8");
  await writeFile(file, original.replace("  ", "\t "));
  await assert.rejects(composeRevisions(root, "parts.json", "out"), /component mismatch: submissions.json/u);
  await assert.rejects(readFile(path.join(root, "out/release.json")), { code: "ENOENT" });
});

test("release directories and all components are private from creation", async t => {
  const {root} = await fixture(t);
  const directory = path.join(root,"private");
  const mkdir = t.mock.method(fs,"mkdir");
  const write = t.mock.method(fs,"writeFile");
  syncBuiltinESMExports();
  try {
    const {files} = await buildRevision({root,output:"private",parent:null,features:["feature000"]});
    const creation = mkdir.mock.calls.find(call => call.arguments[0] === directory);
    assert.equal(creation.arguments[1].mode,0o700);
    const writes = write.mock.calls.filter(call => path.dirname(call.arguments[0]) === directory);
    assert.equal(writes.length,Object.keys(files).length + 1);
    for (const call of writes) {
      assert.equal(call.arguments[2].flag,"wx");
      assert.equal(call.arguments[2].mode,0o600);
    }
    if (process.platform !== "win32") {
      assert.equal((await fs.stat(directory)).mode & 0o077,0);
      for (const name of [...Object.keys(files),"release.json"]) {
        assert.equal((await fs.stat(path.join(directory,name))).mode & 0o077,0);
      }
    }
  } finally {
    mkdir.mock.restore();
    write.mock.restore();
    syncBuiltinESMExports();
  }
});

test("review packs are owner-only from staging through publication", async t => {
  const {root,load} = await fixture(t);
  const baseline = {directory:"first",id:(await load()).id};
  const next = await buildRevision({root,output:"next",parent:baseline});
  await writeFile(path.join(root,"review.json"),JSON.stringify({
    schemaVersion:1,policy:rules,scope:"example",baseline,current:{directory:"next",id:next.id},
    atomic:[],history:{known:true,reason:"checked",active:[]},
  }));
  const open = t.mock.method(fs,"open");
  syncBuiltinESMExports();
  try {
    await packReview(root,"review.json","review.pack");
    const writes = open.mock.calls.filter(call => call.arguments[1] === "wx");
    assert.equal(writes.length,1);
    assert.equal(writes[0].arguments[2],0o600);
    if (process.platform !== "win32") {
      assert.equal((await fs.stat(path.join(root,"review.pack"))).mode & 0o077,0);
    }
  } finally {
    open.mock.restore();
    syncBuiltinESMExports();
  }
});
