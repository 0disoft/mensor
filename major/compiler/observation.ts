import {immutable,type Entry} from "@0disoft/mensor-contract";
import {hash} from "@0disoft/typehtml/v4";
import {byAction,byEntry,groupById} from "./impact.js";
import type {Revision,Observation,Review} from "./index.js";
import type {ObservationBudget} from "./providers.js";
import {reconcileBranches,type Branch,type SuccessionProof} from "./succession.js";

type Outcome=Observation["results"][number]["forward"];
type Stage="registration"|"forward"|"rollback";
type Cross="oldToNew"|"newToOld"|"succession";
type Step=Stage|Cross|"prepare"|"evidence";
export type FormObservation=
  |{status:"complete";observation:Observation}
  |{status:"timeout"|"cancelled"|"probe-failed";diagnostic:{
    stage:Step;group:string|null;action:string|null;completed:number}};

export async function collectObservationWithin(revision:Revision,environment:string,observer:string,
  evidence:Review["evidence"],ttlMs:number,
  probe:(stage:Stage,entry:Entry,buildId:string,signal:AbortSignal)=>Promise<Outcome>,
  {timeoutMs,signal}:ObservationBudget,
  crossProbe?:(issuer:Entry,receiver:Entry,intent:string|undefined,signal:AbortSignal)=>Promise<Outcome>,
  branches?:Branch[]):Promise<FormObservation>{
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)
    throw new RangeError("Expected a whole observation budget of 1 to 2147483647 ms.");
  const deadline=performance.now()+timeoutMs;
  const controller=new AbortController();
  const interrupted=Symbol("interrupted");
  let stopped:"timeout"|"cancelled"|"probe-failed"|undefined;
  let stage:Step="prepare",entry:Entry|undefined,completed=0;
  let interrupt:(()=>void)|undefined;
  function stop(reason:NonNullable<typeof stopped>){
    if(stopped) return;
    stopped=reason;
    interrupt?.();
    controller.abort();
  }
  const cancel=()=>stop("cancelled");
  function check(){
    if(signal?.aborted) cancel();
    if(performance.now()>=deadline) stop("timeout");
    if(stopped) throw interrupted;
  }
  async function wait<T>(step:Step,target:Entry,call:()=>Promise<T>){
    stage=step;
    entry=target;
    check();
    const abort=new Promise<never>((_,reject)=>{interrupt=()=>reject(interrupted);});
    try{
      const result=await Promise.race([abort,Promise.resolve().then(()=>{check();return call();})]);
      check();
      if(step!=="evidence"){
        if(result!=="passed"&&result!=="failed"&&result!=="manual"){
          stop("probe-failed");
          throw interrupted;
        }
        completed++;
      }
      return result;
    }catch(error){
      check();
      if(step==="evidence") throw error;
      stop("probe-failed");
      throw interrupted;
    }finally{interrupt=undefined;}
  }
  const timer=setTimeout(()=>stop("timeout"),Math.max(1,Math.ceil(deadline-performance.now())));
  try{
    signal?.addEventListener("abort",cancel,{once:true});
    check();
    const observation=await collect(revision,environment,observer,evidence,ttlMs,
      (step,target,build)=>wait(step,target,()=>probe(step,target,build,controller.signal)),
      crossProbe?(issuer,receiver,intent,step)=>wait(step,issuer,()=>crossProbe(issuer,receiver,intent,controller.signal)):undefined,
      branches,{check,hashEvidence:(target,value)=>wait("evidence",target,()=>hash(value))});
    check();
    return immutable({status:"complete",observation});
  }catch(error){
    if(error!==interrupted||!stopped) throw error;
    return immutable({status:stopped,diagnostic:{stage,group:entry?.action.atomicGroup??null,
      action:entry?.action.persistentId??null,completed}});
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener("abort",cancel);
  }
}

export async function collectObservation(revision:Revision,environment:string,observer:string,
  evidence:Review["evidence"],ttlMs:number,
  probe:(stage:Stage,entry:Entry,buildId:string)=>Promise<Outcome>,
  crossProbe?:(issuer:Entry,receiver:Entry, intent?:string)=>Promise<Outcome>,
  branches?:Branch[]):Promise<Observation>{
  return collect(revision,environment,observer,evidence,ttlMs,probe,
    crossProbe?((issuer,receiver,intent)=>intent===undefined?crossProbe(issuer,receiver):crossProbe(issuer,receiver,intent)):undefined,
    branches);
}

async function collect(revision:Revision,environment:string,observer:string,evidence:Review["evidence"],ttlMs:number,
  probe:(stage:Stage,entry:Entry,buildId:string)=>Promise<Outcome>,
  crossProbe:((issuer:Entry,receiver:Entry,intent:string|undefined,step:Cross)=>Promise<Outcome>)|undefined,
  branches:Branch[]|undefined,
  budget?:{check:()=>void;hashEvidence:(entry:Entry,value:Review["evidence"][string])=>Promise<string>}):Promise<Observation>{
  if(!Number.isSafeInteger(ttlMs)||ttlMs<=0||ttlMs>86400000) throw new TypeError("Invalid observation lifetime.");
  const {marker,after,before,releaseId}=revision;
  const issuedAt=Date.now();
  const inputs=structuredClone(evidence);
  const transitions:SuccessionProof={branches:structuredClone(branches??[]),edges:[]};
  const results:Observation["results"]=[];
  for(const entry of after.snapshot.manifest.actions){
    const action=entry.action.persistentId;
    if(!Object.hasOwn(inputs,action)) throw new TypeError("Missing evidence for "+action);
    results.push({action,evidenceId:await (budget?budget.hashEvidence(entry,inputs[action]!):hash(inputs[action])),forward:"manual",rollback:"manual",registration:"manual"});
  }
  const {succession}=revision;
  const resultsById=byAction(results),priorEntries=byEntry(before.snapshot.manifest.actions);
  const rollback=new Map<string,Outcome>();
  const groupOf=(entry:Entry)=>entry.action.atomicGroup;
  const currentGroups=groupById(after.snapshot.manifest.actions,groupOf);
  const priorGroups=groupById(before.snapshot.manifest.actions,groupOf);
  for(const stage of ["registration","forward","rollback"] as const){
    const manifest=(stage==="rollback"?before:after).snapshot.manifest;
    const groups=stage==="rollback"?priorGroups:currentGroups;
    for(const group of stage==="rollback"?marker.order.rollback:marker.order.forward){
      for(const entry of groups.get(group)??[]){
        const row=resultsById.get(entry.action.persistentId);
        if(!row&&stage==="rollback"&&succession.sources.includes(entry.action.persistentId)){
          rollback.set(entry.action.persistentId,await probe(stage,entry,manifest.buildId));
          continue;
        }
        if(!row) throw new TypeError("Action coverage changed during review.");
        row[stage]=await probe(stage,entry,manifest.buildId);
      }
    }
  }
  const history=reconcileBranches(succession.sources,transitions.branches);
  if(succession.complete){
    const targets=byEntry(after.snapshot.manifest.actions);
    for(const edge of succession.edges){
      const issuer=priorEntries.get(edge.source);
      const receiver=targets.get(edge.id);
      const delivery=history==="passed"&&crossProbe&&issuer&&receiver?
        await crossProbe(issuer,receiver,edge.intent,"succession"):"manual";
      transitions.edges.push({moveId:edge.moveId,delivery,rollback:rollback.get(edge.source)??"manual"});
    }
    for(const row of results){
      const states=succession.edges.filter(e=>e.id===row.action).map(e=>rollback.get(e.source));
      if(states.length) row.rollback=states.includes("failed")?"failed":states.every(v=>v==="passed")?"passed":"manual";
    }
  }
  const cross=[];
  if(crossProbe){
    const matrix=byAction(revision.rollout.matrix);
    for(const current of after.snapshot.manifest.actions){
      const action=current.action.persistentId;
      const old=priorEntries.get(action);
      if(!old||matrix.get(action)?.oldToNew==="reenter") continue;
      cross.push({action,oldToNew:await crossProbe(old,current,undefined,"oldToNew"),newToOld:await crossProbe(current,old,undefined,"newToOld")});
    }
  }
  budget?.check();
  return immutable({...(succession.edges.length?{succession:transitions}:{}),...(crossProbe?{cross}:{}),releaseId,environment,observer,issuedAt,expiresAt:issuedAt+ttlMs,order:marker.order,
    recovery:marker.recovery,results});
}
