import type {ProviderRegistry} from "@0disoft/mensor-contract";
const advice={
  "migration.invalid":"Check the TypeHTML form definition and the link, report and reviewed sections of MigrationInput.",
  "migration.review":"Review source identifiers, ownership and field mappings in the migration report.",
  "migration.unsupported":"Inspect unsupported actions and fields before adapting the source form.",
  "contract.conflict":"Resolve conflicting field identities or ownership before retrying.",
  "ownership.review":"Check both owners, revocations and signed move approvals.",
  "observation.stage":"Repeat failed or incomplete registration, forward and rollback checks.",
  "observation.recovery":"Verify recovery evidence against the baseline and reconcile pending edits.",
  "observation.template":"Collect the exact template and evidence for the current build.",
  "providers.partial":"Check the selected provider groups with the providers command.",
  "expansion.rejected":"Replace rejected, expired or duplicated external evidence.",
  "expansion.registry":"Check the approved release, independent workloads, signing keys and scenario forms in MENSOR_CONSUMERS_FILE.",
  "expansion.hold":"Check the trusted consumer pair, scenario coverage and rejected evidence in the JSON report.",
  "expansion.incident":"Resolve lost edits, duplicate confirmations or false approvals before expansion.",
  "trust.consumers":"Supply a trusted consumer-registry-v1 file outside the project.",
  "impact.unverified":"Inspect the impact report and supply signed EVIDENCE to verify delivery and recovery.",
  "input.unreadable":"Check that the file exists and is readable.",
  "input.file":"Use a regular file, not a directory or symbolic link.",
  "input.size":"The CLI accepts up to 1 MiB per file. Use the compiler API for larger inputs.",
  "input.json":"Check UTF-8 JSON, duplicate keys, integer values and the 32-level depth limit.",
  "contract.invalid":"Check project-contract-v3, action kinds, field bindings and persistent IDs.",
  "contract.transition":"Check writer generation, retired IDs and the baseline mapping.",
  "contract.manual":"Review external registrations or unsupported transitions with the action owner.",
  "contract.failed":"Inspect the static report for template and binding errors.",
  "contract.succession":"Review predecessor mappings and transfer ownership before release.",
  "trust.missing":"Set the missing review environment variable in CI.",
  "trust.absolute":"Use an absolute path to a trusted file outside the project.",
  "trust.internal":"Use a separately managed trust file outside the project directory.",
  "trust.unreadable":"Check the trust file location and read permissions.",
  "trust.key":"Supply the trusted observer's Ed25519 public key.",
  "trust.owners":"Validate the owners and revocations against owner-registry-v1.",
  "trust.providers":"Validate provider-registry-v1 and check provider ownership and dependency order.",
  "trust.providerMissing":"Configure a trusted provider registry outside the project.",
  "trust.environment":"Use evidence collected for the configured environment.",
  "observation.invalid":"Check review-input-v2 and verify action IDs and evidence bindings.",
  "observation.signature":"Verify the trusted key and obtain a fresh signed observation.",
  "observation.missing":"Collect a signed observation for this release.",
  "observation.foreign":"Recollect evidence with the expected release, observer, environment and route order.",
  "observation.stale":"Check clock alignment and collect a fresh observation.",
  "observation.providers":"Collect complete signed provider coverage for both directions, including groups outside the selected subset.",
  "observation.coverage":"Check the observed actions, evidence digests and provider coverage.",
  "rollout.gap":"Check both routing directions and the forms that require re-entry.",
  "review.hold":"Resolve missing evidence and ownership decisions before proceeding.",
  "review.blocked":"Keep the existing writer and inspect failed checks before retrying.",
  "checks.passed":"Checks passed for this command only. No deployment was authorized."
};
export type Code=keyof typeof advice;
export type Location="INPUT"|"MENSOR_CONSUMERS_FILE"|"PROJECT"|"BASELINE"|"EVIDENCE"|"MENSOR_OBSERVER"|"MENSOR_ENVIRONMENT"|
  "MENSOR_PUBLIC_KEY_FILE"|"MENSOR_PROVIDERS_FILE"|"MENSOR_OWNERS_FILE";

export class Problem extends Error {
  constructor(readonly code:Code,readonly location:Location,readonly causeError:unknown){
    super(advice[code]);
  }
}

export async function at<T>(location:Location,code:Code,run:()=>Promise<T>){
  try{return await run();}
  catch(error){
    if(error instanceof Problem) throw error;
    throw new Problem(code,location,error);
  }
}

export function explanation(command:string,usage:string,exit:number,code:Code,location:Location){
  return {schemaVersion:1,command,exitCode:exit,approved:false,
    status:["passed","blocked","hold","error"][exit],code,location,detail:advice[code],
    next:"mensor "+command+" "+usage+(code==="impact.unverified"?" EVIDENCE":"")};
}

export type Finding=[code:Code,location:Location,action?:string|undefined];
const primaryRules:[reason:string,code:Code,location:Location][]=[
  ["foreign-environment","trust.environment","MENSOR_ENVIRONMENT"],
  ["foreign-observation","observation.foreign","EVIDENCE"],
  ["stale-observation","observation.stale","EVIDENCE"],
  ["missing-trusted-registry","trust.providerMissing","MENSOR_PROVIDERS_FILE"],
  ["missing-trusted-observation","observation.missing","EVIDENCE"],
  ["missing-provider-observation","observation.providers","EVIDENCE"],
  ["static-manual","contract.manual","PROJECT"]
];

export function actionId(reason:string){
  return /^(act_[a-z0-9]{8,64})(?:[:/]|$)/.exec(reason)?.[1];
}

export function registryFinding(reason:string):Finding{
  const [kind,target]=reason.split(":");
  // Registry slots are side/action/role. Group names are not action IDs.
  const id=kind==="changed-group"?target:target?.split("/")[1];
  return ["trust.providers","MENSOR_PROVIDERS_FILE",id? actionId(id):undefined];
}

export function reviewProblems(reasons:string[],blocked:boolean,registry?:ProviderRegistry,manual:Finding[]=[]):Finding[]{
  const slots=new Map<string,number>();
  for(const {side,action,role} of registry?.bindings??[]){
    const slot=side+"/"+action+"/"+role;
    slots.set(slot,(slots.get(slot)??0)+1);
  }
  const findings:Finding[]=[];
  if(blocked) findings.push(["review.blocked","EVIDENCE"]);
  for(const [reason,code,location] of primaryRules)
    if(reasons.includes(reason)){
      if(reason==="static-manual"&&manual.length) findings.push(...manual);
      else findings.push([code,location]);
    }
  const details:Finding[]=[];
  for(const reason of reasons){
    if(primaryRules.some(([key])=>reason===key)) continue;
    const id=actionId(reason);
    const kind=id?reason.slice(reason.lastIndexOf(":")+1):reason.split(":")[0];
    if(registry&&(kind==="missing-role"||kind==="duplicate-owner")){
      const count=slots.get(reason.slice(reason.indexOf(":")+1))??0;
      if(kind==="missing-role"?count===0:count>1){
        findings.push(registryFinding(reason));
        continue;
      }
    }
    switch(kind){
      case "missing-role":
      case "unobserved":
      case "missing-evidence":
        findings.push(["observation.coverage","EVIDENCE",id??actionId(reason.split("/")[1]??"")]);break;
      case "static-failed":details.push(["contract.failed","PROJECT"]);break;
      case "move-conflict":details.push(["contract.conflict","PROJECT",id]);break;
      case "move-revoked":case "move-invalid":case "move-missing":case "move-manual":
        details.push(["ownership.review","MENSOR_OWNERS_FILE",id]);break;
      case "unsupported-transition":case "unknown-predecessor":case "ambiguous-intent":
      case "modified-lineage":case "unverified-ownership":case "unsupported-cardinality":
        details.push(["contract.succession","PROJECT",id]);break;
      case "foreign-template":case "foreign-build":
        details.push(["observation.template","EVIDENCE",id]);break;
      case "registration":case "forward":case "rollback":case "unverified-delivery":case "incomplete-succession":
        details.push(["observation.stage","EVIDENCE",id]);break;
      case "unexpected-recovery":case "foreign-edit-baseline":case "unverified-branch-receipts":
        details.push(["observation.recovery","EVIDENCE",id]);break;
      case "oldToNew":case "newToOld":case "missing-retained-route":
        details.push(["rollout.gap","EVIDENCE",id]);break;
      case "use-partial-deployment":details.push(["providers.partial","EVIDENCE"]);break;
      case "changed-group":case "cyclic-dependency":case "unknown-dependency":case "unpaired-group":
      case "unknown-role":case "missing-writer-boundary":case "unshared-writer-boundary":
        details.push(registryFinding(reason));break;
      case "duplicate-owner":case "mismatched-provider":case "partial-feature":case "missing-dependency":
      case "invalid-provider-order":case "invalid-observation-order":
        details.push(["observation.providers","EVIDENCE",actionId(reason.split("/")[1]??"")]);break;
      default:details.push([kind?.startsWith("edit-")?"observation.recovery":"review.hold","EVIDENCE",id]);
    }
  }
  // Keep the historical first explanation even when more specific actions are available.
  if(!findings.length) findings.push(["review.hold","EVIDENCE"]);
  return findings.concat(details);
}

export function diagnosis(command:string,usage:string,exit:number,primary:Finding,others:Finding[],pointer?:string){
  const groups=new Map<string,{code:Code;location:Location;ids:Set<string>}>();
  if(exit!==0) for(const [code,location,id] of [primary,...others]){
    const key=code+":"+location;
    const group=groups.get(key)??{code,location,ids:new Set<string>()};
    if(id) group.ids.add(id);
    groups.set(key,group);
  }
  const actions=Array.from(groups.values(),({code,location,ids})=>{
    const {detail,next}=explanation(command,usage,exit,code,location);
    return {code,location,actionIds:[...ids].sort(),detail,next:code==="providers.partial"?"mensor providers PROJECT BASELINE EVIDENCE":next,
      ...(pointer&&code===primary[0]&&location===primary[1]?{pointer}:{})};
  });
  return {schemaVersion:1,command,exitCode:exit,approved:false,
    status:explanation(command,usage,exit,primary[0],primary[1]).status,actions};
}
