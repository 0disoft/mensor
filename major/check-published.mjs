import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,copyFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {approvedInstall} from "./versions.mjs";

const read=file=>readFileSync(new URL(file,import.meta.url),"utf8");
const plan=JSON.parse(read("release.json"));
const names=approvedInstall(plan,read("../README.md"));
const registry="https://registry.npmjs.org/";
const cwd=mkdtempSync(join(tmpdir(),"mensor-public-"));
try{
  execFileSync(process.execPath,[process.env.npm_execpath,"install","--prefix",cwd,
    "--registry",registry,"--cache",join(cwd,"cache"),"--ignore-scripts","--no-audit","--no-fund",
    "--package-lock=true","--save=true",...names],{cwd,stdio:"inherit"});
  const {packages}=JSON.parse(readFileSync(join(cwd,"package-lock.json"),"utf8"));
  for(const {name,version,integrity} of plan){
    const item=packages["node_modules/"+name];
    assert.equal(item.version,version,name);
    assert.equal(item.integrity,integrity,name);
    assert.equal(new URL(item.resolved).origin,new URL(registry).origin,name);
    console.log("Verified",name,version);
  }
  copyFileSync(new URL("order.json",import.meta.url),join(cwd,"order.json"));
  const cli=(...args)=>execFileSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js",...args],{cwd,encoding:"utf8"});
  assert.equal(cli("--version").trim(),plan[1].version);
  assert.equal(JSON.parse(cli("check","order.json")).status,"passed");
  if(plan[1].version==="3.19.0"){
    writeFileSync(join(cwd,"next.json"),JSON.stringify({...JSON.parse(read("order.json")),generation:2}));
    const {releaseId,marker}=JSON.parse(cli("release","next.json","order.json"));
    assert.deepEqual({releaseId,marker},JSON.parse(read("release-3.19.fixture.json")));
    console.log("Published 3.19.0 release fixture reproduced.");
  }
  console.log("Public installation and order check passed.");
}finally{
  rmSync(cwd,{recursive:true,force:true});
}
