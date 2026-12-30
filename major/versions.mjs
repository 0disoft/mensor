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
  for(const [name,pin] of Object.entries(expected)){
    if(pkg.dependencies[name]!==pin) throw new Error(pkg.name+" must pin "+name+"@"+pin);
  }
}

export function packageInputs(){
  return Object.keys(dependencies).map(dir=>{
    const pkg=manifest(dir);
    verifyVersions(dir,pkg);
    return {dir,pkg};
  });
}
