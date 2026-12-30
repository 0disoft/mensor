import {releaseInfo,validRegistry,validProviders} from "@0disoft/mensor-contract";
import {readStrictJson} from "@0disoft/typehtml/contract";
import {analyzeProject,buildRevision,reviewRelease,reviewDeployment,assertReview} from "@0disoft/mensor-compiler";
import {resolve,relative,isAbsolute} from "node:path";
import {lstat,readFile,realpath} from "node:fs/promises";

class InputError extends Error {}
const help="mensor check|compile PROJECT | release PROJECT BASELINE | review|rollout|providers PROJECT BASELINE EVIDENCE\n"+
  "Provider review requires MENSOR_PROVIDERS_FILE outside the project.\n"+
  "Review uses MENSOR_OWNERS_FILE for moves and requires MENSOR_OBSERVER, MENSOR_ENVIRONMENT and MENSOR_PUBLIC_KEY_FILE outside the project.\n";
async function read(file:string){
  const stat=await lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()) throw new InputError("Expected a regular input file.");
  if(stat.size>1048576) throw new InputError("Input exceeds the 1 MiB CLI limit. Use the compiler API for larger reviews.");
  return readStrictJson(file,{integerOnly:true,maxBytes:1048576,maxDepth:32});
}
export async function runCli(args:string[],out:(text:string)=>void,err:(text:string)=>void){
  const [command,...paths]=args;
  if(command==="--version"){out(releaseInfo.compiler+"\n");return 0;}
  if(command==="--help"){out(help);return 0;}
  if(!command||paths.length!==(command==="review"||command==="rollout"||command==="providers"?3:command==="release"?2:1)||
     !["check","compile","release","review","rollout","providers"].includes(command)){err(help);return 3;}
  function emit(value:unknown){out(JSON.stringify(value,null,2)+"\n");}
  try {
    const project=await read(paths[0]!);
    if(command==="check"||command==="compile"){
      const result=await analyzeProject(project);
      emit(command==="check"?result.report:result);
      return result.report.status==="passed"?0:result.report.status==="failed"?1:2;
    }
    const baseline=await read(paths[1]!);
    const {MENSOR_OBSERVER:observer,MENSOR_ENVIRONMENT:environment,MENSOR_PUBLIC_KEY_FILE:key}=process.env;

    async function trustedFile(path:string){
      if(!isAbsolute(path)) throw new InputError("Use an absolute path for CI trust files.");
      const keyFile=await realpath(path);
      const local=relative(await realpath(resolve(paths[0]!,"..")),keyFile);
      if(!local.startsWith(".."+(process.platform==="win32"?"\\":"/"))&&!isAbsolute(local))
        throw new InputError("Trust files must be outside the project directory.");
      return keyFile;
    }
    const providerFile=process.env["MENSOR_PROVIDERS_FILE"];
    const providers=providerFile?await read(await trustedFile(providerFile)):undefined;
    if(providers!==undefined&&!validProviders(providers)) throw new InputError("Check MENSOR_PROVIDERS_FILE against provider-registry-v1.schema.json.");
    if(command==="release"){
      const revision=await buildRevision(project,baseline,providers);
      emit(revision);
      const states=[revision.before.report.status,revision.after.report.status];
      return states.includes("failed")?1:states.includes("manual")||revision.succession.issues.length||revision.providers.policy?.issues.length?2:0;
    }
    if(!observer||!environment||!key||!isAbsolute(key)) throw new InputError("Set MENSOR_OBSERVER, MENSOR_ENVIRONMENT and an absolute MENSOR_PUBLIC_KEY_FILE outside the project directory.");
    const keyFile=await trustedFile(key);
    const file=process.env["MENSOR_OWNERS_FILE"];
    const registry=file?await read(await trustedFile(file)):{owners:[],revoked:[]};
    if(!validRegistry(registry)) throw new TypeError("Invalid ownership registry.");
    const input=await read(paths[2]!);
    if(!input||typeof input!=="object"||Array.isArray(input)) throw new TypeError("Invalid review.");
    assertReview(input);
    const assess=command==="providers"?reviewDeployment:reviewRelease;
    const result=await assess(project,baseline,input,{observer,environment,...(providers?{providers}:{}),owners:registry.owners,revoked:registry.revoked,publicKey:await readFile(keyFile,"utf8")});
    if(command==="rollout"){
      const status=result.status==="blocked"?"blocked":result.rollout.ready?"checks-passed":"hold";
      emit({schemaVersion:1,releaseId:result.releaseId,reviewId:result.reviewId,scope:"dual-routing",
        status,reasons:[...result.reasons,...result.rollout.gaps],rollout:result.rollout});
      return status==="blocked"?1:status==="hold"?2:0;
    }
    emit(result);
    return result.status==="checks-passed"?0:result.status==="blocked"?1:2;
  } catch(error){
    const detail=error instanceof InputError?error.message:
      error instanceof TypeError&&/^(Invalid Mensor project|Duplicate, reserved|Unreviewed identity|Retired identity|Expected a newer|Invalid observation signature)/.test(error.message)
      ?error.message:"Check v3 schema, input files, owner and provider registries, trusted observation and proof bindings.";
    emit({schemaVersion:5,status:"error",approved:false,code:"input.invalid",detail});
    return 3;
  }
}
