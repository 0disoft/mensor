import {compileAction} from "@0disoft/mensor-contract";
import {defineForm,hash,verify} from "@0disoft/typehtml/v4";
import {byAction,byEntry} from "./impact.js";
import type {Review,Revision} from "./index.js";
import type {authorizeMove} from "./moves.js";

export type TemplateProof={digest:string;plan:string;proof:Awaited<ReturnType<typeof verify>>};
export interface TemplateCache {
  unchanged:ReadonlySet<string>;previous:ReadonlyMap<string,TemplateProof>;
  next:Map<string,TemplateProof>;hits:string[];
}

export async function assessActionEvidence(revision:Revision,{environment,evidence,observation}:Review,
  transfers:readonly Awaited<ReturnType<typeof authorizeMove>>[],cache?:TemplateCache){
  const {marker,before,after,succession}=revision;
  const active=after.snapshot.manifest.actions,old=before.snapshot.manifest.actions;
  const reasons=new Set<string>();
  let blocked=false;
  const priorById=byEntry(old),observations=byAction(observation?.results??[]);
  const proofs=[];
  for(const entry of active){
    const {action:a}=entry,id=a.persistentId;
    const prior=priorById.get(id);
    const inherited=succession.complete&&succession.targets.includes(id);
    if(!inherited&&(!prior||(prior.planId!==entry.planId&&!transfers.some(t=>t.action===id&&t.status==="approved"))||
      prior.action.scope!==a.scope)) reasons.add(id+":unsupported-transition");
    const config=evidence[id];
    if(!config||!Object.hasOwn(evidence,id)||!config.evidence?.length){reasons.add(id+":missing-evidence");continue;}
    if(config.environment!==environment||config.build!==marker.context.current){reasons.add(id+":foreign-build");continue;}
    const row=observations.get(id);
    const digest=await hash(config);
    if(!row||row.evidenceId!==digest) reasons.add(id+":unobserved");
    const matchesTemplate=()=>config.evidence.every(e=>e.kind==="template"&&e.html===after.snapshot.templates[id]);
    const reusable=cache&&a.kind==="post"&&config.recovery===undefined&&Array.isArray(config.drafts)&&
      !config.drafts.length&&matchesTemplate();
    const priorProof=reusable&&cache.unchanged.has(id)?cache.previous.get(id):undefined;
    let proof:TemplateProof["proof"];
    if(priorProof&&priorProof.digest===digest&&priorProof.plan===entry.planId){
      proof=priorProof.proof;
      cache?.hits.push(id);
    }else{
      const {graph}=await compileAction(a,entry.writerGeneration);
      proof=await verify(graph,config);
    }
    if(reusable) cache.next.set(id,{digest,plan:entry.planId,proof});
    proofs.push({id,proof});
    if(a.kind==="edit"){
      const check=config.recovery;
      if(proof.recovery.gate==="block") blocked=true;
      if(check?.mode!=="required"||proof.recovery.gate!=="pass"||!proof.recovery.checked)
        reasons.add(id+":edit-"+proof.recovery.gate);
      else if(check.policy.baseline.build!==marker.context.baseline||
          (await defineForm(check.policy.baseline.definition)).digest!==prior?.graphId)
        reasons.add(id+":foreign-edit-baseline");
    } else {
      if(config.recovery!==undefined) reasons.add(id+":unexpected-recovery");
      if(!reusable&&!matchesTemplate())
        reasons.add(id+":foreign-template");
    }
  }
  return {proofs,blocked,reasons};
}
