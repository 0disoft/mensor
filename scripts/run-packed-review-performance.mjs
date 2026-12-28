import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installed } from "./lib/installed-consumer.mjs";

const directory=process.argv[2];
if (!directory) throw new Error("Pass the trusted offline Mensor 2.2.0 installation directory.");
assert.equal((await installed(directory)).cli.cliVersion,"2.2.0");
const shapes=["spread-1000","spread-100","shared-1000","shared-100","shared-1","spread-1"];
const root=await mkdtemp(path.join(tmpdir(),"mensor-review-perf-"));
function run(script,...args) {
  const result=spawnSync(process.execPath,[fileURLToPath(new URL(script,import.meta.url)),root,...args],{stdio:"inherit"});
  if (result.error) throw result.error;
  return result.status;
}
try {
  for (const shape of shapes) assert.equal(run("./review-fixture.mjs",directory,shape),0);
  for (const shape of shapes) assert.equal(run("./measure-packed-review.mjs","v22",shape,directory),0);
  const {packReview}=await import("../packages/compiler/dist/src/public.js");
  for (const shape of shapes) for (const n of [1,5]) for(let repeats=0;repeats<=n;repeats++){
    const file=n+"-"+repeats+".json";
    await packReview(path.join(root,shape),file,file+".pack");
  }
  for (const shape of shapes) assert.equal(run("./measure-packed-review.mjs","pack",shape,directory),0);
  const code=run("./report-packed-review.mjs");
  console.log(await readFile(path.join(root,"matrix.md"),"utf8"));
  assert.equal(code,0,"Hold release until all performance gates pass.");
} finally {
  await rm(root,{recursive:true,force:true});
}
