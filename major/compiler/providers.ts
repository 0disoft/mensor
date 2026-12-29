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
export async function observeProviders(plan:Plan,forward:string[],
  probe:(expected:ProviderRoute)=>Promise<ProviderRoute[]>):Promise<ProviderProof>{
  if(!plan.policy||plan.policy.issues.length) throw new TypeError("Resolve provider ownership first.");
  const routes=[];
  for(const side of ["current","baseline"] as const){
    const groups=side==="current"?plan.policy.forward:[...plan.policy.forward].reverse();
    for(const group of groups) for(const route of plan.policy.routes){
      if(route.group===group&&route.side===side)
        routes.push(...structuredClone(await probe(immutable({...route}))));
    }
  }
  return immutable({forward:[...forward],rollback:[...forward].reverse(),routes});
}

export function providerIssues(plan:Plan,proof?:ProviderProof){
  const policy=plan.policy;
  if(!policy) return proof?["missing-trusted-registry"]:[];
  const issues=new Set(policy.issues);
  if(!proof) return [...issues,"missing-provider-observation"];
  const expected=new Map(policy.routes.map(r=>[key(r),r]));
  const seen=new Set<string>();
  const sequence=[...policy.forward.map(g=>"current/"+g),...[...policy.forward].reverse().map(g=>"baseline/"+g)];
  let last=-1;
  for(const actual of proof.routes){
    const id=key(actual),row=expected.get(id);
    const step=sequence.indexOf(actual.side+"/"+actual.group);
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
