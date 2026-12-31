import {readFileSync} from "node:fs";

const manifest=dir=>JSON.parse(readFileSync(new URL(dir+"/package.json",import.meta.url),"utf8"));
export const version=manifest(".").version;
export const typehtml=manifest("../packages/typehtml").version;
const dependencies={
  contract:[],
  compiler:["contract"],
  "reference-runtime":["compiler","contract"],
  cli:["compiler","contract"]
};

export function verifyVersions(dir,pkg){
  if(pkg.name!=="@0disoft/mensor-"+dir||pkg.version!==version)
    throw new Error(dir+" must be @0disoft/mensor-"+dir+"@"+version);
  const expected={"@0disoft/typehtml":typehtml};
  for(const dep of dependencies[dir]) expected["@0disoft/mensor-"+dep]=version;
  for(const name of Object.keys(pkg.dependencies??{})){
    if(name.startsWith("@0disoft/mensor-")&&!Object.hasOwn(expected,name))
      throw new Error(pkg.name+" has an unexpected internal dependency: "+name);
  }
  for(const [name,pin] of Object.entries(expected)){
    if(pkg.dependencies?.[name]!==pin) throw new Error(pkg.name+" must pin "+name+"@"+pin);
  }
}

export function packageInputs(){
  return Object.keys(dependencies).map(dir=>{
    const pkg=manifest(dir);
    verifyVersions(dir,pkg);
    return {dir,pkg};
  });
}

export function approvedInstall(plan,readme){
  const names=Object.keys(dependencies).map(dir=>"@0disoft/mensor-"+dir);
  const command="npm install "+names.join(" ");
  const pairing="The approved release pairs Mensor "+plan[1]?.version+" with TypeHTML "+plan[0]?.version+".";
  if(plan.length!==names.length+1||plan[0]?.name!=="@0disoft/typehtml"||
    names.some((name,i)=>plan[i+1]?.name!==name||plan[i+1].version!==plan[1].version)||
    !readme.includes(pairing)||!readme.split(/\r?\n/).includes(command))
    throw new Error("Check the README installation example against major/release.json.");
  return names;
}
