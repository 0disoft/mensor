import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("retention gate checks total time, small cases, peak RSS and report equality independently", async t => {
  const dir = await mkdtemp(path.join(tmpdir(),"mensor-retention-gate-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = fileURLToPath(new URL("../run-retention-performance.mjs",import.meta.url));
  const before = path.join(dir,"before.json");
  const after = path.join(dir,"after.json");
  const results = [];
  for (const history of [5,1]) for (const forms of [1000,100,1]) {
    for (const layout of forms === 1 ? ["shared"] : ["shared","spread"]) {
      results.push({history,forms,layout,total:{medianMs:100,p95Ms:100},peakMiB:100,digest:"a".repeat(64)});
    }
  }
  const save = file => writeFile(file,JSON.stringify({platform:process.platform,node:process.version,results}));
  const compare = async () => {
    await save(after);
    return spawnSync(process.execPath,[script,"compare",before,after],{encoding:"utf8"});
  };
  await save(before);
  results[0].total.medianMs = 85;
  results[4].total.p95Ms = 105;
  results[1].peakMiB = 110;
  const pass = await compare();
  assert.equal(pass.status,0,pass.stderr);
  assert.equal(JSON.parse(pass.stdout).matched,10);
  for (const [record,key] of [[results[0].total,"medianMs"],[results[4].total,"p95Ms"],[results[1],"peakMiB"]]) {
    record[key]++;
    const failed = await compare();
    assert.equal(failed.status,1);
    assert.equal(JSON.parse(failed.stdout).passed,false);
    record[key]--;
  }
  results[9].digest = "b".repeat(64);
  const mismatch = await compare();
  assert.equal(mismatch.status,1);
  assert.match(mismatch.stderr,/Report or note sequence differs/);
});
