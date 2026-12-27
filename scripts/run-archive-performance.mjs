import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
import { compileProject, snapshotProject, compareDeployments } from "../packages/compiler/dist/src/index.js";
import { prepareRevision, comparePrepared } from "../packages/compiler/dist/src/compatibility.js";
import { compareEvidence, parseRuntimeManifestV2, serializeRuntimeManifestV2 } from "../packages/contract/dist/src/index.js";
import { createPerformanceProject, scenarios } from "./lib/performance-projects.mjs";
import { historyDigest, packHistory, recoverHistory } from "./lib/evidence-archive.mjs";

const work = await mkdtemp(path.join(tmpdir(),"mensor-archive-"));
const results = [];
const pretty = value => JSON.stringify(value,null,2) + "\n";
function sizes(text) {
  return {
    raw: Buffer.byteLength(text),
    gzip: gzipSync(text,{level:9}).length,
    brotliMax: brotliCompressSync(text,{params:{[constants.BROTLI_PARAM_QUALITY]: 11}}).length,
    brotli: brotliCompressSync(text,{params:{[constants.BROTLI_PARAM_QUALITY]: 6}}).length,
  };
}
const best = size => Math.min(size.gzip,size.brotli,size.brotliMax);
const median = times => [...times].sort((a,b) => a-b)[Math.floor(times.length/2)];

async function generate(shape) {
  const root = path.join(work,shape.name);
  await createPerformanceProject(root,shape);
  const paths = [];
  const config = await readFile(path.join(root,"mensor.project.jsonc"),"utf8");
  const contracts = [];
  for (const relative of JSON.parse(config).featureContracts) {
    const file = path.join(root,relative);
    const feature = JSON.parse(await readFile(file,"utf8"));
    for (const action of feature.actions) {
      action.form.documentPath = action.route.path;
      const view = path.join(path.dirname(file), action.form.template);
      const html = '<!doctype html><form id="' + action.form.id + '" method="post">' +
        '<input type="hidden" name="title" value="sample"><input type="hidden" name="count" value="1">' +
        '<input type="checkbox" name="done" value="on"></form>\n';
      await writeFile(view,html);
      paths.push({view,html});
    }
    contracts.push(feature);
    await writeFile(file,pretty(feature));
  }
  const rules = historyDigest(JSON.stringify([config,contracts]));
  const records = [];
  for (let i=0;i<20;i++) {
    const {view,html} = paths[i];
    const value = i % 5 === 4 ? "" : "revision-" + i;
    await writeFile(view,html.replace('value="sample"', 'value="' + value + '"'));
    const result = await compileProject({root});
    assert.ok(result.ok, JSON.stringify(result.failure ?? result.report?.diagnostics));
    const current = await snapshotProject({root});
    assert.ok(current.ok);
    assert.deepEqual(current.snapshot.report, result.report);
    records.push({rules,snapshot:pretty(current.snapshot),manifest:serializeRuntimeManifestV2(result.manifest)});
  }
  return records;
}

async function measure(shape) {
  const records = await generate(shape);
  const full = sizes(records.map(r => r.snapshot + r.manifest).join(""));
  const start = performance.now();
  const archive = packHistory(records);
  const packMs = performance.now()-start;
  const checksum = historyDigest(archive);
  const packed = sizes(archive);
  for (const field of Object.keys(packed)) packed[field] += Buffer.byteLength(checksum);
  const opened = performance.now();
  const history = await recoverHistory(archive,checksum);
  const openMs = performance.now()-opened;
  const restored = records.map((r,i) => {
    const result = history.restore(i);
    assert.equal(result.report,pretty(JSON.parse(r.snapshot).report));
    assert.equal(result.snapshot,r.snapshot);
    assert.equal(result.manifest,r.manifest);
    return result;
  });
  // Control for the benefit of reusing parsed originals without any archive.
  const originals = new Map();
  function prepared(i) {
    if (!originals.has(i)) {
      const text = records[i].manifest;
      const parsed = parseRuntimeManifestV2(text);
      assert.ok(parsed.ok);
      originals.set(i,prepareRevision(parsed.value,historyDigest(text)));
    }
    return originals.get(i);
  }
  const samples = [];
  for (let j=1;j<records.length;j++) {
    const i = j-1;
    const baseline = compareEvidence(records[i].snapshot,records[j].snapshot);
    assert.ok(baseline.ok);
    assert.deepEqual(compareEvidence(restored[i].snapshot,restored[j].snapshot),baseline);
    const sample = {i,j};
    const measurePair = mode => {
      const t = performance.now();
      const result = mode === "full" ? compareDeployments(records[i].manifest,records[j].manifest)
        : mode === "prepared" ? structuredClone(comparePrepared(prepared(i),prepared(j)))
        : history.compare(i,j);
      sample[mode] = performance.now()-t;
      assert.ok(result.ok);
      return JSON.stringify(result);
    };
    const order = [["full","packed","prepared"],["packed","prepared","full"],["prepared","full","packed"]][j%3];
    const outputs = order.map(measurePair);
    assert.equal(outputs[0],outputs[1]);
    assert.equal(outputs[1],outputs[2]);
    samples.push(sample);
  }
  const fullMs = median(samples.map(s=>s.full));
  const preparedMs = median(samples.map(s=>s.prepared));
  const packedMs = median(samples.map(s=>s.packed));
  const rawSaving = 1-packed.raw/full.raw;
  const extraSaving = 1-best(packed)/best(full);
  const speedup = 1-packedMs/fullMs;
  const batchSaving = 1-(openMs+samples.reduce((n,s)=>n+s.packed,0))/samples.reduce((n,s)=>n+s.full,0);
  const summary = {shape:shape.name, full, packed, packMs, openMs, fullMs, preparedMs, packedMs,
    rawSaving, extraSaving, speedup, batchSaving, mismatches:0,
    eligible:rawSaving>=0.4 && speedup>=0.2 && extraSaving>=0.1};
  console.log(JSON.stringify(summary));
  return {summary,samples};
}

try {
  for (const shape of scenarios) results.push(await measure(shape));
  const eligible = results.every(r=>r.summary.eligible);
  await mkdir("dist/performance",{recursive:true});
  await writeFile("dist/performance/archive.json",pretty({node:process.version, platform:process.platform,
    snapshots:20, comparisons:19, eligible, results}));
  console.log(eligible ? "Eligible for review" : "Hold release. Keep full artifacts.");
} finally {
  await rm(work,{recursive:true,force:true});
}
