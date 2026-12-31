import {isDeepStrictEqual} from "node:util";
import {doctor,type Graph} from "@0disoft/typehtml/v4";
import {releaseInfo,compileAction,compileManifest,compileForInspection,immutable,renderForm,validateProject,validProviders,
  type Entry,type Project,type Manifest,type ProviderRegistry} from "@0disoft/mensor-contract";

type Diagnostic={action:string;source:string;code:string};
type StaticUnit={template:string;diagnostics:Diagnostic[]};
export async function analyzeProject(source:unknown){
  return inspect(await compileManifest(source));
}
async function inspectPost(entry:Entry,graph:Graph):Promise<StaticUnit>{
  const template=renderForm(entry,"");
  const report=await doctor(graph,template);
  const action=entry.action.persistentId;
  const diagnostics:Diagnostic[]=report.problems.map(code=>({action,source:"typehtml",code}));
  if(!report.actions.includes(entry.planId)) diagnostics.push({action,source:"mensor",code:"unbound-template"});
  return {template,diagnostics};
}
async function inspectCompiled(project:Project,reuse?:{prior:Manifest;dirty:ReadonlySet<string>;previous:Analysis;hits:string[]}){
  const units=new Map<string,StaticUnit>();
  const manifest=await compileForInspection(project,async(entry,graph)=>{
    units.set(entry.action.persistentId,await inspectPost(entry,graph));
  },reuse);
  if(reuse){
    for(const entry of manifest.actions){
      const id=entry.action.persistentId;
      if(reuse.dirty.has(id)||units.has(id)) continue;
      reuse.hits.push(id);
      if(entry.action.kind==="post")
        units.set(id,{template:reuse.previous.snapshot.templates[id]!,diagnostics:[]});
    }
    for(const d of reuse.previous.report.diagnostics)
      if(!reuse.dirty.has(d.action)) units.get(d.action)?.diagnostics.push(d);
  }
  return inspect(manifest,units);
}
async function inspect(manifest:Manifest,reuse?:Map<string,StaticUnit>){
  const diagnostics:Diagnostic[]=[];
  const templates:Record<string,string>={};
  for(const entry of manifest.actions){
    const a=entry.action;
    if(a.kind!=="post") continue;
    const unit=reuse?.get(a.persistentId)??await inspectPost(entry,(await compileAction(a,entry.writerGeneration)).graph);
    templates[a.persistentId]=unit.template;
    diagnostics.push(...unit.diagnostics);
  }
  const report={schemaVersion:5,scope:"static",target:manifest.buildId,approved:false,
    status:diagnostics.length?"failed":manifest.manual.length?"manual":"passed",diagnostics,manual:manifest.manual};
  const snapshot={schemaVersion:3,report,templates,manifest};
  const impact={schemaVersion:3,buildId:manifest.buildId,actions:manifest.actions.map(({action,dependencies,planId})=>({
    id:action.persistentId,planId,dependencies,handler:action.handler,guard:action.guard,validator:action.validator,
    provider:action.provider,atomicGroup:action.atomicGroup}))};
  return immutable({report,snapshot,impact});
}
export type Analysis=Awaited<ReturnType<typeof analyzeProject>>;


export interface AnalysisScope {
  environment:string;parser:string;policy:string;version:string;
  reads:Record<string,readonly string[]|null>;
  providers?:ProviderRegistry;
  traceInvalidation?:boolean;
}
export type AnalysisMode="shadow"|"incremental"|"auto";

function providerIndex(providers:ProviderRegistry|undefined){
  const dependents=new Map<string,string[]>();
  for(const {requires,group} of providers?.dependencies??[]){
    const targets=dependents.get(requires)??[];
    targets.push(group);
    dependents.set(requires,targets);
  }
  return {providers,dependents,links:JSON.stringify(providers?.dependencies??[])};
}

export function dependencies(project:Project,scope:AnalysisScope,prior?:ReturnType<typeof providerIndex>){
  const {environment,parser,policy,version,providers,reads}=scope;
  if(![environment,parser,policy,version].every(x=>typeof x==="string"&&x.trim())||
    !reads||typeof reads!=="object"||Array.isArray(reads)) return;
  // The session owns structured clones. Never trust the caller's object identity.
  const unchanged=prior&&isDeepStrictEqual(prior.providers,providers);
  if(!unchanged&&providers&&!validProviders(providers)) return;
  const graph=unchanged?prior:providerIndex(providers);
  const bindings=new Map<string,ProviderRegistry["bindings"]>();
  for(const b of providers?.bindings??[]){
    const rows=bindings.get(b.action)??[];
    rows.push(b);
    bindings.set(b.action,rows);
  }
  const fields=new Map<string,string>();
  for(const feature of project.features) for(const a of feature.actions)
    for(const field of a.fields) fields.set(field.id,JSON.stringify([a.persistentId,field]));
  const reverse=new Map<string,Set<string>>();
  const units=new Map<string,{key:string;group:string}>();
  const groups=new Map<string,string[]>();
  for(const feature of project.features) for(const a of feature.actions){
    const id=a.persistentId,custom=reads[id];
    if(!Object.hasOwn(reads,id)||!Array.isArray(custom)) return;
    for(const field of custom) if(!fields.has(field)) return;
    for(const key of [...a.fields.map(f=>f.id),...custom]){
      const readers=reverse.get(key)??new Set<string>();
      readers.add(id);
      reverse.set(key,readers);
    }
    const members=groups.get(a.atomicGroup)??[];
    members.push(id);
    groups.set(a.atomicGroup,members);
    units.set(id,{group:a.atomicGroup,key:JSON.stringify([feature.id,a,custom,bindings.get(id),
      a.kind==="edit"?project.generation:null])});
  }
  return {units,fields,reverse,groups,graph,domain:JSON.stringify([releaseInfo.compiler,releaseInfo.typehtml,releaseInfo.policy,releaseInfo.codec,
    environment,parser,policy,version,project.retired])};
}
type Index=NonNullable<ReturnType<typeof dependencies>>;
export type InvalidationCause=
  |{action:string;reason:"direct"}
  |{action:string;reason:"read";field:string}
  |{action:string;reason:"group-move";previousGroup:string;group:string}
  |{action:string;reason:"provider";previousGroup:string;group:string};

export function invalidate(previous:Index,next:Index,causes?:InvalidationCause[]){
  const dirty=new Set<string>();
  for(const [id,item] of next.units){
    const prior=previous.units.get(id);
    if(prior?.key===item.key) continue;
    dirty.add(id);
    causes?.push(prior&&prior.group!==item.group?
      {action:id,reason:"group-move",previousGroup:prior.group,group:item.group}:{action:id,reason:"direct"});
  }
  for(const [field,value] of next.fields){
    if(previous.fields.get(field)!==value) for(const id of next.reverse.get(field)??[]){
      if(dirty.has(id)) continue;
      dirty.add(id);
      causes?.push({action:id,reason:"read",field});
    }
  }
  const {dependents}=next.graph;
  if(!dependents.size) return dirty;
  const groups=new Set<string>();
  for(const [id,item] of previous.units) if(dirty.has(id)||!next.units.has(id)) groups.add(item.group);
  for(const id of dirty) groups.add(next.units.get(id)!.group);
  if(!groups.size) return dirty;
  // A seed group can still have clean peers when a cycle reaches it again.
  const propagated=new Set<string>();
  for(const previousGroup of groups) for(const group of dependents.get(previousGroup)??[]){
    if(propagated.has(group)) continue;
    propagated.add(group);
    groups.add(group);
    for(const id of next.groups.get(group)??[]){
      if(dirty.has(id)) continue;
      dirty.add(id);
      causes?.push({action:id,reason:"provider",previousGroup,group});
    }
  }
  return dirty;
}

export function analysisSession(mode:AnalysisMode){
  let last:{index:Index;result:Analysis}|undefined;
  let busy=false,disabled=false;
  let generation=0;
  function clear(){generation++;last=undefined;}
  function prepare(project:Project,scope:AnalysisScope){
    const index=dependencies(project,scope,last?.index.graph);
    const causes:InvalidationCause[]|undefined=scope.traceInvalidation===true?[]:undefined;
    return {index,causes};
  }
  async function run(source:unknown,context:AnalysisScope){
    if(busy) throw new Error("Analysis already in progress.");
    busy=true;
    const started=generation;
    try{
      const project=validateProject(source);
      const {index,causes}=prepare(project,structuredClone(context));
      const reason=disabled?"shadow-mismatch":!index?"unknown-reads-or-context":!last?"cold":
        last.index.domain!==index.domain||last.index.graph.links!==index.graph.links?"context-changed":null;
      const dirty=!reason&&last&&index?invalidate(last.index,index,causes):undefined;
      let result:Analysis;
      let reused:string[]=[];
      // Count all affected readers, including dependencies across provider groups.
      let fallback=mode==="auto"&&dirty&&index&&dirty.size*4>index.units.size*3?"high-invalidation":reason;
      if(!fallback&&dirty&&last){
        const previous=last.result;
        const {manifest}=previous.snapshot;
        // Empty invalidation alone does not cover generation, removals or ordering.
        if(mode==="auto"&&!dirty.size&&isDeepStrictEqual(project,manifest.project)&&
          JSON.stringify(project)===JSON.stringify(manifest.project)){
          const checked:string[]=[];
          reused=manifest.actions.map(e=>e.action.persistentId);
          return immutable({result:previous,stats:{checked,reused,fallback,mode,...(causes?{causes}:{})}});
        }
        result=await inspectCompiled(project,{prior:manifest,dirty,previous,hits:reused});
        if(mode==="shadow"){
          const reference=await analyzeProject(project);
          if(!isDeepStrictEqual(reference,result)){
            disabled=true;
            reused=[];
            fallback="shadow-mismatch";
          }
          result=reference;
        }
      }else{
        last=undefined;
        result=mode==="auto"?await inspectCompiled(project):await analyzeProject(project);
      }
      last=started===generation&&index&&!disabled?{index,result}:undefined;
      const hits=new Set(reused);
      const checked=result.snapshot.manifest.actions.map(e=>e.action.persistentId).filter(id=>!hits.has(id));
      return immutable({result,stats:{checked,reused,fallback,mode,...(causes?{causes}:{})}});
    }catch(error){clear();throw error;}
    finally{busy=false;}
  }
  return {run,clear};
}
