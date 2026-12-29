import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

const [base, reference = "v22", target = "pack"] = process.argv.slice(2);
assert.ok(["v22","v24","v211"].includes(reference));
assert.ok(["pack","v212"].includes(target));
const adoption = reference !== "v22";
const rows=[];
for(const layout of ["shared","spread"]) for(const count of [1,100,1000]) {
  const shape=layout+"-"+count;
  for(const n of [1,5]) for(const rate of [0,50,90]) {
    const file = mode=>path.join(base,[mode,shape,n,rate].join("_")+".json");
    const [baseline,candidate]=await Promise.all([reference,target].map(async mode=>JSON.parse(await readFile(file(mode),"utf8"))));
    for(const stats of [baseline,candidate]) {
      assert.equal(stats.timings.length,20);
      assert.equal(stats.n,n);
      assert.equal(stats.shape,shape);
      assert.equal(stats.rate,rate);
    }
    assert.equal(baseline.mode,reference);
    assert.equal(candidate.mode,target);
    assert.deepEqual(candidate.hashes,baseline.hashes);
    if (adoption) assert.equal(candidate.bytes,baseline.bytes);
    const delta=key=>(candidate[key]/baseline[key]-1)*100;
    const primary=count===1000 && n===5 && rate===90;
    const gates=[];
    if(!adoption && primary && delta("median") > -20) gates.push("median");
    if(!adoption && primary && delta("bytes") > -30) gates.push("bytes");
    if(rate===0 && delta("p95") > 5) gates.push("p95");
    if(!adoption && delta("rss") > 10) gates.push("rss");
    if(adoption && primary && layout === "spread" && delta("rss") > -15) gates.push("rss");
    const cell=(k,scale=1)=>[baseline,candidate].map(s=>(s[k]/scale).toFixed(2)).join(" → ")+" ("+delta(k).toFixed(2)+"%)";
    rows.push({shape,n,rate,median:cell("median"),p95:cell("p95"),KiB:cell("bytes",1024),MiB:cell("rss",1024),gates:gates.join(", ")||"pass"});
  }
}
const failures=rows.filter(r=>r.gates!=="pass");
console.log(JSON.stringify(rows.filter(r=>r.n===5 && r.rate===90 && r.shape.endsWith("1000"))));
console.log(JSON.stringify(failures));
const table=["| Layout and forms | History | Reuse % | Median ms | p95 ms | Transfer KiB | Peak MiB | Gate |",
  "|---|---:|---:|---:|---:|---:|---:|---|",...rows.map(row=>"| "+Object.values(row).join(" | ")+" |")];
await writeFile(path.join(base,target === "pack" ? "matrix.md" : reference + "-vs-" + target + ".md"),table.join("\n")+"\n");
if(failures.length) process.exitCode=1;
