import {isDeepStrictEqual} from "node:util";
import {doctor} from "@0disoft/typehtml/v4";
import {releaseInfo,compileAction,compileManifest,immutable,recompileManifest,renderForm,validateProject,validProviders,
  type Project,type Manifest,type ProviderRegistry} from "@0disoft/mensor-contract";

type Diagnostic={action:string;source:string;code:string};
type StaticUnit={template:string;diagnostics:Diagnostic[]};
export async function analyzeProject(source:unknown){
  return inspect(await compileManifest(source));
}
async function inspect(manifest:Manifest,reuse?:Map<string,StaticUnit>){
  const diagnostics:{action:string;source:string;code:string}[]=[];
  const templates:Record<string,string>={};
  for(const entry of manifest.actions){
    const a=entry.action;
    if(a.kind!=="post") continue;
    const unit=reuse?.get(a.persistentId);
    if(unit){
      templates[a.persistentId]=unit.template;
      diagnostics.push(...unit.diagnostics);
      continue;
    }
    const template=renderForm(entry,"");
    const {graph}=await compileAction(a,entry.writerGeneration);
    const report=await doctor(graph,template);
    for(const code of report.problems) diagnostics.push({action:a.persistentId,source:"typehtml",code});
    if(!report.actions.includes(entry.planId)) diagnostics.push({action:a.persistentId,source:"mensor",code:"unbound-template"});
    templates[a.persistentId]=template;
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
}
export type AnalysisMode="shadow"|"incremental";

function dependencies(project:Project,scope:AnalysisScope){
  const {environment,parser,policy,version,providers,reads}=scope;
  if(![environment,parser,policy,version].every(x=>typeof x==="string"&&x.trim())||
    !reads||typeof reads!=="object"||Array.isArray(reads)) return;
  if(providers&&!validProviders(providers)) return;
  const bindings=new Map<string,ProviderRegistry["bindings"]>();
  for(const b of providers?.bindings??[]){
    const rows=bindings.get(b.action)??[];
    rows.push(b);
    bindings.set(b.action,rows);
  }
  const fields=new Map(project.features.flatMap(f=>f.actions.flatMap(a=>a.fields.map(field=>
    [field.id,JSON.stringify([a.persistentId,field])] as const))));
  const reverse=new Map<string,Set<string>>();
  const units=new Map<string,{key:string;group:string}>();
  const groups=new Map<string,string[]>();
  for(const feature of project.features) for(const a of feature.actions){
    const id=a.persistentId,custom=reads[id];
    if(!Object.hasOwn(reads,id)||!Array.isArray(custom)||custom.some(k=>!fields.has(k))) return;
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
  const links=providers?.dependencies??[];
  return {units,fields,reverse,groups,links,domain:JSON.stringify([releaseInfo.compiler,releaseInfo.typehtml,releaseInfo.policy,releaseInfo.codec,
    environment,parser,policy,version,links,project.retired])};
}
type Index=NonNullable<ReturnType<typeof dependencies>>;
function invalidate(previous:Index,next:Index){
  const dirty=new Set<string>();
  for(const [field,value] of next.fields){
    if(previous.fields.get(field)!==value) for(const id of next.reverse.get(field)??[]) dirty.add(id);
  }
  for(const [id,item] of next.units) if(previous.units.get(id)?.key!==item.key) dirty.add(id);
  const groups=new Set<string>();
  for(const [id,item] of previous.units) if(dirty.has(id)||!next.units.has(id)) groups.add(item.group);
  for(const id of dirty) groups.add(next.units.get(id)!.group);
  for(const group of groups) for(const link of next.links) if(link.requires===group){
    groups.add(link.group);
    for(const id of next.groups.get(link.group)??[]) dirty.add(id);
  }
  return dirty;
}

export function analysisSession(mode:AnalysisMode){
  let last:{index:Index;result:Analysis}|undefined;
  let busy=false,disabled=false;
  function clear(){last=undefined;}
  async function run(source:unknown,context:AnalysisScope){
    if(busy) throw new Error("Analysis already in progress.");
    busy=true;
    try{
      const project=validateProject(source);
      const index=dependencies(project,structuredClone(context));
      const reason=disabled?"shadow-mismatch":!index?"unknown-reads-or-context":!last?"cold":
        last.index.domain!==index.domain?"context-changed":null;
      const prior=last;
      let result:Analysis;
      let reused:string[]=[];
      let fallback=reason;
      if(!reason&&prior&&index){
        const dirty=invalidate(prior.index,index);
        const {manifest,templates}=prior.result.snapshot;
        const next=await recompileManifest(project,manifest,dirty);
        const reuse=new Map<string,StaticUnit>();
        for(const entry of next.actions){
          const id=entry.action.persistentId;
          if(dirty.has(id)) continue;
          reused.push(id);
          if(entry.action.kind==="post") reuse.set(id,{template:templates[id]!,diagnostics:[]});
        }
        for(const d of prior.result.report.diagnostics) reuse.get(d.action)?.diagnostics.push(d);
        result=await inspect(next,reuse);
        if(mode==="shadow"){
          const reference=await analyzeProject(project);
          if(!isDeepStrictEqual(reference,result)){
            disabled=true;
            reused=[];
            fallback="shadow-mismatch";
          }
          result=reference;
        }
      }else result=await analyzeProject(project);
      last=index&&!disabled?{index,result}:undefined;
      const hits=new Set(reused);
      const checked=result.snapshot.manifest.actions.map(e=>e.action.persistentId).filter(id=>!hits.has(id));
      return immutable({result,stats:{checked,reused,fallback,mode}});
    }catch(error){clear();throw error;}
    finally{busy=false;}
  }
  return {run,clear};
}
