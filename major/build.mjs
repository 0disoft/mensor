import {copyFileSync,writeFileSync,mkdirSync,rmSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
import {packageInputs,version} from "./versions.mjs";
process.chdir(fileURLToPath(new URL(".",import.meta.url)));
const inputs=packageInputs();
const packs=resolve("dist/archives");
rmSync(new URL("./dist/",import.meta.url),{recursive:true,force:true});
execFileSync(process.execPath,["../node_modules/@typescript/typescript6/bin/tsc6","-p","tsconfig.json"],{stdio:"inherit"});
const {releaseInfo}=await import("./dist/contract/version.js");
mkdirSync(packs,{recursive:true});
for(const {dir:name,pkg} of inputs){
  const dir="dist/"+name;
  pkg.version=version;
  pkg.mensor=releaseInfo;
  pkg.files=["*.js","*.d.ts","LICENSE","schemas"];
  writeFileSync(dir+"/package.json",JSON.stringify(pkg,null,2)+"\n");
  copyFileSync("../LICENSE",dir+"/LICENSE");
  if(name==="contract"){
    const schemas=await import("./dist/contract/schema.js");
    mkdirSync(dir+"/schemas");
    for(const [file,schema] of Object.entries(schemas.schemas))
      writeFileSync(dir+"/schemas/"+file+".schema.json",JSON.stringify(schema,null,2)+"\n");
  }
  if(!process.env.npm_execpath) throw Error("Run npm run pack:major from the workspace root.");
  execFileSync(process.execPath,[process.env.npm_execpath,"pack","--silent","--ignore-scripts","--pack-destination",packs],{cwd:dir,stdio:"inherit"});
}
