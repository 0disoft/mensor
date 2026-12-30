const advice={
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
export type Location="MENSOR_CONSUMERS_FILE"|"PROJECT"|"BASELINE"|"EVIDENCE"|"MENSOR_OBSERVER"|"MENSOR_ENVIRONMENT"|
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

export function reviewProblem(reasons:string[],blocked:boolean):[Code,Location]{
  if(blocked) return ["review.blocked","EVIDENCE"];
  if(reasons.includes("foreign-environment")) return ["trust.environment","MENSOR_ENVIRONMENT"];
  if(reasons.includes("foreign-observation")) return ["observation.foreign","EVIDENCE"];
  if(reasons.includes("stale-observation")) return ["observation.stale","EVIDENCE"];
  if(reasons.includes("missing-trusted-registry")) return ["trust.providerMissing","MENSOR_PROVIDERS_FILE"];
  if(reasons.includes("missing-trusted-observation")) return ["observation.missing","EVIDENCE"];
  if(reasons.includes("missing-provider-observation")) return ["observation.providers","EVIDENCE"];
  if(reasons.includes("static-manual")) return ["contract.manual","PROJECT"];
  if(reasons.some(r=>r.endsWith(":unobserved")||r.endsWith(":missing-evidence")||r.startsWith("missing-role:")))
    return ["observation.coverage","EVIDENCE"];
  return ["review.hold","EVIDENCE"];
}
