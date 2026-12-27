import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";
import { createPerformanceProject, scenarios } from "./lib/performance-projects.mjs";
import { checkProject, createIncrementalChecker } from "../packages/compiler/dist/src/index.js";

const trials = Number(process.argv[2] ?? 30);
assert.ok(Number.isInteger(trials) && trials > 0);
const work = await mkdtemp(path.join(tmpdir(), "mensor-incremental-"));
const results = [];
const median = values => {
  const sorted = [...values].sort((a,b) => a-b);
  return (sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)]) / 2;
};

try {
  for (const shape of scenarios) {
    const root = path.join(work,shape.name);
    const metadata = await createPerformanceProject(root,shape);
    const template = path.join(root,metadata.firstTemplate);
    const source = await readFile(template,"utf8");
    const options = {root};
    const checker = createIncrementalChecker();
    const disk = {cacheDirectory:path.join(work,"cache-"+shape.name)};
    const baseline = await checkProject(options);
    assert.equal(baseline.report.status,"passed");
    assert.deepEqual((await checker.check(options)).result,baseline);
    assert.deepEqual((await createIncrementalChecker(disk).check(options)).result,baseline);
    const samples = [];
    for (let i=0; i<trials; i++) {
      await writeFile(template, source.replace("<!doctype html>", "<!doctype html>\n<!-- edit " + i + " -->"));
      const sample = {};
      const order = ["full","cold","warm","diskCold","diskWarm"];
      if (i % 2) order.reverse();
      const outputs = {};
      for (const mode of order) {
        const start = performance.now();
        if (mode === "full") {
          outputs.full = await checkProject(options);
        } else {
          const instance = mode === "cold" ? createIncrementalChecker()
            : mode === "diskCold" ? createIncrementalChecker({cacheDirectory:disk.cacheDirectory+"-"+i})
            : mode === "diskWarm" ? createIncrementalChecker(disk) : checker;
          const run = await instance.check(options);
          if (mode.startsWith("disk")) assert.equal(run.stats.storage,"disk");
          if (mode === "diskWarm") sample.diskStats = run.stats;
          outputs[mode] = run.result;
          if (mode === "warm") sample.stats = run.stats;
        }
        sample[mode] = performance.now() - start;
      }
      assert.equal(outputs.full.report.status,"passed");
      assert.equal(JSON.stringify(outputs.cold),JSON.stringify(outputs.full));
      assert.equal(JSON.stringify(outputs.warm),JSON.stringify(outputs.full));
      assert.equal(JSON.stringify(outputs.diskCold),JSON.stringify(outputs.full));
      assert.equal(JSON.stringify(outputs.diskWarm),JSON.stringify(outputs.full));
      assert.equal(sample.diskStats.reusedActions,metadata.templateCount-1);
      assert.equal(sample.stats.reusedActions,metadata.templateCount-1);
      samples.push(sample);
    }
    const full = median(samples.map(s=>s.full));
    const cold = median(samples.map(s=>s.cold));
    const warm = median(samples.map(s=>s.warm));
    const diskCold = median(samples.map(s=>s.diskCold));
    const diskWarm = median(samples.map(s=>s.diskWarm));
    const summary = {full,cold,warm,diskCold,diskWarm,diskSpeedup:1-diskWarm/full,diskColdRegression:diskCold/full-1,speedup:1-warm/full,coldRegression:cold/full-1,mismatches:0};
    results.push({name:shape.name,summary,samples});
    console.log(shape.name,JSON.stringify(summary));
  }
  const report = {
    node:process.version, platform:process.platform, cpu:cpus()[0]?.model,
    base:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),
    dirty:execFileSync("git",["status","--porcelain"],{encoding:"utf8"}).length>0,
    trials, method:"same process, alternating full/cold/warm/diskCold/diskWarm and reverse, one unmeasured warmup, memory and private disk cache, milliseconds",
    results,
  };
  await mkdir("dist/performance",{recursive:true});
  await writeFile("dist/performance/incremental-" + trials + ".json",JSON.stringify(report,null,2)+"\n");
  if (trials>=30 && results.some(r => r.summary.speedup<0.30 || r.summary.coldRegression>0.10 || r.summary.diskSpeedup<0.30 || r.summary.diskColdRegression>0.10)) process.exitCode=1;
} finally {
  await rm(work,{recursive:true,force:true});
}
