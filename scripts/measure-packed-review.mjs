import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { installed } from "./lib/installed-consumer.mjs";
const [base, mode, shape, installation, length, rate] = process.argv.slice(2);
const root = path.join(base,shape);
if(!length) {
  await Promise.all([1,5].flatMap(n=>[0,50,90].map(p=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[fileURLToPath(import.meta.url),base,mode,shape,installation,String(n),String(p)],{stdio:"inherit"});
    child.on("exit",code=>code===0?resolve():reject(new Error("Worker exit "+code)));
  }))));
} else {
  const n=Number(length), ratio=Number(rate)/100;
  const old = mode==="v22";
  const versions = { v22: "2.2.0", v24: "2.4.0", v211: "2.11.0", v212: "2.12.0" };
  assert.ok(mode === "pack" || Object.hasOwn(versions, mode));
  const app = mode === "pack" ? null : await installed(installation);
  if (app) assert.equal(app.cli.cliVersion, versions[mode]);
  const api = app?.compiler ?? await import("../packages/compiler/dist/src/public.js");
  const sizes = new Map();
  const hashes = {}, timings=[];
  let total=0;
  for(let i=-4;i<20;i++){
    const step=i<0?i+4:i;
    const repeats=Math.round((step+1)*n*ratio)-Math.round(step*n*ratio);
    const file=n+"-"+repeats+".json";
    const start=performance.now();
    const prepared=old?await api.prepareReview(root,file):await api.preparePackedReview(root,file+".pack");
    const result=prepared.verify(JSON.stringify(prepared.summary.template));
    const elapsed=performance.now()-start;
    const body=JSON.stringify([prepared.summary,prepared.retention,result]);
    const hash=createHash("sha256").update(body).digest("hex");
    assert.equal(result.retention.retained.length,n);
    hashes[file]??=hash;
    assert.equal(hashes[file],hash);
    if(!sizes.has(file)){
      let bytes=0;
      if(old){
        const text=await readFile(path.join(root,file),"utf8");
        bytes=Buffer.byteLength(text);
        const input=JSON.parse(text);
        for(const {directory} of [input.baseline,input.current,...input.history.active]){
          for(const name of await readdir(path.join(root,directory))) bytes+=(await stat(path.join(root,directory,name))).size;
        }
      }else bytes=(await stat(path.join(root,file+".pack"))).size;
      sizes.set(file,bytes);
    }
    if(i>=0){timings.push(elapsed);total+=sizes.get(file);}
    if(i===-4) console.log(shape,mode,length,rate,Math.round(elapsed),"ms first");
  }
  const sorted=[...timings].sort((a,b)=>a-b);
  const stats={shape,mode,n,rate:Number(rate),median:(sorted[9]+sorted[10])/2,p95:sorted[18],
    rss:process.resourceUsage().maxRSS,bytes:total/20,hashes,timings};
  await writeFile(path.join(base,[mode,shape,length,rate].join("_")+".json"),JSON.stringify(stats));
  console.log(shape,mode,length,rate,Math.round(stats.median),"ms median");
}
