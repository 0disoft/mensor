import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as compiler from "../packages/compiler/dist/src/index.js";
import { createPerformanceProject } from "./lib/performance-projects.mjs";

const [mode, file, countText] = process.argv.slice(2);
const count = Number(countText);
const encode = value => JSON.stringify(value, null, 2) + "\n";

async function fixture(size) {
  assert.ok(size === 4 || size === 300);
  const root = await mkdtemp(path.join(tmpdir(), "mensor-perf-order-"));
  const shape = { features: size === 4 ? 2 : 60, actions: size === 4 ? 2 : 5, modules: 2 };
  async function release(limit) {
    for (let i = 0; i < shape.features; i++) {
      const dir = path.join(root, "src/features/feature" + String(i).padStart(3, "0"));
      const contract = path.join(dir, "feature.mensor.jsonc");
      const data = JSON.parse(await readFile(contract, "utf8"));
      for (const action of data.actions) {
        action.form.documentPath = action.route.path;
        action.input.schema.properties.count.maximum = limit;
        await writeFile(path.join(dir, action.form.template),
          '<form id="' + action.form.id + '" method="post"><input type="hidden" name="title" value="x">' +
          '<input type="hidden" name="count" value="' + limit + '"><input name="done" type="checkbox" value="on"></form>');
      }
      await writeFile(contract, JSON.stringify(data));
    }
    const result = await compiler.compileDeploymentArtifacts({ root });
    assert.ok(result.ok, JSON.stringify(result.failure ?? result.report?.diagnostics));
    return { manifest: encode(result.manifest), index: encode(result.index) };
  }
  try {
    await createPerformanceProject(root, shape);
    const a = await release(2), b = await release(1);
    const inputs = { baseline: a.manifest, baselineIndex: a.index, current: b.manifest, currentIndex: b.index };
    const plan = compiler.planRollout(inputs);
    assert.ok(plan.ok);
    assert.equal(plan.value.status, "planned");
    assert.equal(plan.value.constraints.length, size);
    const base = JSON.parse(compiler.serializeRolloutOrder(plan.value));
    const orders = Array.from({ length: 50 }, (_, n) => {
      const pairs = plan.value.constraints.map(({ first, then }) => [[first], [then]]);
      pairs.push(...pairs.splice(0, n % size));
      const forward = pairs.flat(), rollback = [...forward].reverse();
      if (n % 2) {
        const steps = n % 4 === 1 ? forward : rollback;
        [steps[size], steps[size + 1]] = [steps[size + 1], steps[size]];
      }
      return JSON.stringify({ ...base, forward, rollback });
    });
    return { inputs, orders, size };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function compareCli(inputs, orders) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-cli-orders-"));
  try {
    const bin = fileURLToPath(new URL("../packages/cli/dist/src/migration-bin.js", import.meta.url));
    const flags = [bin, "rollout", root, "--baseline", "baseline", "--current", "current",
      "--baseline-index", "baselineIndex", "--current-index", "currentIndex", "--json"];
    for (const [name, text] of Object.entries(inputs)) await writeFile(path.join(root, name), text);
    const files = orders.map((_, i) => "order-" + i);
    for (const [i, text] of orders.entries()) await writeFile(path.join(root, files[i]), text);
    const run = (exit, args) => {
      const child = spawnSync(process.execPath, [...flags, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      assert.equal(child.status, exit, child.stderr);
      return JSON.parse(child.stdout);
    };
    const times = { single: [], batch: [] };
    const batchArgs = files.flatMap(name => ["--verify-orders", name]);
    for (let i = -4; i < 20; i++) {
      const start = performance.now();
      const rows = files.map((name, n) => run(n % 2, ["--verify-order", name]));
      const middle = performance.now();
      const batch = run(1, batchArgs);
      const end = performance.now();
      assert.equal(batch.candidates.length, files.length);
      for (const [n, row] of rows.entries()) {
        const candidate = batch.candidates[n];
        assert.equal(candidate.number, n + 1);
        assert.equal(candidate.status, row.status);
        assert.deepEqual(candidate.conflict, row.conflict);
        assert.equal(candidate.digest, "sha256:" + createHash("sha256").update(orders[n]).digest("hex"));
        for (const key of ["baseline","current","baselineIndex","currentIndex","findings","manualChecks"]) {
          assert.deepEqual(batch[key], row[key]);
        }
      }
      if (i >= 0) {
        times.single.push(middle - start);
        times.batch.push(end - middle);
      }
      if ((i+1) % 4 === 0) console.error("CLI warmup complete, timed pairs:", i+1);
    }
    for (const [mode, samples] of Object.entries(times)) {
      samples.sort((a,b) => a-b);
      console.log(JSON.stringify({ mode, orders: files.length, median: (samples[9]+samples[10])/2, p95: samples[18] }));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (mode === "generate") {
  await writeFile(file, JSON.stringify(await fixture(count)), { flag: "wx" });
} else if (mode === "cli") {
  const { inputs, orders, size } = JSON.parse(await readFile(file, "utf8"));
  assert.equal(size, 300);
  assert.equal(count, 10);
  await compareCli(inputs, orders.slice(0, count));
} else {
  assert.ok(["single", "prepared"].includes(mode) && [1, 10, 50].includes(count));
  const { inputs, orders, size } = JSON.parse(await readFile(file, "utf8"));
  const candidates = orders.slice(0, count);
  const times = [];
  let digest;
  for (let i = -4; i < 20; i++) {
    const start = performance.now();
    const prepared = mode === "prepared" ? compiler.prepareRolloutVerification(inputs) : undefined;
    const results = candidates.map(text => prepared
      ? prepared.value.verify(text) : compiler.verifyRolloutOrder(inputs, text));
    const ms = performance.now() - start;
    if (i >= 0) times.push(ms);
    for (const [n, result] of results.entries()) {
      assert.ok(result.ok);
      assert.equal(result.value.status, n % 2 ? "conflict" : "verified");
      if (n % 2) assert.equal(result.value.conflict.step, size + 1);
    }
    const hash = createHash("sha256").update(JSON.stringify(results)).digest("hex");
    digest ??= hash;
    assert.equal(hash, digest);
    if (count === 50 && size === 300 && (i+1) % 4 === 0) console.error("Timed batches", i+1, "of 20");
  }
  times.sort((a,b) => a-b);
  console.log(JSON.stringify({ mode, size, count, median: (times[9]+times[10])/2, p95: times[18],
    peakMiB: process.resourceUsage().maxRSS/1024, digest }));
}
