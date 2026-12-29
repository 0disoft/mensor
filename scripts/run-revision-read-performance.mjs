import assert from "node:assert/strict";
import fs, { mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { producerFixture } from "./lib/producer-fixture.mjs";

const dirs = process.argv.slice(2);
if (dirs.length !== 3) throw new Error("Supply trusted 2.4, 2.8 and 2.9 installations.");
const apps = await Promise.all(dirs.map(installed));
assert.deepEqual(apps.map(app => app.cli.cliVersion), ["2.4.0", "2.8.0", "2.9.0"]);

// Count only operations inside release directories, outside the timing loop.
async function observe(root, operation) {
  const { open, lstat } = fs;
  const counts = { bodies: 0, bytes: 0, fstat: 0, lstat: 0 };
  const tracked = file => file !== root && path.basename(file) !== "lineage.json";
  fs.lstat = async (file, ...args) => {
    if (tracked(file)) counts.lstat++;
    return lstat(file, ...args);
  };
  fs.open = async (file, ...args) => {
    const handle = await open(file, ...args);
    if (tracked(file)) {
      const read = handle.read.bind(handle), stat = handle.stat.bind(handle);
      handle.stat = (...params) => { counts.fstat++; return stat(...params); };
      handle.read = async (...params) => {
        const result = await read(...params);
        if (params[3] === 0 && result.bytesRead) counts.bodies++;
        counts.bytes += result.bytesRead;
        return result;
      };
    }
    return handle;
  };
  syncBuiltinESMExports();
  try {
    await operation();
    return counts;
  } finally {
    fs.open = open;
    fs.lstat = lstat;
    syncBuiltinESMExports();
  }
}

const root = await mkdtemp(path.join(tmpdir(), "mensor-read-"));
try {
  await producerFixture(root);
  const chain = [];
  for (let i = 0; i < 5; i++) {
    const directory = "release-" + i;
    const { id } = await apps[0].compiler.buildRevision({ root, output: directory, parent: chain.at(-1) ?? null });
    chain.push({ directory, id });
  }
  await writeFile(path.join(root, "lineage.json"), JSON.stringify({ schemaVersion: 1, chain, merges: [] }));
  const jobs = apps.map(app => () => app.compiler.analyzeHistory(root, "lineage.json"));
  const reference = await jobs[0]();
  assert.equal(reference.status, "passed");
  const expected = JSON.stringify(reference);
  const measurements = [];
  for (const job of jobs) measurements.push(await observe(root, job));
  assert.deepEqual(measurements.map(m => m.bodies), [45, 45, 30]);
  assert.ok(measurements[2].bytes < measurements[1].bytes);
  const times = apps.map(() => []);
  for (let round = 0; round < 24; round++) {
    for (let j = 0; j < jobs.length; j++) {
      const i = (round + j) % jobs.length;
      const start = performance.now();
      const result = await jobs[i]();
      const elapsed = performance.now() - start;
      assert.equal(JSON.stringify(result), expected);
      if (round >= 4) times[i].push(elapsed);
    }
  }
  for (const [i, values] of times.entries()) {
    values.sort((a,b) => a - b);
    console.log(JSON.stringify({ node: process.version, version: apps[i].cli.cliVersion, ...measurements[i],
      median: (values[9] + values[10]) / 2, p95: values[18] }));
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
