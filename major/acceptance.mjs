import {execFileSync} from "node:child_process";
import {packageInputs,typehtml,verifyVersions} from "./versions.mjs";
import {copyFileSync,readFileSync,mkdtempSync,readdirSync,rmSync} from "node:fs";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";

process.chdir(fileURLToPath(new URL(".",import.meta.url)));
const cwd=mkdtempSync(join(tmpdir(),"mensor-3-"));
const run=(exe,args)=>execFileSync(exe,args,{cwd,stdio:"inherit"});
try{
  const inputs=packageInputs();
  run(process.execPath,["--test",resolve("versions.test.mjs")]);
  const packages=readdirSync("dist/archives").filter(f=>f.endsWith(".tgz")).map(f=>resolve("dist/archives",f));
  if(packages.length!==inputs.length) throw Error("Expected four candidate packages.");
  run(process.execPath,[process.env.npm_execpath,"install","--prefix",cwd,"--ignore-scripts","--no-audit","--no-fund",
    resolve("../packages/typehtml/artifacts/0disoft-typehtml-"+typehtml+".tgz"),...packages]);
  for(const {dir,pkg} of inputs){
    verifyVersions(dir,JSON.parse(readFileSync(join(cwd,"node_modules",pkg.name,"package.json"),"utf8")));
  }
  if(process.argv.includes("--history")){
    copyFileSync("history-benchmark.mjs",join(cwd,"history-benchmark.mjs"));
    copyFileSync("order.json",join(cwd,"order.json"));
    run(process.execPath,["history-benchmark.mjs"]);
  }else if(process.argv.includes("--benchmark")){
    copyFileSync("benchmark.mjs",join(cwd,"benchmark.mjs"));
    copyFileSync("order.json",join(cwd,"order.json"));
    run(process.execPath,["benchmark.mjs"]);
  }else{
    for(const f of ["release-3.9.fixture.json","order.json","verify.mjs","consumer.mts","crash.mjs"]) copyFileSync(f,join(cwd,f));
    run(process.execPath,[resolve("../node_modules/@typescript/typescript6/bin/tsc6"),"--strict","--exactOptionalPropertyTypes",
      "--module","nodenext","--target","es2022","--typeRoots",resolve("../node_modules/@types"),"--types","node","--noEmit","consumer.mts"]);
    run(process.execPath,["--test","verify.mjs"]);
    if(process.env.MENSOR_PLAYWRIGHT){
      copyFileSync("browser.mjs",join(cwd,"browser.mjs"));
      run(process.execPath,["browser.mjs"]);
    }
    run("bun",["test","./verify.mjs"]);
  }
}finally{rmSync(cwd,{recursive:true,force:true});}
