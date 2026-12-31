import {preflightMigration,type MigrationInput} from "@0disoft/mensor-compiler";

function record(value:unknown):value is Record<string,unknown>{
  return typeof value==="object"&&value!==null&&!Array.isArray(value);
}
function strings(row:Record<string,unknown>,...names:string[]){
  return names.every(name=>typeof row[name]==="string");
}
function list(value:unknown,check:(item:unknown)=>boolean){
  return Array.isArray(value)&&value.every(check);
}
const text=(value:unknown)=>typeof value==="string";

// Check JSON types here. TypeHTML validates the definition, and preflight owns
// all comparisons, including missing mappings and stale export metadata.
function validEnvelope(value:unknown):value is MigrationInput{
  if(!record(value)) return false;
  const {definition,link,report,reviewed}=value;
  return record(definition)&&record(link)&&record(report)&&record(reviewed)&&
    strings(link,"format","contractDigest","build","formId")&&
    (link["source"]===undefined||text(link["source"]))&&
    list(link["actions"],a=>record(a)&&strings(a,"actionId","actionDigest","path","method")&&
      (a["persistentId"]===null||text(a["persistentId"]))&&list(a["reasons"],text)&&
      (a["fields"]===undefined||list(a["fields"],f=>record(f)&&strings(f,"wireName","logicalName","type")&&
        typeof f["required"]==="boolean")))&&
    Number.isSafeInteger(report["schemaVersion"])&&strings(report,"status","analysisId")&&
    list(report["actions"],a=>record(a)&&strings(a,"persistentId","path","state"))&&
    strings(reviewed,"build","analysisId","feature")&&Number.isSafeInteger(reviewed["generation"])&&
    list(reviewed["retired"],text)&&list(reviewed["bindings"],b=>record(b)&&
      strings(b,"actionId","persistentId","guard","handler","validator","atomicGroup","provider")&&
      record(b["fieldIds"])&&Object.values(b["fieldIds"]).every(text));
}

export async function checkMigration(value:unknown){
  if(!validEnvelope(value)) throw new TypeError("Invalid migration input.");
  return preflightMigration(value);
}
