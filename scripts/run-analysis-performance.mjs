import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { createPerformanceProject } from "./lib/performance-projects.mjs";

const dirs = process.argv.slice(2);
if (dirs.length !== 2) throw new Error("Supply trusted 2.7 and 2.8 installation directories.");
const [prior, current] = await Promise.all(dirs.map(installed));
assert.equal(prior.cli.cliVersion, "2.7.0");
assert.equal(current.cli.cliVersion, "2.8.0");
const root = await mkdtemp(path.join(tmpdir(), "mensor-analysis-"));
async function separate(api) {
  const report = await api.checkProject({ root });
  const snapshot = await api.snapshotProject({ root });
  const impact = await api.indexProjectImpact({ root });
  return { report, snapshot, impact };
}
const jobs = {
  prior: () => separate(prior.compiler),
  separate: () => separate(current.compiler),
  combined: () => current.compiler.analyzeProject({ root }),
};
const names = Object.keys(jobs);
const samples = new Map(names.map(name => [name, []]));
const digests = new Map();
try {
  await createPerformanceProject(root, { features: 10, actions: 100, modules: 1 });
  for (let f = 0; f < 10; f++) {
    const file = path.join(root, "src/features/feature00" + f, "feature.mensor.jsonc");
    const data = JSON.parse(await readFile(file, "utf8"));
    data.version = 2;
    for (const [i, action] of data.actions.entries()) {
      action.persistentId = "act_perf" + String(1000 + 100 * f + i);
      action.form.documentPath = "/page/" + f + "/" + i;
    }
    await writeFile(file, JSON.stringify(data));
  }
  for (let round = 0; round < 24; round++) {
    for (let j = 0; j < names.length; j++) {
      const name = names[(round + j) % names.length];
      const start = performance.now();
      const value = await jobs[name]();
      const ms = performance.now() - start;
      assert.equal(value.report.status, "passed");
      assert.equal(value.report.actions.length, 1000);
      const hash = createHash("sha256").update(JSON.stringify(value)).digest("hex");
      const key = name === "prior" ? "2.7" : "2.8";
      if (!digests.has(key)) digests.set(key, hash);
      assert.equal(hash, digests.get(key));
      if (round >= 4) samples.get(name).push(ms);
    }
    console.log("Completed round", round + 1);
  }
  const results = {};
  for (const [name, times] of samples) {
    times.sort((a,b) => a - b);
    results[name] = { median: (times[9] + times[10]) / 2, p95: times[18] };
  }
  console.log(JSON.stringify({ node: process.version, results, digests: Object.fromEntries(digests) }));
  assert.ok(results.combined.median <= results.separate.median * 0.75, "Median improvement below 25%");
} finally {
  await rm(root, { recursive: true, force: true });
}
