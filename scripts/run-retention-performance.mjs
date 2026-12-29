import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPerformanceProject } from "./lib/performance-projects.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const [mode, ...args] = process.argv.slice(2);
const cases = [5, 1].flatMap(history => [1000, 100, 1].flatMap(forms =>
  (forms === 1 ? ["shared"] : ["shared", "spread"]).map(layout => ({ history, forms, layout }))));

function summary(times) {
  times.sort((a,b) => a-b);
  return { medianMs: (times[9] + times[10]) / 2, p95Ms: times[18] };
}

async function fixture(root, {history, forms, layout}) {
  const { serializeRuntimeManifestV2 } = await import("../packages/contract/dist/src/index.js");
  await createPerformanceProject(root, { features: 1, actions: 1, modules: 1 });
  const file = path.join(root, "src/features/feature000/feature.mensor.jsonc");
  const { input } = JSON.parse(await readFile(file,"utf8")).actions[0];
  const width = layout === "shared" ? 1 : forms;
  const actions = Array.from({length:width}, (_, i) => {
    const key = ["tasks", "create" + i];
    const id = JSON.stringify(key);
    return { key, id, handlerId: id, method: "POST", path: "/create" + i, input };
  });
  const html = Array.from({length:forms}, (_, i) =>
    '<form id="f' + i + '" method="post" action="/create' + (i % width) + '">' +
    '<input name="title" type="' + (i % 3 === 2 ? "text" : "hidden") + '" value="x">' +
    '<input name="count" type="hidden" value="' + (i % 3 === 0 ? 2 : 1) + '">' +
    '<input name="done" type="checkbox" value="on"></form>').join("");
  const page = {id:'["page","/tasks"]', method:"GET", path:"/tasks", html};
  async function save(name, maximum, pages) {
    input.schema.properties.count.maximum = maximum;
    const text = serializeRuntimeManifestV2({
      manifestVersion:2, producer:{name:"mensor",version:"1.20.0"},
      analysisId:"sha256:" + hash(name), actions, pages,
    });
    await writeFile(path.join(root,name),text);
    return name;
  }
  const baseline = await save("baseline",2,[]);
  const current = await save("current",1,[]);
  const retained = [];
  for (let n = 0; n < history; n++) {
    retained.push({manifest:await save("old"+n,2,[page])});
  }
  return {root, baseline, current, retained};
}

async function measure(scenario) {
  const { checkRetentionFiles } = await import("../packages/compiler/dist/src/index.js");
  const { prepareServer, prepareRevision, comparePair } = await import("../packages/compiler/dist/src/compatibility.js");
  const root = await mkdtemp(path.join(tmpdir(),"mensor-retention-perf-"));
  try {
    const options = await fixture(root,scenario);
    const total = [];
    let digest;
    for (let i = -4; i < 20; i++) {
      const start = performance.now();
      const result = await checkRetentionFiles(options);
      const elapsed = performance.now() - start;
      if (i >= 0) total.push(elapsed);
      assert.ok(result.ok,JSON.stringify(result.failure));
      const actual = hash(JSON.stringify(result.report));
      digest ??= actual;
      assert.equal(actual,digest);
      assert.equal(result.report.retained.length,scenario.history);
      for (const entry of result.report.retained) {
        for (const side of ["baseline","current"]) {
          const rows = entry[side].comparison.forms;
          assert.equal(rows.length,scenario.forms);
          for (const [index,row] of rows.entries()) {
            assert.equal(row.status,index % 3 === 2 ? "unknown" :
              side === "current" && index % 3 === 0 ? "incompatible" : "compatible");
          }
        }
      }
    }
    const peakMiB = process.resourceUsage().maxRSS / 1024;
    const load = async file => JSON.parse(await readFile(path.join(root,file),"utf8"));
    const manifests = await Promise.all([options.baseline,options.current].map(load));
    const revisions = [];
    for (const {manifest} of options.retained) revisions.push(prepareRevision(await load(manifest),manifest,undefined,true));
    const moves = new Map();
    function compare() {
      const targets = manifests.map((manifest,i) => prepareServer(manifest,String(i)));
      for (const pages of revisions) {
        for (const target of targets) comparePair(pages,target,moves,"baseline","current",[]);
      }
    }
    const kernel = [];
    for (let i = -4; i < 20; i++) {
      const start = performance.now();
      compare();
      if (i >= 0) kernel.push(performance.now()-start);
    }
    // Probe outside both timing loops. Each binding preparation reads schema.required once.
    let preparations = 0;
    for (const manifest of manifests) for (const {input:{schema}} of manifest.actions) {
      const required = schema.required;
      Object.defineProperty(schema,"required",{get(){ preparations++; return required; }});
    }
    compare();
    assert.ok(preparations > 0);
    return {...scenario, total:summary(total), comparison:summary(kernel), preparations, peakMiB, digest};
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}

async function compareMeasurements(beforeFile, afterFile) {
  const before = JSON.parse(await readFile(beforeFile,"utf8"));
  const after = JSON.parse(await readFile(afterFile,"utf8"));
  assert.ok(before.node && before.platform);
  assert.equal(before.node,after.node);
  assert.equal(before.platform,after.platform);
  assert.equal(before.results.length,cases.length);
  assert.equal(after.results.length,cases.length);
  const change = (a,b) => 100 * (b - a) / a;
  const rows = cases.map((scenario,index) => {
    const a = before.results[index], b = after.results[index];
    for (const row of [a,b]) {
      for (const [key,value] of Object.entries(scenario)) assert.equal(row[key],value);
      assert.match(row.digest,/^[a-f0-9]{64}$/u);
      for (const metric of [row.total.medianMs,row.total.p95Ms,row.peakMiB]) {
        assert.ok(Number.isFinite(metric) && metric > 0);
      }
    }
    assert.equal(a.digest,b.digest,"Report or note sequence differs in case " + index);
    return { ...scenario, medianPct:change(a.total.medianMs,b.total.medianMs),
      p95Pct:change(a.total.p95Ms,b.total.p95Ms), peakPct:change(a.peakMiB,b.peakMiB) };
  });
  const primary = rows.find(row => row.history === 5 && row.forms === 1000 && row.layout === "shared");
  const small = Math.max(...rows.filter(row => row.forms === 1).map(row => row.p95Pct));
  const peak = Math.max(...rows.map(row => row.peakPct));
  const passed = primary.medianPct <= -15 && small <= 5 && peak <= 10;
  console.log(JSON.stringify({ primaryMedianChangePct:primary.medianPct, worstSmallP95ChangePct:small,
    worstPeakChangePct:peak, matched:rows.length, passed }));
  if (!passed) process.exitCode = 1;
}

if (mode === "compare") {
  await compareMeasurements(args[0],args[1]);
} else if (mode === "case") {
  const scenario = cases[Number(args[0])];
  assert.ok(scenario);
  console.log(JSON.stringify(await measure(scenario)));
} else if (mode === "matrix") {
  const results = [];
  for (const index of cases.keys()) {
    const child = spawnSync(process.execPath,[fileURLToPath(import.meta.url),"case",String(index)],{encoding:"utf8"});
    assert.equal(child.status,0,child.stderr);
    const row = JSON.parse(child.stdout);
    results.push(row);
    console.log(row.history,row.forms,row.layout,row.total.medianMs.toFixed(2),row.preparations);
  }
  await writeFile(args[0],JSON.stringify({node:process.version,platform:process.platform,results},null,2)+"\n",{flag:"wx"});
} else {
  throw new Error("Use matrix <new-results.json>, case <zero-based index> or compare <before.json> <after.json>.");
}
