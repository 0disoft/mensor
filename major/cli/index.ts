import {checkMigration} from "./migration.js";
import {expansion} from "./expansion.js";
import {type ProviderRegistry,releaseInfo,validConsumerRegistry,validateProject,validRegistry,validProviders} from "@0disoft/mensor-contract";
import {readStrictJson} from "@0disoft/typehtml/contract";
import {analyzeProject,buildImpact,buildRevision,reviewRelease,reviewDeployment,assertReview} from "@0disoft/mensor-compiler";
import {resolve,relative,isAbsolute,sep} from "node:path";
import {lstat,readFile,realpath} from "node:fs/promises";
import {actionId,registryFinding,at,diagnosis,explanation,Problem,reviewProblems,type Finding,type Code,type Location} from "./explain.js";

class InputError extends Error {}
const help="mensor check|compile PROJECT | release PROJECT BASELINE | review|rollout|providers PROJECT BASELINE EVIDENCE\n"+
  "mensor migrate-check INPUT (read-only TypeHTML migration preflight)\n"+
  "mensor impact PROJECT BASELINE [EVIDENCE] (read-only, unsigned previews cannot authorize deployment)\n"+
  "mensor expansion PROJECT BASELINE [--csv] [RUN.json ...] (read-only, requires MENSOR_CONSUMERS_FILE for credit)\n"+
  "mensor expansion-plan PROJECT BASELINE [RUN.json ...] (read-only deficits and next credit loss)\n"+
  "mensor explain|diagnose <command> <same arguments> (first issue or grouped actions)\n"+
  "Provider review requires MENSOR_PROVIDERS_FILE outside the project.\n"+
  "Review uses MENSOR_OWNERS_FILE for moves and requires MENSOR_OBSERVER, MENSOR_ENVIRONMENT and MENSOR_PUBLIC_KEY_FILE outside the project.\n";
const explainHelp="mensor explain <command> <same arguments>\n"+help;
const diagnoseHelp="mensor diagnose <command> <same arguments>\n"+help;
async function read(file:string,location:Location){
  const stat=await at(location,"input.unreadable",()=>lstat(file));
  if(!stat.isFile()||stat.isSymbolicLink())
    throw new Problem("input.file",location,new InputError("Expected a regular input file."));
  if(stat.size>1048576)
    throw new Problem("input.size",location,new InputError("Input exceeds the 1 MiB CLI limit. Use the compiler API for larger reviews."));
  return at(location,"input.json",()=>readStrictJson(file,{integerOnly:true,maxBytes:1048576,maxDepth:32}));
}

export async function runCli(args:string[],out:(text:string)=>void,err:(text:string)=>void){
  const result=await evaluate(args);
  const write=result.stderr?err:out;
  await write(result.text);
  return result.exit;
}

async function evaluate(args:string[]):Promise<{text:string;exit:number;stderr?:boolean}>{
  const diagnose=args[0]==="diagnose";
  const explain=args[0]==="explain"||diagnose;
  const usageHelp=diagnose?diagnoseHelp:explain?explainHelp:help;
  const [command,...paths]=explain?args.slice(1):args;
  if(!explain&&command==="--version") return {text:releaseInfo.compiler+"\n",exit:0};
  if(command==="--help") return {text:usageHelp,exit:0};
  const planning=command==="expansion-plan";
  const aggregate=planning||command==="expansion";
  const csv=command==="expansion"&&paths[2]==="--csv";
  const count=aggregate?2:command==="review"||command==="rollout"||command==="providers"||
    (command==="impact"&&paths.length===3)?3:command==="release"||command==="impact"?2:1;
  if(!command||(aggregate?paths.length<2||paths.some((p,i)=>p.startsWith("--")&&!(csv&&i===2)):paths.length!==count)||
    !["migrate-check","expansion","expansion-plan","check","compile","release","impact","review","rollout","providers"].includes(command)){
    return {text:usageHelp,stderr:true,exit:3};
  }
  const usage=command==="migrate-check"?"INPUT":aggregate?"PROJECT BASELINE [RUN.json ...]":["PROJECT","BASELINE","EVIDENCE"].slice(0,count).join(" ");
  const findings:Finding[]=[];
  const finish=(value:unknown,exit:number,code:Code="checks.passed",location:Location="PROJECT",pointer?:string)=>{
    const body=diagnose?diagnosis(command,usage,exit,[code,location],findings,pointer):
      explain?{...explanation(command,usage,exit,code,location),pointer}:value;
    return {text:JSON.stringify(body,null,2)+"\n",exit};
  };
  function impactIssues(report:Awaited<ReturnType<typeof buildImpact>>){
    if(!diagnose) return;
    for(const issue of report.providerIssues) findings.push(registryFinding(issue));
    const current=new Set<string>();
    for(const feature of report.features) for(const group of feature.groups) for(const row of group.actions){
      if(row.move?.status==="conflict") findings.push(["contract.conflict","PROJECT",row.action]);
      if(row.after&&!row.matrix) current.add(row.action);
    }
    manualIssues(report.manual,current);
  }
  function manualIssues(reasons:string[],current:Set<string>){
    // Each side contributes one reason per manual action. Compiled current actions have a matrix row.
    const remaining=new Set(current);
    for(const reason of reasons){
      const id=actionId(reason);
      if(id) findings.push(["contract.manual",remaining.delete(id)?"PROJECT":"BASELINE",id]);
    }
  }
  function reviewed(value:unknown,blocked:boolean,reasons:string[],providers:ProviderRegistry|undefined,gaps:string[]=[]){
    const issues=reviewProblems(reasons,blocked,diagnose?providers:undefined,
      findings.filter(([code])=>code==="contract.manual"));
    if(diagnose){
      if(blocked||reasons.length) findings.push(...issues);
      for(const gap of gaps) findings.push(["rollout.gap","EVIDENCE",actionId(gap)]);
    }
    if(!blocked&&!reasons.length&&gaps.length) return finish(value,2,"rollout.gap","EVIDENCE");
    const [code,location]=issues[0]!;
    return finish(value,blocked?1:2,code,location);
  }
  function staticIssues(report:{manual:string[];diagnostics:{action:string}[]},location:Location){
    if(!diagnose) return;
    for(const row of report.diagnostics) findings.push(["contract.failed",location,actionId(row.action)]);
    for(const row of report.manual) findings.push(["contract.manual",location,actionId(row)]);
  }
  const currentActions=new Set<string>();
  async function projectFile(path:string,location:"PROJECT"|"BASELINE"){
    const value=await read(path,location);
    // The opt-in preflight distinguishes a malformed baseline from an invalid transition.
    if(explain||aggregate||command==="impact"){
      const validated=await at(location,"contract.invalid",async()=>validateProject(value));
      if(diagnose&&location==="PROJECT")
        for(const feature of validated.features) for(const action of feature.actions) currentActions.add(action.persistentId);
    }
    return value;
  }
  async function trustedFile(path:string,location:Location){
    if(!isAbsolute(path)) throw new Problem("trust.absolute",location,new InputError("Use an absolute path for CI trust files."));
    const keyFile=await at(location,"trust.unreadable",()=>realpath(path));
    const local=relative(await realpath(resolve(paths[0]!,"..")),keyFile);
    if(!local.startsWith(".."+sep)&&!isAbsolute(local))
      throw new Problem("trust.internal",location,new InputError("Trust files must be outside the project directory."));
    return keyFile;
  }
  try {
    if(command==="migrate-check"){
      const input=await read(paths[0]!,"INPUT");
      const report=await at("INPUT","migration.invalid",()=>checkMigration(input));
      if(report.status==="eligible") return finish(report,0,"checks.passed","INPUT");
      if(diagnose){
        if(report.review.length) findings.push(["migration.review","INPUT"]);
        for(const row of report.actions){
          const id=actionId(row.persistentId??"");
          if(row.review.length||row.fields.some(field=>field.review.length))
            findings.push(["migration.review","INPUT",id]);
          if(row.status==="unsupported") findings.push(["migration.unsupported","INPUT",id]);
        }
      }
      return report.status==="unsupported"?finish(report,1,"migration.unsupported","INPUT"):
        finish(report,2,"migration.review","INPUT");
    }
    const project=await projectFile(paths[0]!,"PROJECT");
    if(command==="check"||command==="compile"){
      const result=await at("PROJECT","contract.invalid",()=>analyzeProject(project));
      staticIssues(result.report,"PROJECT");
      const body=command==="check"?result.report:result;
      if(result.report.status==="passed") return finish(body,0);
      return result.report.status==="failed"?finish(body,1,"contract.failed"):finish(body,2,"contract.manual");
    }
    const baseline=await projectFile(paths[1]!,"BASELINE");
    const {MENSOR_OBSERVER:observer,MENSOR_ENVIRONMENT:environment,MENSOR_PUBLIC_KEY_FILE:key}=process.env;
    const providerFile=process.env["MENSOR_PROVIDERS_FILE"];
    const providers=providerFile?await read(await trustedFile(providerFile,"MENSOR_PROVIDERS_FILE"),"MENSOR_PROVIDERS_FILE"):undefined;
    if(providers!==undefined&&!validProviders(providers))
      throw new Problem("trust.providers","MENSOR_PROVIDERS_FILE",new InputError("Check MENSOR_PROVIDERS_FILE against provider-registry-v1.schema.json."));
    if(aggregate){
      const env="MENSOR_CONSUMERS_FILE",path=process.env[env];
      const registry=path?await read(await trustedFile(path,env),env):undefined;
      if(registry!==undefined&&!validConsumerRegistry(registry))
        throw new Problem("trust.consumers",env,new InputError("Check MENSOR_CONSUMERS_FILE against consumer-registry-v1.schema.json."));
      const revision=await at("PROJECT","contract.transition",()=>buildRevision(project,baseline,providers));
      const result=await expansion(revision,registry,paths.slice(csv?3:2),file=>read(file,"EVIDENCE"),csv,planning);
      const output=result.schedule??result.report;
      const {status}=result.report;
      const exit=status==="eligible"?0:status==="blocked"?1:2;
      if(csv&&!explain) return {text:result.csv,exit};
      if(diagnose){
        if(result.report.rejected.length) findings.push(["expansion.rejected","EVIDENCE"]);
        if(result.report.issues.includes("release-unverified")) findings.push(["contract.transition","PROJECT"]);
        if(registry&&!result.invalidRegistry&&result.report.issues.includes("incomplete-coverage"))
          findings.push(["expansion.hold","EVIDENCE"]);
      }
      if(!registry) return finish(output,exit,"trust.consumers",env);
      if(result.invalidRegistry) return finish(output,exit,"expansion.registry",env);
      return finish(output,exit,exit===0?"checks.passed":exit===1?"expansion.incident":"expansion.hold",
        "EVIDENCE");
    }
    if(command==="impact"&&count===2){
      const report=await at("PROJECT","contract.transition",()=>buildImpact(project,baseline,providers?{providers}:{}));
      if(diagnose){
        for(const side of ["current","baseline"] as const){
          const location=side==="current"?"PROJECT":"BASELINE";
          if(report.staticStatus[side]==="failed") findings.push(["contract.failed",location]);
          if(report.staticStatus[side]==="manual") findings.push(["contract.manual",location]);
        }
        impactIssues(report);
        for(const issue of report.successionIssues) findings.push(["contract.succession","PROJECT",actionId(issue)]);
        findings.push(["impact.unverified","PROJECT"]);
      }
      if(report.status==="blocked") return finish(report,1,"contract.failed",report.staticStatus.current==="failed"?"PROJECT":"BASELINE");
      if(report.providerIssues.length) return finish(report,2,"trust.providers","MENSOR_PROVIDERS_FILE");
      if(report.manual.length) return finish(report,2,"contract.manual",report.staticStatus.current==="manual"?"PROJECT":"BASELINE");
      if(report.successionIssues.length) return finish(report,2,"contract.succession");
      return finish(report,2,"impact.unverified");
    }
    if(command==="release"){
      const revision=await at("PROJECT","contract.transition",()=>buildRevision(project,baseline,providers));
      staticIssues(revision.after.report,"PROJECT");
      staticIssues(revision.before.report,"BASELINE");
      if(diagnose){
        for(const issue of revision.succession.issues) findings.push(["contract.succession","PROJECT",actionId(issue)]);
        for(const issue of revision.providers.policy?.issues??[]) findings.push(registryFinding(issue));
      }
      for(const state of ["failed","manual"]){
        const side=revision.after.report.status===state?"PROJECT":revision.before.report.status===state?"BASELINE":null;
        if(side) return state==="failed"?finish(revision,1,"contract.failed",side):finish(revision,2,"contract.manual",side);
      }
      if(revision.succession.issues.length) return finish(revision,2,"contract.succession");
      if(revision.providers.policy?.issues.length) return finish(revision,2,"trust.providers","MENSOR_PROVIDERS_FILE");
      return finish(revision,0);
    }
    if(diagnose){
      if(!observer) findings.push(["trust.missing","MENSOR_OBSERVER"]);
      if(!environment) findings.push(["trust.missing","MENSOR_ENVIRONMENT"]);
      if(!key) findings.push(["trust.missing","MENSOR_PUBLIC_KEY_FILE"]);
      else if(!isAbsolute(key)) findings.push(["trust.absolute","MENSOR_PUBLIC_KEY_FILE"]);
    }
    if(!observer||!environment||!key||!isAbsolute(key))
      throw new Problem(observer&&environment&&key?"trust.absolute":"trust.missing",
        !observer?"MENSOR_OBSERVER":!environment?"MENSOR_ENVIRONMENT":"MENSOR_PUBLIC_KEY_FILE",
        new InputError("Set MENSOR_OBSERVER, MENSOR_ENVIRONMENT and an absolute MENSOR_PUBLIC_KEY_FILE outside the project directory."));
    const keyFile=await trustedFile(key,"MENSOR_PUBLIC_KEY_FILE");
    const file=process.env["MENSOR_OWNERS_FILE"];
    const registry=file?await read(await trustedFile(file,"MENSOR_OWNERS_FILE"),"MENSOR_OWNERS_FILE"):{owners:[],revoked:[]};
    if(!validRegistry(registry)) throw new Problem("trust.owners","MENSOR_OWNERS_FILE",new TypeError("Invalid ownership registry."));
    const input=await read(paths[2]!,"EVIDENCE");
    if(!input||typeof input!=="object"||Array.isArray(input)) throw new TypeError("Invalid review.");
    assertReview(input);
    const assess=command==="providers"?reviewDeployment:reviewRelease;
    const publicKey=await at("MENSOR_PUBLIC_KEY_FILE","trust.unreadable",()=>readFile(keyFile,"utf8"));
    const trust={observer,environment,...(providers?{providers}:{}),owners:registry.owners,revoked:registry.revoked,publicKey};
    if(command==="impact"){
      const report=await buildImpact(project,baseline,{input,trust});
      if(report.status==="checks-passed") return finish(report,0);
      impactIssues(report);
      return reviewed(report,report.status==="blocked",report.reasons,providers,report.gaps);
    }
    const result=await assess(project,baseline,input,trust);
    if(diagnose&&result.rollout.manual.length){
      for(const row of result.rollout.matrix) currentActions.delete(row.action);
      manualIssues(result.rollout.manual,currentActions);
    }
    const blocked=result.status==="blocked";
    if(command==="rollout"){
      const status=blocked?"blocked":result.rollout.ready?"checks-passed":"hold";
      const body={schemaVersion:1,releaseId:result.releaseId,reviewId:result.reviewId,scope:"dual-routing",
        status,reasons:[...result.reasons,...result.rollout.gaps],rollout:result.rollout};
      if(status==="checks-passed") return finish(body,0);
      return reviewed(body,blocked,result.reasons,providers,result.rollout.gaps);
    }
    return result.status==="checks-passed"?finish(result,0):reviewed(result,blocked,result.reasons,providers);
  } catch(failure){
    const error=failure instanceof Problem?failure.causeError:failure;
    const detail=failure instanceof Problem&&failure.location==="INPUT"?failure.message:
      error instanceof InputError?error.message:
      error instanceof TypeError&&/^(Invalid Mensor project|Duplicate, reserved|Unreviewed identity|Retired identity|Expected a newer|Invalid observation signature)/.test(error.message)
      ?error.message:"Check v3 schema, input files, owner and provider registries, trusted observation and proof bindings.";
    const body={schemaVersion:5,status:"error",approved:false,code:"input.invalid",detail};
    if(failure instanceof Problem){
      const pointer=failure.code==="contract.invalid"&&error instanceof TypeError&&
        "projectPointer" in error&&typeof error.projectPointer==="string"&&error.projectPointer||undefined;
      return finish(body,3,failure.code,failure.location,pointer);
    }
    const code=error instanceof Error&&"mensorCode" in error?error.mensorCode:null;
    if(code==="observation.signature") return finish(body,3,code,"EVIDENCE");
    if(code==="contract.transition") return finish(body,3,code,"PROJECT");
    if(code==="trust.key") return finish(body,3,code,"MENSOR_PUBLIC_KEY_FILE");
    return finish(body,3,"observation.invalid","EVIDENCE");
  }
}
