import { fixture } from "./test/fixture.mjs";
import { checkProject,snapshotProject,indexProjectImpact,readArtifact } from "@0disoft/mensor-compiler";
import { doctor } from "@0disoft/typehtml/v4";
import { inspectProject, createInspector,verifyLink } from "./dist/index.js";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import assert from "node:assert/strict";
const mode=process.argv[2];
const cleanup=[];
try {
  const req=await fixture({after:fn=>cleanup.push(fn)});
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
