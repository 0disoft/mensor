import { buildManifest,defineForm,formProps,hash,type Definition } from "@0disoft/typehtml/v4";
import {immutable,compileManifest,validateProject,type Action,type Field} from "@0disoft/mensor-contract";

export interface MigrationInput {
  definition:Definition;
  link:{format:string;source?:string;contractDigest:string;build:string;formId:string;
    actions:readonly {actionId:string;persistentId:string|null;actionDigest:string;path:string;method:string;reasons:readonly string[];
      fields?:readonly {wireName:string;logicalName:string;type:string;required:boolean}[]}[]};
  report:{schemaVersion:number;status:string;analysisId:string;
    actions:readonly {persistentId:string;path:string;state:string}[]};
  reviewed:{build:string;analysisId:string;feature:string;generation:number;retired:string[];
    bindings:ReadonlyArray<Pick<Action,"persistentId"|"guard"|"handler"|"validator"|"atomicGroup"|"provider"> &
      {actionId:string;fieldIds:Record<string,string>}>};
}

type Status="eligible"|"review-required"|"unsupported";
function status(review:string[],unsupported:string[]):Status{
  return unsupported.length?"unsupported":review.length?"review-required":"eligible";
}

// Ambiguous rows must not silently become the first matching owner or proof.
function byId<T>(rows:readonly T[],key:(row:T)=>string){
  const index=new Map<string,T[]>();
  for(const row of rows){
    const id=key(row),group=index.get(id);
    if(group) group.push(row);
    else index.set(id,[row]);
  }
  return index;
}

async function inspectMigration({definition,link,report,reviewed}:MigrationInput){
  const graph=await defineForm(definition);
  const bindings=reviewed.bindings;
  const plans=Object.entries(graph.plans);
  const owners=byId(bindings,row=>row.actionId);
  const routes=byId(link.actions,row=>row.actionId);
  const proofs=byId(report.actions,row=>row.persistentId);
  const shared=plans.length>1;
  const review:string[]=[];
  if(link.format!=="mensor-typehtml/1"||link.formId!==definition.id||link.contractDigest!==graph.digest)
    review.push("contract-mismatch");
  try{
    const manifest=buildManifest(graph,link.build);
    if(link.source!==undefined&&link.source!==manifest.format) review.push("manifest-mismatch");
    if(link.build!==reviewed.build) review.push("build-mismatch");
  }catch(cause){
    if(!(cause instanceof TypeError)) throw cause;
    review.push("build-mismatch");
  }
  if(report.schemaVersion!==4||report.status!=="passed"||typeof report.analysisId!=="string"||!report.analysisId.trim()||report.analysisId!==reviewed.analysisId)
    review.push("report-mismatch");
  if(bindings.length!==plans.length||link.actions.length!==bindings.length||
    owners.size!==bindings.length) review.push("incomplete-mappings");
  let error:unknown=review.length?new TypeError("Expected matching reviewed builds, verified report and complete mappings."):undefined;
  if(shared){
    review.push("shared-ownership");
    error??=new TypeError("Shared legacy forms require an explicit ownership review.");
  }
  const actions:Action[]=[];
  const rows=plans.map(([actionId,plan])=>{
    const checks:string[]=[];
    const unsupported:string[]=[];
    const matches=owners.get(actionId)??[];
    const binding=matches.length===1?matches[0]:undefined;
    const links=routes.get(actionId)??[];
    const old=links.length===1?links[0]:undefined;
    const proof=binding?proofs.get(binding.persistentId)??[]:[];
    if(!binding) checks.push(matches.length?"duplicate-binding":"missing-binding");
    if(!old||old.persistentId!==binding?.persistentId||old.actionDigest!==plan.digest||
      old.method!=="POST"||old.path!==formProps(plan).action||!Array.isArray(old.reasons)||
      (plan.documentScope?old.reasons.length!==1||old.reasons[0]!=="edit-patch":old.reasons.length!==0))
      checks.push("link-mismatch");
    if(old?.fields!==undefined){
      const linked=old.fields;
      if(!Array.isArray(linked)||linked.length!==Object.keys(plan.schema).length||
        new Set(linked.map(f=>f?.wireName)).size!==linked.length||Array.from(linked).some(f=>{
          const node=f&&Object.hasOwn(plan.schema,f.wireName)?plan.schema[f.wireName]:undefined;
          return !node||node.type!==f.type||node.name!==f.logicalName||
            ("required" in node&&!!node.required)!==f.required;
        })) checks.push("link-fields-mismatch");
    }
    if(proof.length!==1||proof[0]!.path!==old?.path||proof[0]!.state!=="verified") checks.push("unverified-action");
    if(plan.multipart) unsupported.push("multipart");
    if(plan.validationVersion) unsupported.push("custom-validation");
    if(plan.action.binding) unsupported.push("binding");
    if(plan.action.rules) unsupported.push("rules");
    if(plan.action.from) unsupported.push("action-source");
    if(!plan.documentScope&&plan.action.requestKey) unsupported.push("post-request-key");
    if(checks.length||unsupported.length) error??=new TypeError("Unverified, mismatched or unsupported action.");
    if(shared) checks.push("shared-ownership");

    const fields:Field[]=[];
    const ids=binding?.fieldIds??{};
    const extra=Object.keys(ids).filter(wire=>!Object.hasOwn(plan.schema,wire));
    if(extra.length) checks.push("unknown-field-mapping");
    if(Object.keys(ids).length!==Object.keys(plan.schema).length)
      error??=new TypeError("Review every field ID.");
    const fieldRows=Object.entries(plan.schema).map(([wire,node])=>{
      const id=Object.hasOwn(ids,wire)?ids[wire]:undefined;
      const needs:string[]=[];
      const limitations:string[]=[];
      if(!id) needs.push("missing-field-id");
      if(node.type!=="integer"&&node.type!=="string") limitations.push("field-type");
      if(Object.keys(node).some(k=>!["name","type","required","minimum","maximum","minLength","maxLength"].includes(k)))
        limitations.push("decoding-rules");
      if(id&&!limitations.length&&(node.type==="integer"||node.type==="string")){
        const min=node.type==="integer"?node.minimum:node.minLength;
        const max=node.type==="integer"?node.maximum:node.maxLength;
        fields.push({id,name:node.name,wire,type:node.type,required:!!node.required,
          ...(min===undefined?{}:{min}),...(max===undefined?{}:{max})});
      }else error??=new TypeError("Review field binding and decoding rules.");
      return {wire,fieldId:id??null,status:status(needs,limitations),review:needs,unsupported:limitations};
    });
    if(fieldRows.some(f=>f.review.length)) checks.push("field-mapping");
    if(fieldRows.some(f=>f.unsupported.length)) unsupported.push("field-schema");
    if(binding&&!checks.length&&!unsupported.length){
      const {actionId:name,fieldIds,...rest}=binding;
      actions.push({...rest,name,kind:plan.documentScope?"edit":"post",formId:link.formId,
        scope:plan.documentScope??null,fields,path:plan.action.path,maxBytes:plan.limits.maxBytes,predecessors:[]});
    }
    return {actionId,kind:plan.documentScope?"edit" as const:"post" as const,
      persistentId:binding?.persistentId??null,provider:binding?.provider??null,atomicGroup:binding?.atomicGroup??null,
      status:status(checks,unsupported),review:checks,unsupported,fields:fieldRows,extraMappings:extra};
  });
  async function prepare(){
    const project=validateProject({version:3,generation:reviewed.generation,retired:reviewed.retired,
      features:[{version:3,id:reviewed.feature,actions}]});
    const manifest=await compileManifest(project);
    const source=await hash([link,report.analysisId,reviewed]);
    return {project,manifest,source};
  }
  let prepared:Awaited<ReturnType<typeof prepare>>|undefined;
  if(!error&&actions.length===1){
    try{prepared=await prepare();}
    catch(cause){
      error=cause;
      review.push("target-validation");
      rows[0]!.review.push("target-validation");
      rows[0]!.status="review-required";
    }
  }
  const outcome:Status=rows.some(r=>r.status==="unsupported")?"unsupported":prepared?"eligible":"review-required";
  const ownership=shared?rows.map(({actionId,persistentId,provider,atomicGroup})=>({
    actionId,persistentId,provider,atomicGroup,feature:reviewed.feature
  })):[];
  return {prepared,error,report:{schemaVersion:1 as const,formId:graph.definition.id,status:outcome,
    approved:false as const,review,actions:rows,ownership}};
}

// Eligibility is for the unsigned migration only. No project or route escapes preflight.
export async function preflightMigration(input:MigrationInput){
  const {report}=await inspectMigration(structuredClone(input));
  return immutable(report);
}
export type MigrationPreflight=Awaited<ReturnType<typeof preflightMigration>>;

export async function migrateReviewed(input:MigrationInput){
  const snapshot=structuredClone(input);
  const {prepared,error}=await inspectMigration(snapshot);
  if(!prepared) throw error??new TypeError("Shared legacy forms require an explicit ownership review.");
  const {project,manifest,source}=prepared;
  return {status:"manual",approved:false,project,source,
    routes:manifest.actions.map(({action,transport})=>({persistentId:action.persistentId,
      previous:snapshot.link.actions.find(a=>a.persistentId===action.persistentId)!.path,next:transport.action})),
    required:["compare-wire-bytes","review-ownership","verify-deployment-and-rollback"]};
}
