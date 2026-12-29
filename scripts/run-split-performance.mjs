import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { checkProject, checkProjectSplit } from "../packages/compiler/dist/src/index.js";
import { scenarios, createPerformanceProject } from "./lib/performance-projects.mjs";

const root = await mkdtemp(path.join(tmpdir(), "mensor-split-"));
const results = [];
const orders = [[1,2,4], [4,2,1], [2,4,1], [1,4,2], [4,1,2], [2,1,4]];
const trials = 30;
try {
  for (const shape of scenarios) {
    const options = { root: path.join(root, shape.name) };
    await createPerformanceProject(options.root, shape);
    const samples = [];
    for (let i = -1; i < trials; i++) {
      const sample = {};
      const outputs = {};
      for (const width of orders[Math.max(0, i) % orders.length]) {
        const start = performance.now();
        const run = width === 1 ? { result: await checkProject(options) }
          : await checkProjectSplit(options, width);
        sample[width] = performance.now() - start;
        if (width !== 1) assert.equal(run.merged, true);
        assert.equal(run.result.report.status, "passed");
        outputs[width] = JSON.stringify(run.result);
      }
      assert.equal(outputs[2], outputs[1]);
      assert.equal(outputs[4], outputs[1]);
      if (i >= 0) samples.push(sample);
    }
    const median = width => {
      const times = samples.map(s => s[width]).sort((a,b) => a-b);
      return (times[14] + times[15]) / 2;
    };
    const summary = { shape: shape.name, single: median(1), two: median(2), four: median(4) };
    results.push({ summary, samples });
    console.log(summary);
  }
  await mkdir("dist/performance", { recursive: true });
  await writeFile("dist/performance/split.json", JSON.stringify({
    node: process.version, platform: process.platform, trials, orders, results,
  }, null, 2) + "\n");
  if (results.some(({ summary: s }) => s.two >= s.single || s.four >= s.single)) {
    console.error("Keep the single check. At least one shape has no wall-clock benefit.");
    process.exitCode = 1;
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
