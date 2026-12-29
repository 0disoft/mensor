import { fixture } from "./test/fixture.mjs";
import { checkProject,snapshotProject,indexProjectImpact,readArtifact } from "@0disoft/mensor-compiler";
import { doctor } from "@0disoft/typehtml/v4";
import { inspectProject, createInspector,verifyLink } from "./dist/index.js";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const mode=process.argv[2];
const modes=["sequential","full","warm"];
if (!mode) {
  const results=modes.map(name=>JSON.parse(execFileSync(process.execPath,[fileURLToPath(import.meta.url),name],{encoding:"utf8"})));
  assert.equal(new Set(results.map(row=>row.hash)).size,1,"analysis outputs differ");
  const [sequential,full,warm]=results;
  console.log(JSON.stringify({results,fullSaving:1-full.p50/sequential.p50,warmSaving:1-warm.p50/full.p50,
    peakGrowth:Math.max(full.peakKiB,warm.peakKiB)/sequential.peakKiB-1}));
  process.exit(0);
}
assert.ok(modes.includes(mode));
const cleanup=[];
try {
  const req=await fixture({after:fn=>cleanup.push(fn)});
  if (process.env.MENSOR_BENCH_DOCUMENT==="large") {
    req.html=Array.from({length:1024},(_,i)=>'<p id="note-'+i+'">Task details for item '+i+'</p>').join("")+req.html;
    await req.write(req.file,req.html);
  }
  const {root,graph,file,html}=req;
  const warm=createInspector("local");
  const times=[];
  let hash;
  for(let i=0;i<23;i++) {
    const t=performance.now();
    let data;
    if(mode==="sequential") {
      verifyLink(req.artifact,graph,req.build,req.mapping);
      const report=await checkProject({root});
      const snapshot=await snapshotProject({root});
      const impact=await indexProjectImpact({root});
      data=[report,snapshot,impact,await doctor(graph,await readArtifact(root,file))];
    } else {
      const value=mode==="warm"?await warm(req):await inspectProject(req);
      assert.equal(value.status,"checked");
      data=[value.mensor,value.snapshot,value.impact,value.typehtml[0].report];
    }
    const elapsed=performance.now()-t;
    const next=createHash("sha256").update(JSON.stringify(data)).digest("hex");
    if(hash) assert.equal(hash,next);
    hash=next;
    if(i>=3) times.push(elapsed);
  }
  times.sort((a,b)=>a-b);
  console.log(JSON.stringify({mode,node:process.version,cpu:cpus()[0].model,bytes:Buffer.byteLength(html),
    runs:times.length,p50:(times[9]+times[10])/2,p95:times[18],peakKiB:process.resourceUsage().maxRSS,hash}));
} finally {for(const fn of cleanup) await fn();}
