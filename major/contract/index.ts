import {releaseInfo} from "./version.js";
export {releaseInfo};
import {consumerRegistrySchema,externalRunSchema,projectSchema,reviewSchema,registrySchema,providerSchema} from "./schema.js";
export {projectSchema,featureSchema} from "./schema.js";
import { Ajv,type ValidateFunction } from "ajv";
import { defineForm, hash, formProps, type Fields, type Graph, type Plan } from "@0disoft/typehtml/v4";

export interface Field {
  id:string; name:string; wire:string; type:"string"|"integer"; required:boolean;
  min?:number; max?:number;
}
export interface Action {
  persistentId:string; name:string; kind:"post"|"edit"|"external"; path:string;
  formId:string|null; scope:string|null; fields:Field[];
  handler:string; guard:string; validator:string; provider:string; atomicGroup:string;
  predecessors:string[]; maxBytes:number;
  inheritance?:{from:string;intent:string;fields:{from:string;to:string}[]}[];
}
export interface Project {
  version:3; generation:number; retired:string[];
  features:{version:3;id:string;actions:Action[]}[];
}

export type Scenario="normal"|"hold"|"block"|"recovery";
interface ScenarioScope {
  scenario:Scenario;firstFailingStage:string|null;affectedForms:string[];
}
export interface ConsumerRegistry {
  schemaVersion:1;releaseId:string;
  consumers:{id:string;workloadId:string;environment:string;publicKey:string;scenarios:ScenarioScope[]}[];
}
type Decision="checks-passed"|"hold"|"blocked"|"restored";
export interface ExternalRun {
  payload:ScenarioScope & {
    schemaVersion:1;mode:"external";consumer:string;workloadId:string;environment:string;releaseId:string;
    runId:string;expected:Decision;observed:Decision;issuedAt:number;expiresAt:number;
    lostEdits:number;duplicateConfirmations:number;falseApprovals:number;
    providerEvidence:string;restoreEvidence:{receipt:string;before:string;after:string};
  };
  signature:string;
}
function expansionValidator<T>(schema:object){
  let validate:ValidateFunction<T>|undefined;
  return (value:unknown):value is T=>{
    validate??=new Ajv({strict:true,ownProperties:true}).compile<T>(schema);
    return validate(value);
  };
}
export const validConsumerRegistry=expansionValidator<ConsumerRegistry>(consumerRegistrySchema);
export const validExternalRun=expansionValidator<ExternalRun>(externalRunSchema);

export interface ProviderBinding {
  side:"baseline"|"current";action:string;role:"get"|"post"|"validator"|"writer";
  provider:string;authority:string;recovery:string;storage:string|null;
}
export interface ProviderRegistry {
  schemaVersion:1;bindings:ProviderBinding[];dependencies:{group:string;requires:string}[];
}
export const validProviders=new Ajv({strict:true,ownProperties:true}).compile<ProviderRegistry>(providerSchema);
export interface Owner {feature:string;provider:string;owner:string;publicKey:string}
export const validRegistry=new Ajv({strict:true,ownProperties:true}).compile<{owners:Owner[];revoked:string[]}>(registrySchema);
const validateReview=new Ajv({strict:true,ownProperties:true}).compile(reviewSchema);
export function checkReview(value:unknown){
  if(!validateReview(value)) throw new TypeError("Invalid review input at "+(validateReview.errors?.[0]?.instancePath||"/"));
}
const valid=new Ajv({strict:true,ownProperties:true}).compile<Project>(projectSchema);

// Object.freeze on a caller's container says nothing about its children.
const deeplyFrozen=new WeakSet<object>();
export function immutable<T>(x:T):T {
  if(x && typeof x==="object" && !deeplyFrozen.has(x)){
    for(const child of Object.values(x)) immutable(child);
    Object.freeze(x);
    deeplyFrozen.add(x);
  }
  return x;
}

export function validateProject(input:unknown):Project {
  const value=structuredClone(input);
  if(!valid(value)){
    const issue=valid.errors?.[0];
    const path=issue?.instancePath??"";
    // Only schema-defined names and array indices, never the rejected property or value.
    const missing=issue?.keyword==="required"?issue.params["missingProperty"]:undefined;
    const pointer=typeof missing==="string"?path+"/"+missing:path;
    throw Object.defineProperty(new TypeError("Invalid Mensor project v3 at "+(path||"/")),"projectPointer",{value:pointer});
  }
  const used=new Set(value.retired);
  const unique=(id:string)=>{
    if(used.has(id)||["constructor","prototype","__proto__"].includes(id)) throw new TypeError("Duplicate, reserved or retired identity: "+id);
    used.add(id);
  };
  let count=0;
  for(const feature of value.features){
    unique(feature.id);
    for(const a of feature.actions){
      if(++count>1024) throw new RangeError("At most 1024 actions.");
      unique(a.persistentId);
      if((a.kind==="edit")!==(a.scope!==null) || (a.kind==="external")!==(a.formId===null) ||
        (a.kind==="external" ? a.fields.length!==0 : !a.fields.length)) throw new TypeError("Inconsistent action scope: "+a.persistentId);
      if(a.formId) unique(a.formId);
      if(a.scope) unique(a.scope);
      const wires=new Set<string>(),names=new Set<string>();
      for(const f of a.fields){
        unique(f.id);
        if(wires.has(f.wire)||names.has(f.name)||!Number.isSafeInteger(f.min??0)||!Number.isSafeInteger(f.max??0)||
          (f.min!==undefined&&f.max!==undefined&&f.min>f.max)) throw new TypeError("Invalid binding: "+f.id);
        wires.add(f.wire);names.add(f.name);
      }
    }
  }
  const active=new Set(value.features.flatMap(f=>f.actions.map(a=>a.persistentId)));
  for(const {actions} of value.features) for(const a of actions){
    if(a.predecessors.some(id=>active.has(id))) throw new TypeError("Active or cyclic predecessor.");
    if(a.inheritance&&(!a.predecessors.length||a.inheritance.length!==a.predecessors.length||
      a.predecessors.some(id=>!value.retired.includes(id)||a.inheritance?.filter(e=>e.from===id).length!==1)))
      throw new TypeError("Expected one mapping per retired predecessor.");
  }
  return immutable(value);
}

export interface Transport {
  method:"post";action:string;enctype:string;limits:Plan["limits"];
  codec:typeof releaseInfo.codec;unknownFields:"reject";duplicates:"reject";missing:"required-per-field";whitespace:"preserve";
}
export async function compileAction(input:Action,generation:number){
  const a=structuredClone(input);
  if(!a.formId) throw new TypeError("External registration requires independent review.");
  const fields:Fields=Object.fromEntries(a.fields.map(f=>[f.wire,{
    name:f.name,type:f.type,required:f.required,
    ...(f.min===undefined?{}:{[f.type==="integer"?"minimum":"minLength"]:f.min}),
    ...(f.max===undefined?{}:{[f.type==="integer"?"maximum":"maxLength"]:f.max})
  }]));
  const executionVersion=await hash(["mensor-plan/4",a]);
  const graph:Graph=await defineForm({format:"typehtml-form/5",id:a.formId,retired:[],fields,
    actions:{[a.persistentId]:{path:a.path,executionVersion,output:"opaque",
      limits:{maxBytes:a.maxBytes,maxValueBytes:Math.min(8192,a.maxBytes)},
      ...(a.scope?{patch:true,requestKey:true,documentScope:a.scope}:{})}}});
  const plan=graph.plans[a.persistentId]!;
  const transport:Transport={...formProps(plan),limits:plan.limits,codec:releaseInfo.codec,
    unknownFields:"reject",duplicates:"reject",missing:"required-per-field",whitespace:"preserve"};
  return {graph,plan,entry:{action:a,transport,planId:plan.digest,graphId:graph.digest,
    writerGeneration:generation,acceptedPlans:[plan.digest],dependencies:a.fields.map(f=>f.id)}};
}

type CompiledEntry=Awaited<ReturnType<typeof compileAction>>["entry"];
const issued=new WeakSet<object>();
type PostInspector=(entry:CompiledEntry,graph:Graph)=>Promise<void>;
async function assemble(input:unknown,prior?:{actions:CompiledEntry[]},dirty?:ReadonlySet<string>,inspectPost?:PostInspector){
  const previous=new Map(prior&&issued.has(prior)?prior.actions.map(e=>[e.action.persistentId,e]):[]);
  const project=validateProject(input);
  const actions=[],manual:string[]=[];
  for(const feature of project.features) for(const a of feature.actions){
    if(a.kind==="external"||(a.predecessors.length&&(!a.inheritance||a.kind!=="post"))){manual.push(a.persistentId+":unverified-transition-or-external");continue;}
    const cached=previous.get(a.persistentId);
    if(cached&&!dirty?.has(a.persistentId)&&JSON.stringify(cached.action)===JSON.stringify(a)){
      actions.push({...cached,action:a,writerGeneration:project.generation});
    }else{
      const {entry,graph}=await compileAction(a,project.generation);
      if(inspectPost&&a.kind==="post") await inspectPost(immutable(entry),graph);
      actions.push(entry);
    }
  }
  const body={manifestVersion:4 as const,producer:releaseInfo.producer,project,actions,manual};
  const manifest=immutable({...body,buildId:await hash(body)});
  issued.add(manifest);
  return manifest;
}
export function compileManifest(input:unknown){return assemble(input);}
// Inspect graphs as they are built without retaining them in the serialized manifest.
export function compileForInspection(input:unknown,inspectPost:PostInspector,
  reuse?:{prior:Manifest;dirty:ReadonlySet<string>}){
  return assemble(input,reuse?.prior,reuse?.dirty,inspectPost);
}
export function recompileManifest(input:unknown,prior:Manifest,dirty:ReadonlySet<string>){
  return assemble(input,prior,dirty);
}
export type Manifest=Awaited<ReturnType<typeof compileManifest>>;
export type Entry=Manifest["actions"][number];
export async function verifyManifest(input:Manifest){
  const actual=await compileManifest(input.project);
  if(await hash(input)!==await hash(actual)) throw new TypeError("Manifest differs from compiled project.");
  return actual;
}
export function renderForm(entry:Entry,csrf:string,values:Readonly<Record<string,string>>={},invalid=false){
  const esc=(v:string)=>v.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  const a=entry.action;
  if(a.kind!=="post") throw new TypeError("Native form rendering requires a POST action.");
  const inputs=a.fields.map(f=>'<label>'+esc(f.name)+'<input name="'+esc(f.wire)+'" value="'+esc(Object.hasOwn(values,f.wire)?values[f.wire]??"":"")+'"'+
    (f.type==="integer"?' type="number" step="1"':' type="text"')+(f.required?' required':'')+
    (f.min===undefined?"":" "+(f.type==="integer"?"min":"minlength")+'="'+f.min+'"')+
    (f.max===undefined?"":" "+(f.type==="integer"?"max":"maxlength")+'="'+f.max+'"')+'></label>').join("");
  return '<form method="post" action="'+esc(entry.transport.action)+'">'+(invalid?'<p role="alert">Check your input.</p>':'')+
    inputs+'<input type="hidden" name="_bc_csrf" value="'+esc(csrf)+'"><button>Submit</button></form>';
}
