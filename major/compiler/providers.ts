import {isDeepStrictEqual} from "node:util";
import {hash} from "@0disoft/typehtml/v4";
import {immutable,validProviders,type Manifest,type ProviderBinding,type ProviderRegistry} from "@0disoft/mensor-contract";

type Slot=Pick<ProviderBinding,"side"|"action"|"role">;
export type ProviderRoute=ProviderBinding & {
  group:string;feature:string;build:string;plan:string;url:string;registration:string;
};
export interface ProviderProof {forward:string[];rollback:string[];routes:ProviderRoute[]}
const key=(r:Slot)=>[r.side,r.action,r.role].join("/");
export function providerSlots(previous:Manifest,current:Manifest){
  const slots=[];
  for(const side of ["baseline","current"] as const){
    const manifest=side==="baseline"?previous:current;
    const features=new Map(manifest.project.features.flatMap(f=>f.actions.map(a=>[a.persistentId,f.id] as const)));
    for(const {action:a,transport,planId} of manifest.actions){
      const roles:ProviderBinding["role"][]=a.kind==="edit"?["post","writer","validator"]:["get","post","validator"];
      for(const role of roles){
        const registration=role==="get"?a.formId!:role==="post"?a.handler:role==="validator"?a.validator:a.scope!;
        slots.push({side,role,registration,group:a.atomicGroup,feature:features.get(a.persistentId)!,
          action:a.persistentId,url:transport.action,build:manifest.buildId,plan:planId});
      }
    }
  }
  return slots;
}

export async function providerPlan(previous:Manifest,current:Manifest,config?:ProviderRegistry){
  const slots=providerSlots(previous,current);
  if(!config) return {slots,policy:null};
  const registry=structuredClone(config);
  if(!validProviders(registry)) throw new TypeError("Invalid provider registry.");
  const groups=[...new Set(slots.map(s=>s.group))].sort();
  const {dependencies,bindings}=registry;
  const issues=new Set<string>();
  const expected=new Map(slots.map(s=>[key(s),s]));
  const owners=new Set<string>(),routes:ProviderRoute[]=[];
  for(const binding of bindings){
    const id=key(binding),slot=expected.get(id);
    if(owners.has(id)) issues.add("duplicate-owner:"+id);
    if(!slot) issues.add("unknown-role:"+id);
    if(slot) routes.push({...slot,...binding});
    owners.add(id);
  }
  for(const id of expected.keys()) if(!owners.has(id)) issues.add("missing-role:"+id);
  for(const {group,requires} of dependencies)
    if(!groups.includes(group)||!groups.includes(requires)) issues.add("unknown-dependency");
  const forward:string[]=[];
  const remaining=new Set(groups);
  while(remaining.size){
    const available=groups.find(g=>remaining.has(g)&&!dependencies.some(d=>d.group===g&&remaining.has(d.requires)));
    if(!available){issues.add("cyclic-dependency");break;}
    forward.push(available);
    remaining.delete(available);
  }
  for(const g of groups){
    const rows=slots.filter(s=>s.group===g);
    if(!rows.some(s=>s.side==="baseline")||!rows.some(s=>s.side==="current")) issues.add("unpaired-group:"+g);
  }
  const actionGroups=new Map<string,string>();
  for(const row of slots){
    if(actionGroups.has(row.action)&&actionGroups.get(row.action)!==row.group) issues.add("changed-group:"+row.action);
    actionGroups.set(row.action,row.group);
  }
  const writers=routes.filter(r=>r.role==="writer");
  if(writers.some(w=>!w.storage)) issues.add("missing-writer-boundary");
  const stores=new Map<string,string>();
  for(const writer of writers){
    if(!writer.storage) continue;
    if(stores.has(writer.action)&&stores.get(writer.action)!==writer.storage) issues.add("unshared-writer-boundary");
    stores.set(writer.action,writer.storage);
  }
  if(new Set(writers.map(w=>w.provider)).size>1&&new Set(writers.map(w=>w.storage)).size!==1)
    issues.add("unshared-writer-boundary");
  const digest=await hash(registry);
  return {slots,policy:{digest,routes,dependencies,forward,issues:[...issues]}};
}
type Plan=Awaited<ReturnType<typeof providerPlan>>;
function observationOrder(plan:Plan){
  if(!plan.policy||plan.policy.issues.length) throw new TypeError("Resolve provider ownership first.");
  const buckets=new Map<string,ProviderRoute[]>();
  for(const route of plan.policy.routes){
    const id=route.side+"/"+route.group;
    const rows=buckets.get(id)??[];
    rows.push(route);
    buckets.set(id,rows);
  }
  return sequence(plan.policy.forward).flatMap(id=>buckets.get(id)??[]);
}
function sequence(groups:string[]){
  return [...groups.map(g=>"current/"+g),...[...groups].reverse().map(g=>"baseline/"+g)];
}
function observationProof(forward:string[],routes:ProviderRoute[]){
  return immutable({forward:[...forward],rollback:[...forward].reverse(),routes});
}

export async function observeProviders(plan:Plan,forward:string[],
  probe:(expected:ProviderRoute)=>Promise<ProviderRoute[]>):Promise<ProviderProof>{
  const selected=[...forward];
  const routes=[];
  for(const route of observationOrder(plan)){
    routes.push(...structuredClone(await probe(immutable({...route}))));
  }
  return observationProof(selected,routes);
}

export interface ObservationBudget {timeoutMs:number;signal?:AbortSignal}
export type ProviderObservation=
  | {status:"complete";proof:ProviderProof}
  | {status:"timeout"|"cancelled"|"invalid"|"probe-failed";diagnostic:{
      completed:number;total:number;pending:string|null;issues:string[]}};
export async function observeProvidersWithin(plan:Plan,forward:readonly string[],
  probe:(expected:Readonly<ProviderRoute>,signal:AbortSignal)=>Promise<readonly ProviderRoute[]>,
  {timeoutMs,signal}:ObservationBudget):Promise<ProviderObservation>{
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)
    throw new RangeError("Expected a whole observation budget of 1 to 2147483647 ms.");
  const deadline=performance.now()+timeoutMs;
  const snapshot=structuredClone(plan),selected=[...forward];
  const ordered=observationOrder(snapshot),routes:ProviderRoute[]=[];
  const controller=new AbortController();
  let stopped:"timeout"|"cancelled"|undefined;
  let interrupt:(()=>void)|undefined;
  function stop(reason:"timeout"|"cancelled"){
    if(stopped) return;
    stopped=reason;
    interrupt?.();
    controller.abort();
  }
  const cancel=()=>stop("cancelled");
  function expired(){
    if(signal?.aborted) cancel();
    if(performance.now()>=deadline) stop("timeout");
    return stopped;
  }
  function incomplete(status:"timeout"|"cancelled"|"invalid"|"probe-failed",issues:string[]=[]):ProviderObservation{
    const pending=ordered[routes.length];
    return immutable({status,diagnostic:{completed:routes.length,total:ordered.length,
      pending:pending?key(pending):null,issues}});
  }
  const timer=setTimeout(()=>stop("timeout"),Math.max(1,Math.ceil(deadline-performance.now())));
  signal?.addEventListener("abort",cancel,{once:true});
  try{
    for(const route of ordered){
      const reason=expired();
      if(reason) return incomplete(reason);
      const interrupted=new Promise<null>(resolve=>{interrupt=()=>resolve(null);});
      let rows;
      try{
        rows=await Promise.race([probe(immutable({...route}),controller.signal),interrupted]);
      }catch{
        return incomplete(expired()??"probe-failed");
      }finally{interrupt=undefined;}
      const late=expired();
      if(late) return incomplete(late);
      if(!Array.isArray(rows)||!rows.length) return incomplete("invalid",["missing-role"]);
      if(rows.length>1) return incomplete("invalid",["duplicate-owner"]);
      if(!isDeepStrictEqual(rows[0],route)) return incomplete("invalid",["mismatched-provider"]);
      routes.push(structuredClone(rows[0]));
    }
    const proof=observationProof(selected,routes);
    const issues=providerIssues(snapshot,proof);
    const reason=expired();
    if(reason) return incomplete(reason);
    return issues.length?incomplete("invalid",issues):immutable({status:"complete",proof});
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener("abort",cancel);
  }
}

export function providerIssues(plan:Plan,proof?:ProviderProof){
  const policy=plan.policy;
  if(!policy) return proof?["missing-trusted-registry"]:[];
  const issues=new Set(policy.issues);
  if(!proof) return [...issues,"missing-provider-observation"];
  const expected=new Map(policy.routes.map(r=>[key(r),r]));
  const seen=new Set<string>();
  const positions=new Map(sequence(policy.forward).map((id,i)=>[id,i]));
  let last=-1;
  for(const actual of proof.routes){
    const id=key(actual),row=expected.get(id);
    const step=positions.get(actual.side+"/"+actual.group)??-1;
    if(step<last) issues.add("invalid-observation-order");
    last=step;
    if(seen.has(id)) issues.add("duplicate-owner:"+id);
    seen.add(id);
    if(!row||Object.entries(row).some(([field,value])=>Reflect.get(actual,field)!==value))
      issues.add("mismatched-provider:"+id);
  }
  for(const id of expected.keys()) if(!seen.has(id)) issues.add("missing-role:"+id);
  const active=new Set(proof.forward);
  if(!active.size||policy.forward.filter(g=>active.has(g)).join("/")!==proof.forward.join("/")||
    [...proof.forward].reverse().join("/")!==proof.rollback.join("/")) issues.add("invalid-provider-order");
  for(const d of policy.dependencies) if(active.has(d.group)&&!active.has(d.requires)) issues.add("missing-dependency:"+d.requires);
  const features=new Map<string,boolean>();
  for(const row of policy.routes){
    if(features.has(row.feature)&&features.get(row.feature)!==active.has(row.group)) issues.add("partial-feature:"+row.feature);
    features.set(row.feature,active.has(row.group));
  }
  return [...issues];
}
